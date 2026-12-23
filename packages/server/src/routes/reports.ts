import type { OpenAPIHono } from "@hono/zod-openapi";
import { allQuestions, conditionComparisons, conditionExpressions, DEFAULT_REPORT_MINIMUM, mapAnswerPaths, piiPaths, reportAccumulator, reportPersonalData, safeExpressionRefs, walkElements, type Condition, type ReportConfig, type Survey, type SurveyResponse } from "@kvesto/core";
import { responsePages } from "../app-helpers.js";
import { newReportToken, parseReportToken } from "../reports.js";
import type { ReportStore } from "../repository.js";
import { userOf } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/**
 * The answers that were personal when a response was stored but are not any more (its `piiKeys` minus the survey's own
 * personal paths) are removed before a report counts or filters on it, so the survey dropping a mark does not make those
 * answers public. (Answers that are personal in the survey now are left to the report, which shows no such question.)
 */
export function withoutHistoricPii(survey: Survey): (r: SurveyResponse) => SurveyResponse {
  const live = new Set(piiPaths(survey));
  return (r) => {
    const historic = Array.isArray(r.piiKeys) ? r.piiKeys.filter((path) => typeof path === "string" && !live.has(path)) : [];
    return historic.length ? { ...r, answers: mapAnswerPaths(r.answers, historic, () => undefined) } : r;
  };
}

const PERSONAL_FILTER = "A shared report can't filter on personal data: pii questions and what is worked out from them";

/** Adds the paths a response recorded as personal when it was stored. */
const noteRecorded = (into: Set<string>, r: SurveyResponse) => {
  if (Array.isArray(r.piiKeys)) for (const path of r.piiKeys) if (typeof path === "string") into.add(path);
};

/** The first name in a report's `where` that the survey does not have. */
function unknownName(survey: Survey, where: Condition): string | undefined {
  const known = new Set([...(survey.variables ?? []).map((v) => v.name), ...(survey.hiddenFields ?? [])]);
  walkElements(survey, (el) => void known.add(el.id));
  const refs = conditionExpressions(where).flatMap((text) => safeExpressionRefs(text).filter((r) => !r.scope).map((r) => r.name));
  return [...conditionComparisons(where).map((c) => c.question), ...refs].find((name) => !known.has(name));
}

/** Shared reports: numbers only, behind a token that opens one report. */
export function registerReports(app: OpenAPIHono, ctx: AppContext): void {
  const { repo, memo } = ctx;
  const reportStore = "createReport" in repo ? (repo as unknown as ReportStore) : null;
  const NO_REPORTS = { error: "This repository doesn't store reports" };
  /** The survey and its published versions: a question that was personal in any of them stays so. */
  const definitionsOf = async (survey: Survey): Promise<Survey[]> => {
    const versions = repo.listVersions && repo.loadVersion ? await repo.listVersions(survey.id) : [];
    const stored = await Promise.all(versions.map((v) => repo.loadVersion!(survey.id, v.version)));
    return [survey, ...stored.filter((s): s is Survey => !!s)];
  };
  app.openapi(routes.createReport, async (c) => {
    if (!reportStore) return c.json(NO_REPORTS, 501);
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const { name, config, minimum, expiresAt } = c.req.valid("json");
    const known = new Set(allQuestions(survey).map((q) => q.id));
    const unknown = (config.crossTabs ?? []).flatMap((t) => [t.row, t.column]).find((q) => !known.has(q));
    if (unknown) return c.json({ error: "Invalid report", issues: [{ path: ["config", "crossTabs"], message: `No question "${unknown}"` }] }, 400);
    // A filter on personal data would tell the answers one guess at a time (the number of matches).
    if (config.where || config.hidden || config.excludeFlagged) {
      const recorded = new Set<string>();
      for await (const page of responsePages(repo, id, { status: "all" })) for (const r of page) noteRecorded(recorded, r);
      const { field } = reportPersonalData(await definitionsOf(survey), config as ReportConfig, recorded);
      if (field) return c.json({ error: "Invalid report", issues: [{ path: ["config", field], message: PERSONAL_FILTER }] }, 400);
      // A question that is gone may have held personal data that nothing records (a computed one).
      const gone = config.where ? unknownName(survey, config.where as Condition) : undefined;
      if (gone) return c.json({ error: "Invalid report", issues: [{ path: ["config", "where"], message: `No question "${gone}"` }] }, 400);
    }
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
      // A page at a time, newest first, each response counted and dropped: the report keeps only counts (step 4.6).
      // The minimum and the suppression of small counts (S25) are applied once, on the final counts, in `result()`.
      const minimum = Math.max(survey.settings?.reportMinimum ?? DEFAULT_REPORT_MINIMUM, found.minimum ?? 1);
      const config = found.config as ReportConfig;
      const definitions = await definitionsOf(survey);
      const personal = reportPersonalData(definitions).keys;
      const counting = reportAccumulator(survey, config, minimum, "oldest-first", personal);
      const read = withoutHistoricPii(survey);
      const recorded = new Set<string>();
      for await (const page of responsePages(repo, found.surveyId, { status: "all" })) {
        for (const r of page) {
          noteRecorded(recorded, r);
          counting.add(read(r));
        }
      }
      // Checked again when served: a report may be older than this rule, or than a question's `pii` mark.
      const { keys, field } = reportPersonalData(definitions, config, recorded);
      if (field) return null;
      for (const key of keys) personal.add(key);
      return counting.result();
    });
    if (!report) return c.json({ error: PERSONAL_FILTER }, 403);
    return c.json(report as never, 200, { "cache-control": "no-store", "x-content-type-options": "nosniff" });
  });
}
