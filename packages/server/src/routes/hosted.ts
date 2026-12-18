import type { OpenAPIHono } from "@hono/zod-openapi";
import { textOf } from "@kvesto/core";
import { EMBED_JS, HOSTED_CAPTCHA_CSP, HOSTED_CSP, hostedAssets, hostedLocale, hostedPage, PAGE_CSS, RUN_JS, SW_JS } from "../hosted.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** The hosted page, the embed script and their assets. */
export function registerHosted(app: OpenAPIHono, ctx: AppContext): void {
  const { options, repo, hostedHeaders, sendAsset } = ctx;
  // Registered before /s/{id}, so "embed.js" is never read as a survey id.
  app.openapi(routes.embedScript, (c) => sendAsset(c, "s/embed.js", EMBED_JS, "text/javascript", "public, max-age=300"));
  app.openapi(routes.swScript, (c) =>
    // The worker fetches this server's own pages, so the default `default-src 'none'` would block it.
    c.body(SW_JS, 200, { ...hostedHeaders, "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "content-security-policy": "default-src 'none'; connect-src 'self'" }),
  );
  app.openapi(routes.hostedAsset, (c) => {
    const { file } = c.req.valid("param");
    const { js, css } = hostedAssets();
    const locale = /^locale-(.+)\.js$/.exec(file)?.[1];
    const [body, type] =
      locale ? [hostedLocale(locale), "text/javascript"] : file === "kvesto.js" ? [js, "text/javascript"] : file === "run.js" ? [RUN_JS, "text/javascript"] : file === "kvesto.css" ? [css, "text/css"] : [PAGE_CSS, "text/css"];
    return sendAsset(c, `s/${file}`, body, type, "public, max-age=300");
  });
  app.openapi(routes.shortLink, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.loadSurvey(id))) return c.body("<!doctype html><title>Not found</title><p>This survey doesn't exist.</p>", 404, { "content-type": "text/html; charset=utf-8" });
    // Relative, so it works behind any prefix.
    return c.body(null, 302, { location: `../s/${encodeURIComponent(id)}`, "cache-control": "no-store" });
  });
  app.openapi(routes.hostedSurvey, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    // A survey that has all the responses it asked for says so when it opens, not when somebody has filled it in.
    const max = survey?.settings?.maxResponses;
    const full = max !== undefined && (await repo.countResponses(id)) >= max;
    const captcha = survey?.settings?.antiSpam?.challenge ? options.captcha : undefined;
    const page = survey
      ? hostedPage(id, textOf(survey.title, survey.defaultLocale, survey.defaultLocale), {
          full,
          ...(captcha ? { captcha } : {}),
          description: textOf(survey.description, survey.defaultLocale, survey.defaultLocale),
          url: options.publicUrl ? `${options.publicUrl.replace(/\/$/, "")}/s/${encodeURIComponent(id)}` : undefined,
        })
      : "<!doctype html><title>Not found</title><p>This survey doesn't exist.</p>";
    return c.body(page, survey ? 200 : 404, {
      ...hostedHeaders,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": captcha ? HOSTED_CAPTCHA_CSP : HOSTED_CSP,
      "cache-control": "no-store",
    });
  });
}
