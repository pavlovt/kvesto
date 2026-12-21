import type { OpenAPIHono } from "@hono/zod-openapi";
import { allQuestions, buildReport, DEFAULT_REPORT_MINIMUM, mapAnswerPaths, piiPaths, reportQuestions, setOwn, type ReportConfig, type Survey, type SurveyResponse } from "@kvesto/core";
import { newReportToken, parseReportToken } from "../reports.js";
import type { ReportStore } from "../repository.js";
import { userOf } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/**
 * What a report reads of a response, as the responses are paged in: only the answers of the questions it shows (and
 * those of its cross-tabs), so the answers nobody sees are not kept. The funnel only asks whether a question was
 * answered, so the other questions keep a `true` in place of their answer. A `where` filter may read any answer: then
 * the response is kept whole.
 *
 * Before anything else, the answers that were personal when the response was stored but are not any more (its `piiKeys`
 * minus the survey's own personal paths) are removed, so a shared report neither counts nor filters on them: the survey
 * dropping a mark does not make those answers public. (Answers that are personal in the survey now are left to the
 * report, which shows no such question.)
 */
export function reportReader(survey: Survey, config: ReportConfig): (r: SurveyResponse) => SurveyResponse {
  const live = new Set(piiPaths(survey));
  const withoutHistoric = (r: SurveyResponse): SurveyResponse => {
    const historic = Array.isArray(r.piiKeys) ? r.piiKeys.filter((path) => typeof path === "string" && !live.has(path)) : [];
    return historic.length ? { ...r, answers: mapAnswerPaths(r.answers, historic, () => undefined) } : r;
  };
  if (config.where) return withoutHistoric;
  const keep = new Set([...reportQuestions(survey), ...(config.crossTabs ?? []).flatMap((t) => [t.row, t.column])]);
  const marked = config.funnel ? new Set(allQuestions(survey).map((q) => q.id)) : new Set<string>();
  return (stored) => {
    const r = withoutHistoric(stored);
    const answers: SurveyResponse["answers"] = {};
    for (const [id, value] of Object.entries(r.answers)) {
      if (keep.has(id)) setOwn(answers, id, value);
      else if (marked.has(id) && value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0)) setOwn(answers, id, true);
    }
    return { ...r, answers };
  };
}

/** Shared reports: numbers only, behind a token that opens one report. */
export function registerReports(app: OpenAPIHono, ctx: AppContext): void {
  const { repo, memo } = ctx;
  const reportStore = "createReport" in repo ? (repo as unknown as ReportStore) : null;
  const NO_REPORTS = { error: "This repository doesn't store reports" };
  app.openapi(routes.createReport, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const { name, config, minimum, expiresAt } = c.req.valid("json");
    const known = new Set(allQuestions(survey).map((q) => q.id));
    const unknown = (config.crossTabs ?? []).flatMap((t) => [t.row, t.column]).find((q) => !known.has(q));
    if (unknown) return c.json({ error: "Invalid report", issues: [{ path: ["config", "crossTabs"], message: `No question "${unknown}"` }] }, 400);
    const { id: reportId, token, hash } = newReportToken();
    const record = { id: reportId, surveyId: id, name, config: config as Record<string, unknown>, minimum: minimum ?? null, expiresAt: expiresAt ?? null, createdBy: userOf(c)?.id ?? null, createdAt: new Date().toISOString(), revokedAt: null };
    await reportStore.createReport({ ...record, hash });
    return c.json({ ...record, token }, 201);
  });
  app.openapi(routes.listReports, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json({ items: (await reportStore.listReports(id)) as never[] }, 200);
  });
  app.openapi(routes.revokeReport, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const { id, reportId } = c.req.valid("param");
    return (await reportStore.revokeReport(id, reportId, new Date().toISOString())) ? c.body(null, 204) : c.json({ error: "No such report" }, 404);
  });
  app.openapi(routes.sharedReport, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const refuse = () => c.json({ error: "Invalid, revoked or expired report token" }, 401, { "www-authenticate": 'Bearer realm="kvesto-report"' });
    const given = /^Bearer\s+(\S+)$/i.exec((c.req.header("authorization") ?? "").trim())?.[1];
    const parsed = given ? parseReportToken(given) : null;
    const found = parsed ? await reportStore.findReport(parsed.id) : null;
    if (!parsed || !found || !parsed.matches(found.hash) || found.revokedAt || (found.expiresAt && Date.parse(found.expiresAt) <= Date.now())) return refuse();
    const survey = await repo.loadSurvey(found.surveyId);
    if (!survey) return refuse();
    // The token was checked above, on every request; only the numbers are shared between people, for 15 seconds.
    const report = await memo(`report:${found.id}`, 15_000, async () => {
      const all: SurveyResponse[] = [];
      const read = reportReader(survey, found.config as ReportConfig);
      for (let after: { createdAt: string; id: string } | undefined; ; ) {
        const page = await repo.listResponsesPage(found.surveyId, { limit: 500, offset: 0, status: "all", ...(after ? { after } : {}) });
        for (const r of page) all.push(read(r));
        if (page.length < 500) break;
        after = page.at(-1)!;
        // Other requests get their turn between pages.
        await new Promise((resolve) => setImmediate(resolve));
      }
      const minimum = Math.max(survey.settings?.reportMinimum ?? DEFAULT_REPORT_MINIMUM, found.minimum ?? 1);
      return buildReport(survey, all, found.config as ReportConfig, minimum);
    });
    return c.json(report as never, 200, { "cache-control": "no-store", "x-content-type-options": "nosniff" });
  });
}
