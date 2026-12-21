import type { OpenAPIHono } from "@hono/zod-openapi";
import { surveyAvailability, fileRules, isFileLike, findElement, allQuestions, formatBytes, validateFile } from "@kvesto/core";
import { bodyLimit } from "hono/body-limit";
import { CLOSED, INLINE_TYPES } from "../app-helpers.js";
import { getGuarded, guardOutboundUrl, OutboundUrlError, readCapped } from "../outbound.js";
import { checkUploadType, fileUrlValid, imageSize, mediaDuration, safeFileName } from "../uploads.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** Remote choice sources, file uploads and downloads. */
export function registerFiles(app: OpenAPIHono, ctx: AppContext): void {
  const { options, repo, maxFileSize, signingSecret, legacyKeys, fileUrl } = ctx;
  app.use(
    "/surveys/:id/files",
    bodyLimit({
      // Room for the multipart envelope around the file.
      maxSize: maxFileSize + 64 * 1024,
      onError: (c) => c.json({ error: `Files are limited to ${formatBytes(maxFileSize)}` }, 413),
    }),
  );

  // ── Remote choices (M45) ──
  const choiceCache = new Map<string, { until: number; choices: { value: string; label: string }[] }>();
  app.openapi(routes.choiceSource, async (c) => {
    const { id, name } = c.req.valid("param");
    const { params } = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const config = Object.hasOwn(options.choiceSources ?? {}, name) ? options.choiceSources![name] : undefined;
    const user = allQuestions(survey).find((q) => (q as { choicesFrom?: { source?: string } }).choicesFrom?.source === name);
    if (!config || !user) return c.json({ error: "No such choice source" }, 404);
    const allowed = new Set((user as { choicesFrom: { dependsOn?: string[] } }).choicesFrom.dependsOn ?? []);
    let url = config.url;
    for (const key of new Set([...config.url.matchAll(/\{([\w.-]+)\}/g)].map((m) => m[1]!))) {
      const given = allowed.has(key) ? params[key] : undefined;
      const text = Array.isArray(given) ? given.join(",") : typeof given === "string" || typeof given === "number" || typeof given === "boolean" ? String(given) : "";
      if (!text || text.length > 200) return c.json({ error: `The source needs "${key}"` }, 400);
      if (text === "." || text === "..") return c.json({ error: `The source needs "${key}"` }, 400);
      url = url.replaceAll(`{${key}}`, encodeURIComponent(text));
    }
    const hit = choiceCache.get(url);
    if (hit && hit.until > Date.now()) return c.json(hit.choices, 200);
    try {
      const guarded = await guardOutboundUrl(url, options.webhooks?.outbound);
      const headers = { accept: "application/json", "user-agent": "Kvesto-Choices/1" };
      const signal = AbortSignal.timeout(10_000);
      const maxBytes = 2_000_000;
      let status: number;
      let text: string;
      if (options.choiceFetch) {
        const res = await options.choiceFetch(guarded, { headers, redirect: "manual", signal });
        status = res.status;
        text = status >= 200 && status < 300 ? await readCapped(res, maxBytes) : "";
      } else {
        // The connection's own lookup is checked again (DNS rebinding), and reading stops at the limit. A redirect
        // could point anywhere, so none are followed.
        ({ status, body: text } = await getGuarded(guarded, { headers, signal, maxBytes }, options.webhooks?.outbound));
      }
      if (status < 200 || status >= 300) throw new Error(`The source answered ${status}`);
      let list: unknown = JSON.parse(text);
      for (const key of config.items?.split(".").filter(Boolean) ?? []) list = (list as Record<string, unknown> | null)?.[key];
      if (!Array.isArray(list)) throw new Error("The source's answer is not a list");
      const valueField = config.valueField ?? "value";
      const labelField = config.labelField ?? "label";
      const text1 = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
      const choices = list.slice(0, 5000).flatMap((item) => {
        const value = typeof item === "object" && item ? text1((item as Record<string, unknown>)[valueField]) : text1(item);
        const label = typeof item === "object" && item ? text1((item as Record<string, unknown>)[labelField]) || value : value;
        return value ? [{ value: value.slice(0, 500), label: label.slice(0, 500) }] : [];
      });
      if (choiceCache.size >= 500) choiceCache.delete(choiceCache.keys().next().value!);
      choiceCache.set(url, { until: Date.now() + (config.cacheSeconds ?? 300) * 1000, choices });
      return c.json(choices, 200);
    } catch (e) {
      return c.json({ error: e instanceof OutboundUrlError ? `Refused: ${e.message}` : "The choice source could not be read" }, 502);
    }
  });

  app.openapi(routes.uploadFile, async (c) => {
    const { id } = c.req.valid("param");
    const { questionId, file } = c.req.valid("form");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    // Only the dates: who may answer and how many responses there are is checked when the answers come.
    const available = surveyAvailability(survey);
    if (!available.open && (available.reason === "closed" || available.reason === "not-open")) {
      return c.json({ error: CLOSED[available.reason][1], reason: available.reason }, 403);
    }
    const question = findElement(survey, questionId)?.element;
    if (!question || !isFileLike(question)) {
      return c.json({ error: "Not a file question", issues: [{ path: ["questionId"], message: `No file question "${questionId}"` }] }, 400);
    }
    if (file.size > maxFileSize) return c.json({ error: `Files are limited to ${formatBytes(maxFileSize)}` }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    // The real type, from the first bytes: a mismatch with the declared type (or a polyglot) is refused.
    const sniffed = checkUploadType(file.type, bytes);
    if ("error" in sniffed) return c.json({ error: sniffed.error, issues: [{ path: ["file"], message: sniffed.error }] }, 400);
    const name = safeFileName(file.name);
    const checked = { name, type: sniffed.type, size: bytes.byteLength };
    const message = validateFile(fileRules(question), checked);
    if (message) return c.json({ error: message, issues: [{ path: ["file"], message }] }, 400);
    // The browser shrinks wide photos before it uploads them; a client that skips that is refused here. Images the
    // header of which can't be read (or that aren't images) are left to the other checks.
    const widest = (question as { maxImageWidth?: number }).maxImageWidth;
    const pixels = widest && checked.type.startsWith("image/") ? imageSize(bytes) : null;
    if (widest && pixels && pixels.width > widest) {
      const tooWide = `The image is ${pixels.width} pixels wide; the most allowed is ${widest}`;
      return c.json({ error: tooWide, issues: [{ path: ["file"], message: tooWide }] }, 400);
    }
    // A recording stops by itself at `maxDuration`; one the container says is longer than that (and some slack for
    // the stop) did not come from the runner. A container that states no length isn't checked.
    const longest = question.type === "recording" ? (question as { maxDuration?: number }).maxDuration : undefined;
    const seconds = longest ? mediaDuration(bytes) : null;
    if (longest && seconds !== null && seconds > longest + Math.max(2, longest * 0.05)) {
      const tooLong = `The recording is ${Math.round(seconds)} seconds long; the longest allowed is ${longest}`;
      return c.json({ error: tooLong, issues: [{ path: ["file"], message: tooLong }] }, 400);
    }
    const quota = options.uploads?.surveyQuota;
    if (quota !== undefined && (await repo.fileBytes(id)) + checked.size > quota) {
      return c.json({ error: `This survey's file storage is full (${formatBytes(quota)})` }, 413);
    }
    if (options.uploads?.scanFile) {
      const verdict = await options.uploads.scanFile({ ...checked, surveyId: id, questionId }, bytes);
      if (verdict !== true) {
        const reason = typeof verdict === "string" && verdict ? verdict : "The file was refused by the virus scanner";
        return c.json({ error: reason, issues: [{ path: ["file"], message: reason }] }, 422);
      }
    }

    const stored = await repo.saveFile({ surveyId: id, questionId, ...checked }, bytes);
    // From `publicUrl` when it is set: behind a proxy the request URL is the internal one (`http://…`), which a later
    // purge or the response check wouldn't take for this server's own.
    const base = options.publicUrl
      ? `${options.publicUrl.replace(/\/+$/, "")}/surveys/${encodeURIComponent(id)}/files`
      : c.req.url.split("?")[0]!.replace(/\/+$/, "");
    return c.json({ name: stored.name, type: stored.type, size: stored.size, url: fileUrl(`${base}/${stored.id}`, id, stored.id) }, 201);
  });

  app.openapi(routes.getFile, async (c) => {
    const { id, fileId } = c.req.valid("param");
    if (options.uploads?.signedUrls) {
      const { expires, signature } = c.req.valid("query");
      if (!fileUrlValid(signingSecret, id, fileId, expires, signature, Date.now(), { legacy: legacyKeys })) return c.json({ error: "This file link has expired" }, 403);
    }
    const found = await repo.loadFile(id, fileId);
    if (!found) return c.json({ error: "File not found" }, 404);
    const { file, data } = found;
    const type = file.type || "application/octet-stream";
    const disposition = INLINE_TYPES.has(type) ? "inline" : "attachment";
    return c.body(data as Uint8Array<ArrayBuffer>, 200, {
      "content-type": type,
      "content-length": String(data.byteLength),
      "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, max-age=3600",
    });
  });
}
