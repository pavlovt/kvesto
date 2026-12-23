import type { OpenAPIHono } from "@hono/zod-openapi";
import { maskResponse, own, piiQuestions, textOf, validateAnswers, walkElements, personalKeys, scoringReadsPersonal, withoutPersonalAnswers, hasRandomGroups, qualityRecount, qualityReport, randomizeSurvey, type Answers, type QualityResult, type SurveyResponse, type Survey } from "@kvesto/core";
import type { Context } from "hono";
import { withQuiz, preferredLocale, responsePages } from "../app-helpers.js";
import { actorOf } from "../audit.js";
import type { ResponseReview } from "../repository.js";
import { applicableSteps, emptyReview, pendingStep, reviewStatuses, stepNth, type WorkflowStep } from "../reviews.js";
import { roleOf, userOf } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** Whether something of a given answer is missing from the checked one: the whole of it, or an entry or field. */
function lost(given: unknown, checked: unknown): boolean {
  if (given === undefined || given === null || given === "" || (Array.isArray(given) && !given.length)) return false;
  if (checked === undefined) return true;
  if (Array.isArray(given)) return !Array.isArray(checked) || checked.length < given.length || given.some((v, i) => lost(v, checked[i]));
  if (typeof given !== "object") return false;
  return !checked || typeof checked !== "object" || Object.entries(given).some(([k, v]) => lost(v, (checked as Record<string, unknown>)[k]));
}

