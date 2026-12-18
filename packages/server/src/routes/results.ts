import type { OpenAPIHono } from "@hono/zod-openapi";
import { completionStats, maskResponse, piiQuestions, responsesToCsv, quizScores, storedFlags, summarizeResponses, generateResponses, newSeed, type SurveyResponse } from "@kvesto/core";
import { encodeCursor, decodeCursor, preferredLocale, filterOf, PII_FILTER } from "../app-helpers.js";
import type { ReviewStore } from "../repository.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** The CSV export and the summary of a survey's responses. */
export function registerResults(app: OpenAPIHono, ctx: AppContext): void {
  const { repo, originOfRequest, resignFiles, canReadPii, piiFilterRefused, memo } = ctx;
  app.openapi(routes.exportResponses, async (c) => {
    const { id } = c.req.valid("param");
    const query = c.req.valid("query");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const filter = filterOf(c, query);
    if (await piiFilterRefused(c, survey, filter.answers)) return c.json(PII_FILTER, 403);
    const pii = (await canReadPii(c, id)) ? new Set<string>() : piiQuestions(survey);
    const all = [];
    // A page at a time, so a large survey is never one huge query.
    for (let after: { createdAt: string; id: string } | undefined; ; ) {
      const page = await repo.listResponsesPage(id, { limit: 500, offset: 0, ...filter, ...(after ? { after } : {}) });
      all.push(...page.map((r) => resignFiles(pii.size ? maskResponse(survey, r, pii) : r, originOfRequest(c))));
      if (page.length < 500) break;
      after = page.at(-1)!;
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (query.answers_as === "original" && "originalAnswers" in repo) {
      const originals = await (repo as unknown as ReviewStore).originalAnswers(id);
      all.forEach((r, i) => {
        const original = originals.get(r.id);
        if (original) all[i] = { ...r, answers: pii.size ? maskResponse(survey, { ...r, answers: original }, pii).answers : original };
      });
    }
    const csv = responsesToCsv(survey, all, { values: query.values === "true", locale: preferredLocale(c.req.header("accept-language"), survey) });
    return c.body(csv, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${survey.id}-responses.csv"`,
      "x-content-type-options": "nosniff",
    });
  });

  app.openapi(routes.responseSummary, async (c) => {
    const { id } = c.req.valid("param");
    const query = c.req.valid("query");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const filter = filterOf(c, query);
    if (await piiFilterRefused(c, survey, filter.answers)) return c.json(PII_FILTER, 403);
    const pii = (await canReadPii(c, id)) ? new Set<string>() : piiQuestions(survey);
    // The same summary asked for together (a dashboard opened by several people) is computed once; nothing is kept after
    // it is sent, so a response that has just arrived is in the next one.
    const key = `summary:${id}:${pii.size ? "masked" : "all"}:${originOfRequest(c)}:${new URL(c.req.url).search}`;
    const body = await memo(key, 0, async () => {
    // A page at a time, keeping only what the summary needs. Every status is read: the completion figures count the partial ones too.
    const read: SurveyResponse[] = [];
    const hidden = new Map<string, Set<string>>();
    let flagged = 0;
    for (let after: { createdAt: string; id: string } | undefined; ; ) {
      const page = await repo.listResponsesPage(id, { limit: 500, offset: 0, ...filter, status: "all", ...(after ? { after } : {}) });
      for (const r of page) {
        const shown = resignFiles(pii.size ? maskResponse(survey, r, pii) : r, originOfRequest(c));
        for (const [name, value] of Object.entries((shown.meta?.hidden ?? {}) as Record<string, unknown>)) {
          if (typeof value === "string") (hidden.get(name) ?? hidden.set(name, new Set()).get(name)!).add(value);
        }
        if (r.status !== "partial" && storedFlags(r).length) flagged++;
        const quiz = r.meta?.quiz;
        read.push({ id: r.id, surveyId: r.surveyId, createdAt: r.createdAt, ...(r.status ? { status: r.status } : {}), answers: shown.answers, ...(quiz ? { meta: { quiz } } : {}) });
      }
      if (page.length < 500) break;
      after = page.at(-1)!;
      await new Promise((resolve) => setImmediate(resolve));
    }
    // The server lists the newest first; summarizing oldest first makes `samples` the latest answers.
    read.reverse();
    const matching = filter.status === "all" ? read : read.filter((r) => (r.status ?? "complete") === filter.status);
    return {
        total: matching.length,
        questions: summarizeResponses(survey, matching, 5, query.locale),
        completion: completionStats(survey, read, query.locale),
        scores: survey.settings?.quiz ? quizScores(matching) : null,
        flagged,
        hidden: Object.fromEntries([...hidden].map(([name, values]) => [name, [...values].sort()])),
      };
    });
    return c.json(body as never, 200);
  });
}

/** Test responses, and the paged list of responses. */
export function registerResponseList(app: OpenAPIHono, ctx: AppContext): void {
  const { options, repo, originOfRequest, resignFiles, canReadPii, guard, piiFilterRefused } = ctx;
  guard("POST", "/surveys/:id/test-responses", "survey:write");
  guard("DELETE", "/surveys/:id/responses", "response:delete");
  app.openapi(routes.createTestResponses, async (c) => {
    const { id } = c.req.valid("param");
    const { count, seed } = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const hidden = Object.fromEntries((survey.hiddenFields ?? []).map((f) => [f, "test"]));
    const made = generateResponses(survey, { count, seed: seed ?? newSeed(), hidden, functions: options.functions });
    const ids: string[] = [];
    for (const answers of made) {
      const saved = await repo.saveResponse(id, { answers, status: "complete", meta: { test: true, ...(Object.keys(hidden).length ? { hidden } : {}) } } as never, {});
      ids.push(saved.id);
    }
    return c.json({ created: ids.length, ids }, 201);
  });

  app.openapi(routes.deleteTestResponses, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.loadSurvey(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json({ deleted: await repo.deleteTestResponses(id) }, 200);
  });

  app.openapi(routes.listResponses, async (c) => {
    const { id } = c.req.valid("param");
    const { limit, offset } = c.req.valid("query");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const { cursor } = c.req.valid("query");
    // `?hidden=name:value` and `?answer=question:value` (repeatable), dates and status.
    const filter = filterOf(c, c.req.valid("query"));
    const survey = await repo.loadSurvey(id);
    if (survey && (await piiFilterRefused(c, survey, filter.answers))) return c.json(PII_FILTER, 403);
    const after = cursor ? decodeCursor(cursor) : undefined;
    if (cursor && !after) return c.json({ error: "Invalid cursor", issues: [{ path: ["cursor"], message: "Not a cursor from this API" }] }, 400);
    const [items, total] = await Promise.all([repo.listResponsesPage(id, { limit, offset, ...filter, ...(after ? { after } : {}) }), repo.countResponses(id, filter)]);
    const last = items.at(-1);
    const more = items.length === limit && last;
    const pii = survey && !(await canReadPii(c, id)) ? piiQuestions(survey) : new Set<string>();
    const shown = items.map((r) => resignFiles(survey && pii.size ? maskResponse(survey, r, pii) : r, originOfRequest(c)));
    return c.json({ items: shown, total, limit, offset, ...(more ? { nextCursor: encodeCursor(last) } : {}) }, 200);
  });
}
