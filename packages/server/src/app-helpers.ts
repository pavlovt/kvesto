import { createHash, createHmac } from "node:crypto";
import { bodyLimit } from "hono/body-limit";
import {
  collectHidden,
  formatBytes,
  matchingQuotas,
  type ExpressionFunctions,
  refusalOf,
  resolveLogic,
  scoreSurvey,
  surveyExpressions,
  itemKeyOf,
  repeatItems,
  walkElements,
  type Answers,
  type ClosedReason,
  type ItemPath,
  type Survey,
  type SurveyResponse,
} from "@kvesto/core";
import { purposeKey } from "./keys.js";
import type { Contact, Invite } from "./invitations.js";
import type { QuotaLimit, ResponseFilter, SurveyRepository } from "./repository.js";
import type { User } from "./workspaces.js";

// Pure helpers of `createApp`: nothing here reads the options, the repository or the Hono app.

export const CLOSED: Record<ClosedReason, [401 | 403 | 409, string]> = {
  "not-open": [403, "This survey isn't open yet"],
  closed: [403, "This survey is closed"],
  full: [409, "This survey has all the responses it takes"],
  answered: [409, "This survey takes one response per person, and there is one already"],
  "sign-in": [401, "This survey needs a signed-in respondent"],
};
export const BROWSER_ID = /^[A-Za-z0-9_-]{16,64}$/;

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;
const CLIENT_META = ["browserId", "honeypot", "start", "challenge", "test", "quality", "idempotencyKey", "heldBefore"];
/** The response's meta without what the client sends only for checks (browser id, honeypot, start token, CAPTCHA). */
export function withoutBrowserId<T extends { meta?: Record<string, unknown> }>(input: T): T {
  if (!input.meta) return input;
  const meta: Record<string, unknown> = Object.fromEntries(Object.entries(input.meta).filter(([k]) => !CLIENT_META.includes(k)));
  // Times per page and question (M59): keep only what is a plausible number of seconds, and not too many of them.
  if ("timings" in meta) {
    const raw = meta.timings;
    const kept =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? Object.entries(raw).filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 86_400).slice(0, 200)
        : [];
    if (kept.length) meta.timings = Object.fromEntries(kept);
    else delete meta.timings;
  }
  if (Object.keys(meta).length === Object.keys(input.meta).length && meta.timings === input.meta.timings) return input;
  return { ...input, meta: Object.keys(meta).length ? meta : undefined };
}