/** Reviews, approval decisions, edits with revisions and quality checks of responses. */
export function registerReview(app: OpenAPIHono, ctx: AppContext): void {
  const { options, log, repo, canReadPii, reviewStore, reviewed, askApprovers, reopenApprovals } = ctx;
  const NO_REVIEWS = { error: "This repository doesn't store reviews" };
  const whoIs = (c: Context) => userOf(c)?.email ?? userOf(c)?.id ?? actorOf(c) ?? "unknown";
  const reviewView = (survey: Survey, response: SurveyResponse, review: ResponseReview | null) => {
    const base = review ?? emptyReview(response.id);
    const step = pendingStep(survey, response, base);
    return { ...base, pendingStep: step ? { name: step.name, approvers: step.approvers } : null, updatedAt: review?.updatedAt ?? null };
  };
  /** The link in an approver's mail: `publicUrl`, or where this (staff) request came in. */
  const staffOrigin = (c: Context) => options.publicUrl ?? new URL(c.req.url).origin;
  /** Change a response's `meta`, keeping what was written to it meanwhile. */
  const changeMeta = async (id: string, responseId: string, change: (meta: Record<string, unknown>) => Record<string, unknown>) => {
    if (repo.changeResponseMeta) return repo.changeResponseMeta(id, responseId, change);
    const now = await repo.loadResponse(id, responseId);
    if (now) await repo.setResponseMeta(id, responseId, change(now.response.meta ?? {}));
  };
  const found = async (id: string, responseId: string) => {
    const survey = await repo.loadSurvey(id);
    const loaded = survey ? await repo.loadResponse(id, responseId) : null;
    return survey && loaded ? { survey, response: loaded.response } : null;
  };
  const withoutPii = async (c: Context, survey: Survey, response: SurveyResponse) => ((await canReadPii(c, survey.id)) ? response : maskResponse(survey, response, piiQuestions(survey)));

  /**
   * The addresses that are this response's: its email answers, the contact whose invitation it answered, and a
   * respondent id that is an email address. Lower case to the address as stored.
   */
  const addressesOf = async (survey: Survey, response: SurveyResponse): Promise<Map<string, string>> => {
    const found: unknown[] = [response.respondentId, ...((survey.settings?.anonymous ? undefined : await reviewStore?.responseContactEmails?.(survey.id, response.id)) ?? [])];
    walkElements(survey, (el, location) => {
      const q = el as { inputType?: string; validators?: { type: string }[] };
      if (q.inputType !== "email" && !q.validators?.some((v) => v.type === "email")) return;
      // Inside repeating panels the answer is in each item of each panel around the question.
      let records: Record<string, unknown>[] = [response.answers];
      for (const panel of location.repeats ?? []) records = records.flatMap((r) => { const items = own(r, panel); return Array.isArray(items) ? (items as Record<string, unknown>[]).filter((i) => !!i && typeof i === "object") : []; });
      for (const r of records) found.push(...[own(r, el.id)].flat());
    });
    return new Map(found.filter((a): a is string => typeof a === "string" && /^[^\s@,;<>"()]+@[^\s@,;<>"()]+$/.test(a.trim())).map((a) => [a.trim().toLowerCase(), a.trim()]));
  };

  app.openapi(routes.getReview, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    return c.json(reviewView(hit.survey, hit.response, await reviewStore.getReview(id, responseId)), 200);
  });
  app.openapi(routes.updateReview, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    const { status, assignee, tags, note } = c.req.valid("json");
    const bad = (message: string) => c.json({ error: "Invalid review", issues: [{ path: [] as (string | number)[], message }] }, 400);
    if (status !== undefined) {
      if (!reviewStatuses(hit.survey).includes(status)) return bad(`Unknown status "${status}"`);
      if ((status === "approved" || status === "rejected") && applicableSteps(hit.survey, hit.response).length) return bad("This survey has an approval workflow: use the decisions route");
    }
    const by = whoIs(c);
    // Read and written in one locked step, so a decision or another change made at the same moment isn't overwritten.
    let before = emptyReview(responseId);
    const next = (await reviewStore.changeReview(id, responseId, (stored) => {
      before = stored ?? emptyReview(responseId);
      const now = new Date().toISOString();
      const changed: ResponseReview = { ...before, tags: [...before.tags], notes: [...before.notes], decisions: [...before.decisions], updatedAt: now };
      if (status !== undefined) {
        // Going back to new or in review starts the approvals again.
        if (status === "new" || status === "in-review") changed.decisions = [];
        changed.status = status;
      }
      if (assignee !== undefined) changed.assignee = assignee;
      if (tags) changed.tags = [...new Set(tags)];
      if (note) changed.notes.push({ id: crypto.randomUUID(), at: now, by, text: note });
      return changed;
    }))!;
    // A response entering review with a workflow waits for the first step's approvers.
    if (status === "in-review" && before.status !== "in-review") askApprovers(staffOrigin(c), hit.survey, hit.response, pendingStep(hit.survey, hit.response, next));
    if (status !== undefined || assignee !== undefined || tags) reviewed(hit.survey, hit.response, next);
    // Approved by hand: the answers may have been changed since they were read above.
    const latest = status === "approved" ? ((await repo.loadResponse(id, responseId))?.response ?? hit.response) : hit.response;
    const reopened = status === "approved" ? await reopenApprovals(staffOrigin(c), hit.survey, hit.response, latest) : null;
    return c.json(reviewView(hit.survey, latest, reopened ?? next), 200);
  });
  app.openapi(routes.decideResponse, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    const { decision, comment, reply } = c.req.valid("json");
    const user = userOf(c);
    const by = whoIs(c);
    const owner = roleOf(c) === "owner";
    const addresses = reply ? await addressesOf(hit.survey, hit.response) : null;
    const replyTo = reply ? addresses!.get(reply.to.toLowerCase()) : undefined;
    // Whether an address matched tells a personal answer: only someone who may read those is told it did not.
    const refuseOthers = !!reply && (await canReadPii(c, id));
    // The pending step is read and decided in one locked step, so two decisions at once can't both take the same step.
    const outcome: { refused?: { status: 400 | 403; error: string }; after: WorkflowStep | null } = { after: null };
    const next = await reviewStore.changeReview(id, responseId, (stored) => {
      const before = stored ?? emptyReview(responseId);
      const step = pendingStep(hit.survey, hit.response, before);
      if (!step) {
        outcome.refused = { status: 400, error: "No approval step is waiting for this response" };
        return null;
      }
      // A signed-in user must be one of the step's approvers (or an owner); keys and tokens are administrators.
      if (user && !owner && !step.approvers.some((a) => a.toLowerCase() === user.id.toLowerCase() || a.toLowerCase() === (user.email ?? "").toLowerCase())) {
        outcome.refused = { status: 403, error: "You are not an approver of this step" };
        return null;
      }
      // After the approver check, and without naming any address: the answers may be personal.
      if (refuseOthers && replyTo === undefined) {
        outcome.refused = { status: 400, error: "reply.to is not an address of this response" };
        return null;
      }
      const now = new Date().toISOString();
      const nth = stepNth(hit.survey, step);
      const changed: ResponseReview = {
        ...before,
        decisions: [...before.decisions, { step: step.name, ...(nth ? { nth } : {}), by, decision, ...(comment ? { comment } : {}), at: now }],
        updatedAt: now,
      };
      outcome.after = pendingStep(hit.survey, hit.response, changed);
      changed.status = decision === "reject" ? "rejected" : outcome.after ? "in-review" : "approved";
      return changed;
    });
    if (!next) {
      const { status, error } = outcome.refused ?? { status: 400 as const, error: "No approval step is waiting for this response" };
      return c.json({ error }, status);
    }
    // The answers may have been corrected since they were read above: what was decided on them is checked again.
    const latest = (await repo.loadResponse(id, responseId))?.response ?? hit.response;
    const reopened = decision === "approve" ? await reopenApprovals(staffOrigin(c), hit.survey, hit.response, latest) : null;
    if (decision === "approve" && !reopened) askApprovers(staffOrigin(c), hit.survey, latest, outcome.after);
    if (reply && replyTo !== undefined && options.sendMail) {
      const send = options.sendMail;
      // Sent from a later step, so a sender that throws looks the same to the caller as an address that did not match.
      void Promise.resolve()
        .then(() => send({ to: replyTo, subject: `About your response to ${textOf(hit.survey.title)}`.replace(/[\r\n]+/g, " ").slice(0, 200), text: reply.message }))
        .catch((e) => log.error("[kvesto] sending an email failed", e));
    }
    reviewed(hit.survey, hit.response, next);
    return c.json(reviewView(hit.survey, latest, reopened ?? next), 200);
  });
  app.openapi(routes.editResponse, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    if (!hit.survey.settings?.responseEdits) return c.json({ error: "This survey does not allow editing responses (settings.responseEdits)" }, 400);
    const { answers: given, reason } = c.req.valid("json");
    // Only what is given is checked (answers stored earlier were checked when they were submitted), in the same
    // form a respondent would send it; what is not given stays exactly as stored.
    const seed = hit.response.meta?.seed;
    const asShown = hasRandomGroups(hit.survey) && typeof seed === "string" ? randomizeSurvey(hit.survey, seed) : hit.survey;
    // The survey's conditions and rules are its editors' own: for someone who may not read personal answers they see
    // none, or whether an edit is accepted would tell them.
    const mayRead = await canReadPii(c, id);
    const known = mayRead ? hit.response.answers : withoutPersonalAnswers(hit.survey, hit.response.answers, hit.response.piiKeys);
    const result = validateAnswers(asShown, { ...known, ...(given as Answers) }, {
      hidden: (hit.response.meta?.hidden ?? {}) as Record<string, string>,
      validators: options.validators,
      functions: options.functions,
      locale: preferredLocale(c.req.header("accept-language"), asShown),
      partial: hit.response.status === "partial",
    });
    const mine = result.issues.filter((i) => i.path[0] !== undefined && Object.hasOwn(given, String(i.path[0])));
    if (mine.length) return c.json({ error: "Answers do not match the survey", issues: mine.map((i) => ({ path: ["answers", ...i.path], message: i.message })) }, 400);
    // Without the personal answers a condition can't show a question or offer a choice. Refuse rather than drop it; what
    // was checked holds no personal answer, so the refusal tells nothing.
    const dropped = mayRead ? [] : Object.keys(given).filter((k) => lost((given as Answers)[k], own(result.answers, k)));
    if (dropped.length) {
      const message = "This can't be corrected without permission to read personal answers: the question or a choice is not offered without them";
      return c.json({ error: "Answers do not match the survey", issues: dropped.map((k) => ({ path: ["answers", k], message })) }, 400);
    }
    const changes = Object.fromEntries(Object.keys(given).map((k) => [k, own(result.answers, k)]).filter(([, v]) => v !== undefined)) as Answers;
    // Put on top of the answers as stored when the change is written, so a correction made at the same moment is kept.
    const revision = await reviewStore.editAnswers(id, responseId, (current) => ({ ...current, ...changes }), whoIs(c), reason ?? null);
    if (!revision) return c.json({ error: "No such response" }, 404);
    const edited = revision.after;
    await reopenApprovals(staffOrigin(c), hit.survey, { ...hit.response, answers: revision.before }, { ...hit.response, answers: edited });
    // A quiz response is scored again on the corrected answers. A score that was already released stays released. A
    // score that rests on personal data is left as it was for someone who may not read it: the new one would tell it.
    if (hit.survey.settings?.quiz && hit.response.status !== "partial" && (mayRead || !scoringReadsPersonal(hit.survey, personalKeys([hit.survey], hit.response.piiKeys)))) {
      const hidden = (hit.response.meta?.hidden ?? {}) as Record<string, string>;
      const rescored = withQuiz(hit.survey, { meta: hit.response.meta }, edited, hidden, false).meta!.quiz as Record<string, unknown>;
      // Only `meta.quiz`, on what is stored now: `hit` was read a while ago.
      await changeMeta(id, responseId, (meta) => ({ ...meta, quiz: { ...rescored, ...((meta.quiz as { released?: boolean } | undefined)?.released === true ? { released: true } : {}) } }));
    }
    const shown = await withoutPii(c, hit.survey, { ...hit.response, answers: revision.before });
    const shownAfter = await withoutPii(c, hit.survey, { ...hit.response, answers: revision.after });
    return c.json({ ...revision, before: shown.answers, after: shownAfter.answers }, 200);
  });
  app.openapi(routes.listRevisions, async (c) => {
    if (!reviewStore) return c.json(NO_REVIEWS, 501);
    const { id, responseId } = c.req.valid("param");
    const hit = await found(id, responseId);
    if (!hit) return c.json({ error: "No such response" }, 404);
    const items = [];
    for (const r of await reviewStore.listRevisions(id, responseId)) {
      items.push({ ...r, before: (await withoutPii(c, hit.survey, { ...hit.response, answers: r.before })).answers, after: (await withoutPii(c, hit.survey, { ...hit.response, answers: r.after })).answers });
    }
    return c.json({ items }, 200);
  });

  app.openapi(routes.recomputeQuality, async (c) => {
    const { id } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    if (!survey.settings?.quality) return c.json({ error: "This survey has no settings.quality" }, 400);
    // Two passes over the completed responses, a page at a time, newest first (step 4.6). Pass 1 builds the median time
    // and the duplicates; pass 2 reads them again and writes `meta.quality`. Nothing but the counts and the fingerprints
    // of one duplicate window is kept.
    const recount = qualityRecount(survey);
    /** The newest response pass 1 read: one that came in since was checked when it was submitted, and is not in the window. */
    let newest: { createdAt: string; id: string } | undefined;
    let readAny = false;
    for await (const page of responsePages(repo, id, { status: "complete" })) {
      if (!readAny) newest = page[0];
      readAny = true;
      for (const r of page) recount.add(r);
    }
    /** Newer than the first one pass 1 read, in the order the pages go by. */
    const addedSince = (r: SurveyResponse) => r.createdAt > newest!.createdAt || (r.createdAt === newest!.createdAt && r.id > newest!.id);
    let checked = 0;
    let flagged = 0;
    const write = async (r: SurveyResponse, result: QualityResult) => {
      checked++;
      if (result.flags.length) flagged++;
      // Only the quality: `r` was read a while ago, and the rest of its `meta` may have changed since.
      await changeMeta(id, r.id, (meta) => ({ ...meta, quality: result }));
    };
    if (!readAny) return c.json({ checked: 0, flagged: 0 }, 200);
    if (recount.ordered) {
      const pass = recount.finish();
      for await (const page of responsePages(repo, id, { status: "complete" })) {
        for (const r of page) if (!addedSince(r)) await write(r, pass.check(r));
      }
    } else {
      // The stored times were not in order, so the duplicates can't be trusted: the whole table is checked in memory, as
      // before the recount existed.
      log.warn("quality recompute: responses out of order, checking them in memory", { surveyId: id });
      const all: SurveyResponse[] = [];
      for await (const page of responsePages(repo, id, { status: "complete" })) all.push(...page);
      const report = qualityReport(survey, all);
      for (const r of all) await write(r, report.get(r.id)!);
    }
    return c.json({ checked, flagged }, 200);
  });
}
