import type { OpenAPIHono } from "@hono/zod-openapi";
import { answerFacts, columnShapeAccumulator, csvWriter, maskResponse, piiQuestions, resultsAccumulator, generateResponses, newSeed, type SurveyResponse } from "@kvesto/core";
import { encodeCursor, decodeCursor, preferredLocale, filterOf, responsePages, PII_FILTER } from "../app-helpers.js";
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
    const asked = filterOf(c, query);
    if (await piiFilterRefused(c, survey, asked.answers)) return c.json(PII_FILTER, 403);
    // A response keeps its own record of what was personal (`piiKeys`), so the mask does not depend on the survey having
    // a personal question left: it is applied whenever the caller may not read personal answers.
    const masked = !(await canReadPii(c, id));
    const filter = masked ? { ...asked, piiHidden: true } : asked;
    const pii = piiQuestions(survey);
    const origin = originOfRequest(c);
    const facts = answerFacts(survey);
    const reviews = query.answers_as === "original" && "originalAnswers" in repo ? (repo as unknown as ReviewStore) : null;
    const prepare = (r: SurveyResponse, originals: Map<string, SurveyResponse["answers"]> | null) => {
      const original = originals?.get(r.id);
      const shown = original ? { ...r, answers: original } : r;
      return resignFiles(masked ? maskResponse(survey, shown, pii, facts) : shown, origin, facts);
    };
    /** One page after `after`, newest first, ready to show. The first answers of its responses are read for the page only. */
    const pageAfter = async (after?: { createdAt: string; id: string }) => {
      const page = await repo.listResponsesPage(id, { limit: 500, offset: 0, ...filter, ...(after ? { after } : {}) });
      const originals = reviews ? await reviews.originalAnswers(id, page.map((r) => r.id)) : null;
      return { rows: page.map((r) => prepare(r, originals)), last: page.length === 500 ? page.at(-1)! : undefined };
    };
    // The columns depend on some answers of every response (rows added to a grid, items of a repeating panel): they are
    // read first, as a union (the row keys seen and the most items), and then the rows go out a page at a time, so a
    // large survey is never in memory.
    const shape = columnShapeAccumulator(survey);
    if (shape.needed) {
      for (let page = await pageAfter(); ; page = await pageAfter(page.last)) {
        for (const r of page.rows) shape.add(r);
        if (!page.last) break;
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
    const writer = csvWriter(survey, shape.shape(), { values: query.values === "true", locale: preferredLocale(c.req.header("accept-language"), survey) });
    const encoder = new TextEncoder();
    let next: { createdAt: string; id: string } | undefined;
    let started = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!started) {
          started = true;
          controller.enqueue(encoder.encode(writer.head));
        }
        const page = await pageAfter(next);
        controller.enqueue(encoder.encode(page.rows.map(writer.row).join("")));
        if (!page.last) return controller.close();
        next = page.last;
      },
    });
    return c.body(body, 200, {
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
    const asked = filterOf(c, query);
    if (await piiFilterRefused(c, survey, asked.answers)) return c.json(PII_FILTER, 403);
    const masked = !(await canReadPii(c, id));
    const filter = masked ? { ...asked, piiHidden: true } : asked;
    const pii = piiQuestions(survey);
    // The same summary asked for again (a dashboard opened by several people, a filter changed back) is kept for ten
    // seconds. The key holds what a new, deleted or completed response changes (the newest response and the counts), so
    // those show at once; only a response edited in place waits for the ten seconds.
    const facts = answerFacts(survey);
    const [newest] = await repo.listResponsesPage(id, { limit: 1, offset: 0, ...filter, status: "all" });
    const [every, complete] = await Promise.all([repo.countResponses(id, { ...filter, status: "all" }), repo.countResponses(id, { ...filter, status: "complete" })]);
    const key = `summary:${id}:${masked ? "masked" : "all"}:${originOfRequest(c)}:${new URL(c.req.url).search}:${every}:${complete}:${newest?.id ?? ""}`;
    const body = await memo(key, 10_000, async () => {
    // A page at a time, newest first, each response counted as it is read and then dropped: nothing is kept but the
    // counts (step 4.6). Every status is read: the completion figures count the partial ones too, and the accumulator
    // routes each response by `filter.status`. It is fed what the reader may see (masked, files re-signed), plus what
    // `flagged` reads of the stored response.
    const summary = resultsAccumulator(survey, { status: filter.status, sampleSize: 5, locale: query.locale, order: "newest-first", quiz: Boolean(survey.settings?.quiz) });
    const origin = originOfRequest(c);
    for await (const page of responsePages(repo, id, { ...filter, status: "all" })) {
      for (const r of page) {
        const shown = resignFiles(masked ? maskResponse(survey, r, pii, facts) : r, origin, facts);
        const quiz = r.meta?.quiz;
        const quality = r.meta?.quality;
        const hidden = shown.meta?.hidden;
        const meta = { ...(quiz ? { quiz } : {}), ...(quality ? { quality } : {}), ...(hidden ? { hidden } : {}) };
        summary.add({ id: r.id, surveyId: r.surveyId, createdAt: r.createdAt, ...(r.status ? { status: r.status } : {}), answers: shown.answers, ...(Object.keys(meta).length ? { meta } : {}) });
      }
    }
    return summary.result();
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
    const asked = filterOf(c, c.req.valid("query"));
    const survey = await repo.loadSurvey(id);
    if (survey && (await piiFilterRefused(c, survey, asked.answers))) return c.json(PII_FILTER, 403);
    const masked = !(await canReadPii(c, id));
    const filter = masked ? { ...asked, piiHidden: true } : asked;
    const after = cursor ? decodeCursor(cursor) : undefined;
    if (cursor && !after) return c.json({ error: "Invalid cursor", issues: [{ path: ["cursor"], message: "Not a cursor from this API" }] }, 400);
    const [items, total] = await Promise.all([repo.listResponsesPage(id, { limit, offset, ...filter, ...(after ? { after } : {}) }), repo.countResponses(id, filter)]);
    const last = items.at(-1);
    const more = items.length === limit && last;
    const pii = survey ? piiQuestions(survey) : new Set<string>();
    const facts = answerFacts(survey);
    const origin = originOfRequest(c);
    const shown = items.map((r) => resignFiles(survey && masked ? maskResponse(survey, r, pii, facts) : r, origin, facts));
    return c.json({ items: shown, total, limit, offset, ...(more ? { nextCursor: encodeCursor(last) } : {}) }, 200);
  });
}