/** The declared hidden fields' values in a response's `meta.hidden`: strings only, cut to 500 characters. */
export function hiddenOf(survey: Survey, meta: Record<string, unknown> | undefined): Record<string, string> {
  const given = meta?.hidden;
  if (!given || typeof given !== "object") return {};
  const strings = Object.fromEntries(Object.entries(given).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  return collectHidden(survey, strings);
}

/** The response with only the declared hidden fields kept in `meta.hidden`. */
export function withHidden<T extends { meta?: Record<string, unknown> }>(input: T, hidden: Record<string, string>): T {
  if (!input.meta?.hidden) return input;
  const { hidden: _given, ...meta } = input.meta;
  const next = { ...meta, ...(Object.keys(hidden).length ? { hidden } : {}) };
  return { ...input, ...(Object.keys(next).length ? { meta: next } : { meta: undefined }) };
}

/** `name:value` query values as an object; names must be ids (letters, digits, - and _). */
function pairs(values: string[] | undefined): Record<string, string> {
  return Object.fromEntries(
    (values ?? [])
      .filter((v) => v.includes(":"))
      .map((v) => [v.slice(0, v.indexOf(":")), v.slice(v.indexOf(":") + 1)] as const)
      .filter(([k]) => /^[A-Za-z0-9_-]+$/.test(k)),
  );
}

export const encodeCursor = (r: { createdAt: string; id: string }) => Buffer.from(`${r.createdAt}|${r.id}`).toString("base64url");
export function decodeCursor(cursor: string): { createdAt: string; id: string } | undefined {
  const [createdAt, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  return createdAt && id && /^\d{4}-\d{2}-\d{2}T/.test(createdAt) ? { createdAt, id } : undefined;
}

/** Whether the client says a time limit ran out. Only a claim: see `lateFor` in `routes/responses.ts` for when it is believed. */
export function timedOut(survey: Survey, meta: Record<string, unknown> | undefined): boolean {
  const claimed = Boolean((meta?.quiz as { timedOut?: unknown } | undefined)?.timedOut ?? meta?.timedOut);
  return claimed && timeLimitOf(survey) !== null;
}

/** The shortest time limit of the survey (its quiz's or a page's) in seconds: the soonest one can run out. */
export function timeLimitOf(survey: Survey): number | null {
  const limits = [survey.settings?.quiz?.timeLimit, ...survey.pages.map((p) => p.timeLimit)].filter((t): t is number => typeof t === "number" && t > 0);
  return limits.length ? Math.min(...limits) : null;
}

/** The meta without a claim that a time limit ran out. */
export function withoutTimeout(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return meta;
  const { timedOut: _claim, ...rest } = meta;
  const quiz = rest.quiz as Record<string, unknown> | undefined;
  if (quiz && typeof quiz === "object" && "timedOut" in quiz) {
    const { timedOut: _q, ...left } = quiz;
    rest.quiz = left;
  }
  return rest;
}

/** Clock difference allowed between the server that signed the start time and the one checking a time-out. */
export const TIMEOUT_SLACK_MS = 5_000;

/** The response with its quiz score worked out here, never taken from the client. */
export function withQuiz<T extends { meta?: Record<string, unknown> }>(
  survey: Survey,
  input: T,
  answers: Answers,
  hidden: Record<string, string>,
  partial: boolean,
): T {
  const quiz = survey.settings?.quiz;
  const { quiz: _given, ...meta } = input.meta ?? {};
  if (!quiz || partial) return input.meta?.quiz ? { ...input, meta } : input;
  const logic = resolveLogic(survey, answers, Object.keys(hidden).length ? { hidden } : {});
  const s = scoreSurvey(survey, logic.answers, logic.visibleQuestions);
  return {
    ...input,
    meta: {
      ...meta,
      quiz: {
        score: s.score,
        max: s.max,
        ...(s.passed !== undefined ? { passed: s.passed } : {}),
        ...(timedOut(survey, input.meta) ? { timedOut: true } : {}),
        released: quiz.releaseScores !== "manual",
      },
    },
  };
}

/** A respondent's reply: an unreleased quiz result is not theirs to see yet. */
export function forRespondent<T extends { meta?: Record<string, unknown> | undefined }>(response: T): T {
  const quiz = response.meta?.quiz as { released?: boolean } | undefined;
  return quiz?.released === false ? ({ ...response, meta: { ...response.meta, quiz: { released: false } } } as T) : response;
}

const ANSWER_KEYS = new Set(["correctAnswer", "points", "partialCredit", "penalty", "feedback"]);

/**
 * The survey without its quiz answer keys. Done only when the score is released by hand and nothing in the survey
 * works the score out in the browser; otherwise the browser needs the keys, and they are public.
 */
export function withoutAnswerKeys(survey: Survey): Survey {
  const quiz = survey.settings?.quiz;
  if (quiz?.releaseScores !== "manual" || surveyExpressions(survey).some((t) => /\b(?:max)?[sS]core\s*\(/.test(t))) return survey;
  return JSON.parse(
    JSON.stringify(survey, (key, value) => (ANSWER_KEYS.has(key) || (key === "score" && typeof value === "number") ? undefined : value)),
  ) as Survey;
}

/** The stored form of a resume token's secret. */
export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

/**
 * One entry of `meta.heldBefore`: the answer a response held at `key`, signed with the server's secret, so that only
 * the server can have written it (a response stored before this kept whatever `meta` the client sent).
 */
export const heldMark = (secret: string, key: string, value: unknown) =>
  createHmac("sha256", purposeKey(secret, "held-answer")).update(JSON.stringify([key, String(value)])).digest("hex");

/** The marks of the answers to questions of `types`, at the top and in the items of repeating panels (keys as `panel.0.question`). */
export function heldMarks(secret: string, survey: Survey, answers: Answers, types: ReadonlySet<string>): string[] {
  const marks: string[] = [];
  walkElements(survey, (el, at) => {
    if (!types.has(el.type)) return;
    const repeats = at.repeats ?? [];
    const visit = (scope: Record<string, unknown>, path: ItemPath) => {
      const panel = repeats[path.length];
      if (panel === undefined) {
        const value = scope[el.id];
        if (value != null) marks.push(heldMark(secret, path.length ? itemKeyOf(path, el.id) : el.id, value));
        return;
      }
      repeatItems(scope[panel] as never).forEach((item, index) => visit(item as Record<string, unknown>, [...path, { panel, index }]));
    };
    // A question inside a repeating panel may also have been answered at the top.
    const top = (answers as Record<string, unknown>)[el.id];
    if (repeats.length && top != null) marks.push(heldMark(secret, el.id, top));
    visit(answers as Record<string, unknown>, []);
  });
  return marks;
}

/** The first Accept-Language tag the survey is translated into, else its default locale. */
export function preferredLocale(header: string | undefined, survey: Survey): string | undefined {
  const offered = new Set([survey.defaultLocale ?? "en", ...(survey.locales ?? [])]);
  const tags = (header ?? "")
    .split(",")
    .map((part) => part.split(";")[0]!.trim())
    .filter(Boolean);
  for (const tag of tags) {
    if (offered.has(tag)) return tag;
    const lang = tag.split("-")[0]!;
    if (offered.has(lang)) return lang;
  }
  return survey.defaultLocale;
}

/** Types a browser may show inline. Anything else is served as a download, so an uploaded page can't run as this origin. */
export const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"]);

export const DUPLICATE = { error: "The same answers were just submitted", reason: "duplicate" as const };

export const tooLarge = (bytes: number) =>
  bodyLimit({ maxSize: bytes, onError: (c) => c.json({ error: `Request bodies are limited to ${formatBytes(bytes)}` }, 413) });

export const userBody = (u: User) => ({ id: u.id, email: u.email, name: u.name, createdAt: u.createdAt, lastSeenAt: u.lastSeenAt, disabled: u.disabled, twoFactor: u.twoFactor });
export const nowIso = () => new Date().toISOString();

/** The quotas a completed response counts towards, with their limits. Test responses count towards none. */
export const quotasOf = (survey: Survey, answers: Answers, meta: Record<string, unknown> | undefined, functions?: ExpressionFunctions): QuotaLimit[] | undefined => {
  if (!survey.quotas?.length) return undefined;
  if (meta?.test === true) return [];
  const hidden = hiddenOf(survey, meta);
  return matchingQuotas(survey, answers, { functions, ...(Object.keys(hidden).length ? { hidden } : {}) }).map((q) => ({ id: q.id, limit: q.limit }));
};
/** The refusal for a response that would go over quota `id`. */
export const quotaFull = (survey: Survey, id: string) => {
  const quota = survey.quotas?.find((q) => q.id === id);
  return { error: CLOSED.full[1], reason: "full" as const, ...(quota ? { quota: refusalOf(quota) } : {}) };
};

export const invitedAs = (invited: { invite: Invite; contact: Contact } | null) => (invited ? { invite: { id: invited.invite.id, contactId: invited.contact.id } } : {});

/** The list and export filters from a request's query. */
export const filterOf = (c: { req: { queries: (k: string) => string[] | undefined } }, q: { status: "complete" | "partial" | "all"; from?: string; to?: string; test?: "exclude" | "include" | "only"; version?: number; review?: string; assignee?: string; tag?: string; flag?: string; unflagged?: string }) => {
  const hidden = pairs(c.req.queries("hidden"));
  const answers = pairs(c.req.queries("answer"));
  // A bare date for `to` means the whole of that day.
  const until = q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? `${q.to}T23:59:59.999Z` : q.to;
  return {
    status: q.status,
    ...(q.test && q.test !== "exclude" ? { test: q.test } : {}),
    ...(q.version ? { surveyVersion: q.version } : {}),
    ...(q.review ? { reviewStatus: q.review } : {}),
    ...(q.assignee ? { assignee: q.assignee } : {}),
    ...(q.tag ? { tag: q.tag } : {}),
    ...(q.flag ? { flag: q.flag } : {}),
    ...(q.unflagged === "true" ? { unflagged: true } : {}),
    ...(Object.keys(hidden).length ? { hidden } : {}),
    ...(Object.keys(answers).length ? { answers } : {}),
    ...(q.from ? { from: q.from } : {}),
    ...(until ? { to: until } : {}),
  };
};

export const PII_FILTER = { error: "Filtering on a personal (pii) question needs response:read-pii" };

/**
 * The responses of a survey a page at a time, newest first (the keyset order `listResponsesPage` pages by), letting
 * other requests run between pages. Empty pages are not yielded: a survey with no response yields nothing. Used by the
 * routes that count responses (summary, report, quality recount), so none of them holds every response (step 4.6).
 * `filter.status` defaults to `all` here.
 */
export async function* responsePages(
  repo: Pick<SurveyRepository, "listResponsesPage">,
  surveyId: string,
  filter: ResponseFilter = {},
  pageSize = 500,
): AsyncGenerator<SurveyResponse[]> {
  for (let after: { createdAt: string; id: string } | undefined; ; ) {
    const page = await repo.listResponsesPage(surveyId, { limit: pageSize, offset: 0, status: "all", ...filter, ...(after ? { after } : {}) });
    if (page.length) yield page;
    if (page.length < pageSize) return;
    after = page.at(-1)!;
    await new Promise((resolve) => setImmediate(resolve));
  }
}
