import type { OpenAPIHono } from "@hono/zod-openapi";
import { diffSurvey, own, surveyAvailability, matchesAnyTrigger, inSample, matchingQuotas, refusalOf, SurveySchema, surveyIssues, type Answers } from "@kvesto/core";
import type { Context } from "hono";
import { startToken } from "../abuse.js";
import { hiddenOf, timeLimitOf, withoutAnswerKeys } from "../app-helpers.js";
import type { LibraryStore } from "../repository.js";
import { userOf, workspaceOf, type WorkspaceStore } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** The question library, and surveys: list, create, versions, read, save, delete, quotas and targeting. */
export function registerSurveys(app: OpenAPIHono, ctx: AppContext): void {
  const { options, repo, live, signingSecret, authorize, guard, people, scoped, missingFunctions } = ctx;
  const library = "addLibraryItem" in repo ? (repo as unknown as LibraryStore) : null;
  const NO_LIBRARY = { error: "This repository doesn't store a library" };
  app.openapi(routes.listLibrary, async (c) => (library ? c.json({ items: await library.listLibraryItems(workspaceOf(c) ?? null) }, 200) : c.json(NO_LIBRARY, 501)));
  app.openapi(routes.saveLibraryItem, async (c) => {
    if (!library) return c.json(NO_LIBRARY, 501);
    const { name, element } = c.req.valid("json");
    if (JSON.stringify(element).length > 65_536) return c.json({ error: "The element is too large" }, 400);
    // Valid as part of a survey (its own id and the ids inside it checked together).
    const probe = SurveySchema.safeParse({ schemaVersion: 1, id: "library", title: "Library", pages: [{ id: "page", elements: [element] }] });
    if (!probe.success) {
      return c.json({ error: "Not a valid question or panel", issues: surveyIssues(probe.error).map((i) => ({ path: i.path.slice(4).map(String), message: i.message })) }, 400);
    }
    return c.json(await library.addLibraryItem({ name, element }, workspaceOf(c) ?? null, userOf(c)?.id ?? null), 201);
  });
  app.openapi(routes.deleteLibraryItem, async (c) => {
    if (!library) return c.json(NO_LIBRARY, 501);
    return (await library.removeLibraryItem(c.req.valid("param").itemId, workspaceOf(c) ?? null)) ? c.body(null, 204) : c.json({ error: "No such item" }, 404);
  });

  app.openapi(routes.listSurveys, async (c) => {
    // A signed-in user sees the surveys of their workspaces and those with no workspace; a request inside a workspace, only its.
    const inWorkspace = workspaceOf(c);
    const user = userOf(c);
    if (scoped && people && inWorkspace) return c.json({ items: await scoped.listSurveysScoped({ workspaceIds: [inWorkspace], includeUnassigned: false }) }, 200);
    if (scoped && people && user) {
      const mine = await people.listWorkspaces(user.id);
      const includeUnassigned = !user.local || user.siteRole !== null;
      return c.json({ items: await scoped.listSurveysScoped({ workspaceIds: mine.map((m) => m.workspace.id), includeUnassigned }) }, 200);
    }
    return c.json({ items: await repo.listSurveys() }, 200);
  });

  /** A new survey belongs to the workspace the request works in, and to the user who made it. */
  const assignToCreator = async (c: Context, surveyId: string) => {
    const store = "assignSurvey" in repo ? (repo as unknown as WorkspaceStore) : null;
    const user = userOf(c);
    if (store && user) await store.assignSurvey(surveyId, workspaceOf(c) ?? null, user.id);
  };

  app.openapi(routes.createSurvey, async (c) => {
    const survey = c.req.valid("json");
    const bad = missingFunctions(survey);
    if (bad) return c.json(bad, 400);
    if (await repo.surveyExists(survey.id)) {
      return c.json({ error: `Survey "${survey.id}" already exists` }, 409);
    }
    const created = await repo.createSurvey(survey);
    await assignToCreator(c, survey.id);
    return c.json(created, 201);
  });

  // ── Survey versions (M63) ──
  guard("POST", "/surveys/:id/publish", "survey:write");
  guard("GET", "/surveys/:id/versions", "survey:write");
  guard("GET", "/surveys/:id/versions/:version", "survey:write");
  guard("POST", "/surveys/:id/versions/:version/rollback", "survey:write");
  const NO_VERSIONS = { error: "This repository does not keep survey versions" };
  app.openapi(routes.publishSurvey, async (c) => {
    if (!repo.publishSurvey) return c.json(NO_VERSIONS, 501);
    const note = (await c.req.json().catch(() => ({})) as { note?: unknown }).note;
    const info = await repo.publishSurvey(c.req.valid("param").id, typeof note === "string" && note ? note.slice(0, 300) : undefined);
    return info ? c.json(info, 201) : c.json({ error: "Survey not found" }, 404);
  });
  app.openapi(routes.listVersions, async (c) => {
    if (!repo.listVersions) return c.json(NO_VERSIONS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json(await repo.listVersions(id), 200);
  });
  app.openapi(routes.getVersion, async (c) => {
    if (!repo.loadVersion) return c.json(NO_VERSIONS, 501);
    const { id, version } = c.req.valid("param");
    const survey = await repo.loadVersion(id, version);
    return survey ? c.json(survey, 200) : c.json({ error: "Version not found" }, 404);
  });
  app.openapi(routes.rollbackSurvey, async (c) => {
    if (!repo.loadVersion || !repo.publishSurvey) return c.json(NO_VERSIONS, 501);
    const { id, version } = c.req.valid("param");
    const old = await repo.loadVersion(id, version);
    if (!old) return c.json({ error: "Version not found" }, 404);
    // Between the live changes, and sent to the editors as one change, so every editor ends with the rolled-back draft.
    const info = await live.write(id, async () => {
      const before = await (repo.loadDraft ?? repo.loadSurvey)(id);
      await repo.saveSurvey(old);
      return { result: await repo.publishSurvey!(id, `Rolled back to version ${version}`), ops: before ? diffSurvey(before, old) : [] };
    });
    return c.json(info!, 201);
  });

  app.openapi(routes.getSurvey, async (c) => {
    if (c.req.valid("query").draft) {
      // Named for the audit log, which writes a row for a draft read (it has no `guard`).
      (c as unknown as { set(k: string, v: unknown): void }).set("kvestoAction", "survey:write");
      if ((await authorize(c, { action: "survey:write", surveyId: c.req.valid("param").id })) !== true) return c.json({ error: "Drafts are for editors" }, 403);
      // Read between live changes, so the seq it comes with is the last change it has: listen with `?since=` that.
      const { value: draft, seq, epoch } = await live.read(c.req.valid("param").id, () => (repo.loadDraft ?? repo.loadSurvey)(c.req.valid("param").id));
      if (!draft) return c.json({ error: "Survey not found" }, 404);
      c.header("X-Kvesto-Live-Seq", `${epoch}:${seq}`);
      return c.json(draft, 200);
    }
    const survey = await repo.loadSurvey(c.req.valid("param").id);
    // A signed "loaded at" time, sent back with the response, for the minimum time to complete and to show that a
    // time limit has really run out.
    if (survey && (survey.settings?.antiSpam?.minSeconds || timeLimitOf(survey) !== null)) c.header("X-Kvesto-Start", startToken(signingSecret, survey.id));
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const stripped = withoutAnswerKeys(survey);
    // Editors get the whole survey, so that saving it back never loses the answer keys.
    if (stripped !== survey && (await authorize(c, { action: "survey:write", surveyId: survey.id })) === true) return c.json(survey, 200, { "cache-control": "private, no-store" });
    return c.json(stripped, 200);
  });

  app.openapi(routes.putSurvey, async (c) => {
    const { id } = c.req.valid("param");
    const survey = c.req.valid("json");
    if (survey.id !== id) {
      return c.json({ error: "Body id must match the path", issues: [{ path: ["id"], message: `Expected "${id}"` }] }, 400);
    }
    const bad = missingFunctions(survey);
    if (bad) return c.json(bad, 400);
    const existed = await repo.surveyExists(id);
    // Between the live changes, and sent to the editors as one change (what it changed in the draft): live changes
    // after it apply to what was saved, and every editor ends with it.
    const saved = await live.write(id, async () => {
      const before = existed ? await (repo.loadDraft ?? repo.loadSurvey)(id) : null;
      const result = await repo.saveSurvey(survey);
      return { result, ops: before ? diffSurvey(before, result) : [] };
    });
    if (!existed) await assignToCreator(c, id);
    return c.json(saved, 200);
  });

  app.openapi(routes.deleteSurvey, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    await repo.deleteSurvey(id);
    return c.body(null, 204);
  });

  app.openapi(routes.quotaCheck, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const body = c.req.valid("json");
    const hidden = hiddenOf(survey, { hidden: body.hidden });
    const mine = matchingQuotas(survey, body.answers as Answers, { functions: options.functions, ...(Object.keys(hidden).length ? { hidden } : {}) });
    if (!mine.length) return c.json({ full: [] }, 200);
    const counts = await repo.quotaCounts(id);
    return c.json({ full: mine.filter((q) => (own(counts, q.id) ?? 0) >= q.limit).map(refusalOf) }, 200);
  });

  app.openapi(routes.targeting, async (c) => {
    const body = c.req.valid("json");
    const ctx = { ...(body.event ? { event: body.event } : {}), ...(body.url ? { url: body.url } : {}), segments: body.segments ?? [] };
    const show: string[] = [];
    for (const id of new Set(body.surveyIds)) {
      const survey = await repo.loadSurvey(id);
      const rules = survey?.settings?.targeting;
      if (!survey || !rules || !matchesAnyTrigger(rules, ctx)) continue;
      if (rules.sample !== undefined && (!body.user || !inSample(rules.sample, body.user, id))) continue;
      const counted = survey.settings?.maxResponses !== undefined ? { completeResponses: await repo.countResponses(id) } : {};
      if (surveyAvailability(survey, counted).open) show.push(id);
    }
    return c.json({ show }, 200);
  });

  app.openapi(routes.quotaProgress, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const counts = await repo.quotaCounts(id);
    return c.json({ items: (survey.quotas ?? []).map((q) => ({ id: q.id, name: q.name, limit: q.limit, count: own(counts, q.id) ?? 0, full: (own(counts, q.id) ?? 0) >= q.limit, action: q.action })) }, 200);
  });
}
