import type { OpenAPIHono } from "@hono/zod-openapi";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { answerFacts, maskResponse, piiQuestions, questionType, setOwn, walkElements, surveyAvailability, textOf, validateAnswers, SEED_PATTERN, hasRandomGroups, medianSeconds, qualityFlags, randomizeSurvey, type ClosedReason, type Answers, type SurveyResponse, type Survey } from "@kvesto/core";
import type { Context } from "hono";
import { startTime } from "../abuse.js";
import { purposeKey } from "../keys.js";
import { CLOSED, BROWSER_ID, IDEMPOTENCY_KEY, withoutBrowserId, hiddenOf, withHidden, timedOut, timeLimitOf, withoutTimeout, TIMEOUT_SLACK_MS, withQuiz, forRespondent, hashSecret, heldMark, heldMarks, preferredLocale, DUPLICATE, quotasOf, quotaFull, invitedAs } from "../app-helpers.js";
import type { AnswerVerifier, AnswerProblem, VerifyAnswers } from "../app.js";
import { parseInviteToken } from "../invitations.js";
import { responseMails } from "../mail.js";
import { QuotaFullError, ResponseCompleteError, SurveyFullError, type RespondentRecord } from "../repository.js";
import type { WebhookEvent } from "../webhooks.js";
import { isUniqueViolation } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** Respondents' responses: sending, resuming, updating, reading their own and deleting. */
export function registerResponses(app: OpenAPIHono, ctx: AppContext): void {
  const { options, log, repo, dispatcher, ipOf, spamStore, signingSecret, legacyKeys, originOfRequest, resignFiles, canReadPii, overResponseQuota, deleteWithFiles, claimFiles, inviteStore, qualityWindow, reopenApprovals } = ctx;
  /** Tell webhooks and `onResponse` about a stored response, without delaying the reply. */
  const notify = (survey: Survey, response: SurveyResponse) => {
    const event: WebhookEvent = response.status === "partial" ? "response.updated" : "response.completed";
    void (async () => {
      try {
        await options.onResponse?.(event, response, survey);
      } catch (e) {
        log.error("[kvesto] onResponse failed", e);
      }
      try {
        // Webhooks never carry `pii` answers: receivers can fetch them with a key that may read them.
        await dispatcher.emit(survey, event, maskResponse(survey, response));
      } catch (e) {
        log.error("[kvesto] queuing webhooks failed", e);
      }
    })();
  };
  /** Email about a response that has just been completed (see `sendMail`). */
  const mail = (c: Context, survey: Survey, response: SurveyResponse) => {
    const send = options.sendMail;
    if (!send || (!survey.settings?.notify && !survey.settings?.autoresponder)) return;
    // Only from `publicUrl`: a respondent made this request, and their Host header must not end up in a mail to the owners.
    const origin = options.publicUrl?.replace(/\/$/, "");
    const link = origin ? `${origin}/surveys/${encodeURIComponent(survey.id)}/responses/${encodeURIComponent(response.id)}` : undefined;
    void (async () => {
      for (const m of responseMails(survey, response, link)) {
        try {
          await send(m);
        } catch (e) {
          log.error("[kvesto] sending an email failed", e);
        }
      }
    })();
  };
  const respondentSecret = options.respondentSecret ?? "kvesto-respondent";
  const respondentKey = purposeKey(respondentSecret, "respondent");
  /**
   * Whether the survey takes this response now (its availability settings), and who it is from. `creating` for a
   * new response, `completing` when it is submitted.
   */
  const admit = async (
    c: Context,
    survey: Survey,
    meta: Record<string, unknown> | undefined,
    { creating, completing, invite }: { creating: boolean; completing: boolean; invite?: { id: string; contactId: string } },
  ): Promise<{ respondent: RespondentRecord } | { status: 400 | 401 | 403 | 409; body: { error: string; reason?: ClosedReason } }> => {
    const s = survey.settings ?? {};
    const given = options.identifyRespondent ? await options.identifyRespondent(c) : null;
    const id = typeof given === "string" && given.length > 0 && given.length <= 200 ? given : null;
    // What is hashed: the survey, the kind (`respondent`, `browser` or `invite`) and the value.
    let hashed: string | null = null;
    if (creating && s.oneResponsePer === "respondent" && id) hashed = `${survey.id}\0respondent\0${id}`;
    if (creating && s.oneResponsePer === "browser") {
      const browser = meta?.browserId;
      if (typeof browser !== "string" || !BROWSER_ID.test(browser)) {
        return { status: 400, body: { error: "This survey takes one response per browser: send meta.browserId (the runner does)" } };
      }
      hashed = `${survey.id}\0browser\0${browser}`;
    }
    // A personal link works once: a second response from it (draft or not) is refused by the unique key. A draft gets
    // the key when it starts, so finishing it without the header still uses the link up.
    if (creating && invite && !hashed) hashed = `${survey.id}\0invite\0${invite.id}`;
    // Stored: `r2:` and the hash with the respondent key (M93). A response stored before has the hash made with the
    // secret itself, which can't be converted (it is one-way): with `legacyKeys` it is looked up as well.
    const key = hashed === null ? null : `r2:${createHmac("sha256", respondentKey).update(hashed).digest("hex")}`;
    const counted = s.maxResponses !== undefined && (creating || completing);
    const completeResponses = counted ? await repo.countResponses(survey.id) : undefined;
    let answered = false;
    /** Answered under the hash stored before M93. */
    let answeredBefore = false;
    if (hashed !== null && key !== null) {
      answered = await repo.hasRespondent(survey.id, key);
      if (!answered && legacyKeys) answered = answeredBefore = await repo.hasRespondent(survey.id, createHmac("sha256", respondentSecret).update(hashed).digest("hex"));
    }
    const available = surveyAvailability(survey, {
      ...(completeResponses !== undefined ? { completeResponses } : {}),
      answered,
      identified: id !== null,
    });
    if (!available.open) {
      const [status, error] = CLOSED[available.reason];
      return { status, body: { error, reason: available.reason } };
    }
    // Without `oneResponsePer` only the unique key stops a second response from a personal link, and a hash stored
    // before M93 is another string, which it doesn't meet: such a draft refuses the second response here.
    if (answeredBefore && !s.oneResponsePer) {
      const [status, error] = CLOSED.answered;
      return { status, body: { error, reason: "answered" } };
    }
    return { respondent: { id: s.anonymous ? null : (id ?? (invite ? `contact:${invite.contactId}` : null)), key } };
  };
  /** A second response with the same respondent key, stored at the same moment, fails the unique index. */
  const duplicate = isUniqueViolation;
  /** Start tokens made before the keys per purpose (M93) are still taken with `legacyKeys`. */
  const legacy = { legacy: legacyKeys };
  /**
   * Whether a claimed time-out is believed: only when the signed start time (sent back as `meta.start`; for a draft,
   * the one it was created with, else when it was created) shows that the survey's shortest time limit has passed.
   */
  const lateFor = (survey: Survey, meta: Record<string, unknown> | undefined, draft?: { meta?: Record<string, unknown>; createdAt: string }) => {
    if (!timedOut(survey, meta)) return false;
    const started = startTime(signingSecret, survey.id, meta?.start, legacy) ?? startTime(signingSecret, survey.id, draft?.meta?.start, legacy) ?? (draft ? Date.parse(draft.createdAt) : null);
    return started !== null && Date.now() - started >= timeLimitOf(survey)! * 1000 - TIMEOUT_SLACK_MS;
  };

  /**
   * Bot friction from `settings.antiSpam`: the honeypot on every save, and on submission the minimum time (from the
   * signed start token, or when a partial response was created) and the CAPTCHA.
   */
  const spamCheck = async (
    c: Context,
    survey: Survey,
    meta: Record<string, unknown> | undefined,
    { completing, createdAt }: { completing: boolean; createdAt?: string },
  ): Promise<{ status: 400; body: { error: string; reason?: "spam" } } | null> => {
    const rules = survey.settings?.antiSpam;
    if (!rules) return null;
    const spam = (error: string) => ({ status: 400 as const, body: { error, reason: "spam" as const } });
    if (rules.honeypot && typeof meta?.honeypot === "string" && meta.honeypot !== "") return spam("Refused as spam");
    if (!completing) return null;
    if (rules.minSeconds) {
      const started = startTime(signingSecret, survey.id, meta?.start, legacy) ?? (createdAt ? Date.parse(createdAt) : null);
      if (started === null || Date.now() - started < rules.minSeconds * 1000) return spam("Submitted too fast");
    }
    if (rules.challenge) {
      if (!options.verifyChallenge) throw new Error(`Survey "${survey.id}" needs a challenge, but createApp() has no verifyChallenge`);
      const token = meta?.challenge;
      if (typeof token !== "string" || token === "" || token.length > 4096 || !(await options.verifyChallenge(c, token, ipOf(c)))) {
        return spam("The challenge was not passed");
      }
    }
    return null;
  };
  /** Whether the same answers came from the same address and browser within `antiSpam.duplicateWindow`. */
  const isDuplicate = async (c: Context, survey: Survey, answers: Answers) => {
    const window = survey.settings?.antiSpam?.duplicateWindow;
    if (!window) return false;
    const print = createHash("sha256").update(`${ipOf(c)}\0${c.req.header("user-agent") ?? ""}\0${JSON.stringify(answers)}`).digest("hex");
    return (await spamStore.hit(`duplicate:${survey.id}:${print}`, window * 1000)).count > 1;
  };

  /**
   * What is stored, after privacy rules: consent questions get the text and time they were agreed to, and an
   * anonymous survey keeps only non-identifying meta and the hidden fields in `anonymousHidden`.
   */
  const finalize = <T extends { answers: Answers; meta?: Record<string, unknown> }>(survey: Survey, input: T, partial: boolean): T => {
    const { consent: _given, ...rest } = input.meta ?? {};
    let meta: Record<string, unknown> = rest;
    if (!partial) {
      const consent: Record<string, { text: string; at: string }> = {};
      const at = new Date().toISOString();
      walkElements(survey, (el) => {
        if (el.type === "boolean" && el.consent && input.answers[el.id] === true) {
          setOwn(consent, el.id, { text: textOf(el.title, survey.defaultLocale, survey.defaultLocale), at });
        }
      });
      if (Object.keys(consent).length) meta = { ...meta, consent };
    }
    if (survey.settings?.anonymous) {
      const keep = new Set(survey.settings.anonymousHidden ?? []);
      const hidden = Object.fromEntries(Object.entries((meta.hidden ?? {}) as Record<string, string>).filter(([k]) => keep.has(k)));
      meta = Object.fromEntries(Object.entries(meta).filter(([k]) => ["progress", "quiz", "timedOut", "consent"].includes(k)));
      if (Object.keys(hidden).length) meta.hidden = hidden;
    }
    return { ...input, meta: Object.keys(meta).length ? meta : undefined };
  };
  /** Validate answers (partial ones need nothing yet), in the respondent's language when the survey has it. */
  const check = (
    survey: Survey,
    answers: Answers,
    partial: boolean,
    acceptLanguage: string | undefined,
    hidden: Record<string, string> = {},
    meta?: Record<string, unknown>,
    /**
     * A time limit ran out (see `lateFor`): required answers may be missing, but not consent, nor a question whose
     * type is registered with `requiredOnTimeout` (a payment or booking, which only the server can vouch for).
     */
    late = false,
  ) => {
    // What this respondent was shown: A/B groups reduced to the member the seed picks (the order doesn't matter here).
    const seed = meta?.seed;
    if (hasRandomGroups(survey)) {
      if (typeof seed !== "string" || !SEED_PATTERN.test(seed)) {
        return { bad: { error: "This survey shows each respondent one of several groups: send meta.seed (the runner does)" } };
      }
      survey = randomizeSurvey(survey, seed);
    } else if (seed !== undefined && (typeof seed !== "string" || !SEED_PATTERN.test(seed))) {
      return { bad: { error: "meta.seed must be 1 to 64 letters, digits, _ or -" } };
    }
    const settings = { hidden, validators: options.validators, functions: options.functions, locale: preferredLocale(acceptLanguage, survey) };
    const result = validateAnswers(survey, answers, { ...settings, partial: partial || late });
    if (late && !partial) {
      // Consent, payments and bookings are never skipped: the full check's issues about those questions count (also
      // inside the items of repeating panels, where the question's id ends the issue's path).
      const kept = new Set<string>();
      walkElements(survey, (el) => void (((el.type === "boolean" && el.consent) || questionType(el.type)?.requiredOnTimeout) && kept.add(el.id)));
      if (kept.size) {
        const full = validateAnswers(survey, answers, { ...settings, partial: false }).issues;
        const seen = new Set(result.issues.map((i) => JSON.stringify(i.path)));
        result.issues.push(...full.filter((i) => kept.has(String(i.path.at(-1))) && !seen.has(JSON.stringify(i.path))));
      }
    }
    if (!result.issues.length) return { answers: result.answers };
    return {
      bad: {
        error: "Answers do not match the survey",
        issues: result.issues.map((i) => ({ path: ["answers", ...i.path], message: i.message })),
      },
    };
  };

  const verifiers = [options.verifyAnswers ?? []].flat().map((v): Exclude<AnswerVerifier, VerifyAnswers> => (typeof v === "function" ? { verify: v } : v));
  const refusal = (problems: AnswerProblem[]) =>
    problems.length
      ? { error: "Answers do not match the survey", issues: problems.map((p) => ({ path: ["answers", p.questionId], message: p.message })) }
      : null;

  const claimedTypes = new Set(verifiers.flatMap((v) => v.claims ?? []));
  type HeldBefore = (key: string, value: unknown) => boolean;

  /** The 400 body when `verifyAnswers` refuses a completed response's answers, or null. `stored`, `heldBefore`: see `verifyAnswers`. */
  const verified = async (survey: Survey, answers: Answers, partial: boolean, stored?: Answers, heldBefore?: HeldBefore) => {
    if (partial) return null;
    const problems: AnswerProblem[] = [];
    for (const v of verifiers) problems.push(...(await v.verify(survey, answers, stored, heldBefore)));
    return refusal(problems);
  };

  /**
   * Stores a response with `store` once every verifier's `commit` has used up what it checked, and gives that back
   * (`release`) when a later commit refuses or storing throws: a payment or booking is only used by a stored response.
   * `refused` is the 400 body of a commit's refusal (nothing was stored); a partial response commits nothing.
   * `stored`, `heldBefore`: of the completed response being edited, see `verifyAnswers`.
   */
  const storeCommitted = async <T>(survey: Survey, answers: Answers, partial: boolean, store: () => Promise<T>, stored?: Answers, heldBefore?: HeldBefore) => {
    const committed: typeof verifiers = [];
    const release = async () => {
      for (const v of committed) {
        try {
          await v.release?.(survey, answers, stored, heldBefore);
        } catch (e) {
          log.error("[kvesto] verifyAnswers release failed", e);
        }
      }
    };
    for (const v of partial ? [] : verifiers) {
      let problems: AnswerProblem[];
      try {
        problems = (await v.commit?.(survey, answers, stored, heldBefore)) ?? [];
      } catch (e) {
        await release();
        throw e;
      }
      if (problems.length) {
        await release();
        return { refused: refusal(problems)! };
      }
      committed.push(v);
    }
    try {
      return { stored: await store() };
    } catch (e) {
      await release();
      throw e;
    }
  };

  /** Quality flags (M79): with `settings.quality`, a completed response gets `meta.quality` (the flags it triggers and how long it took). */
  const withQuality = async <T extends { answers: Answers; meta?: Record<string, unknown> }>(survey: Survey, record: T, partial: boolean): Promise<T> => {
    if (partial || !survey.settings?.quality) return record;
    const recent = await qualityWindow.get(survey.id, JSON.stringify(survey), () => repo.listResponsesPage(survey.id, { limit: 500, offset: 0, status: "complete" }));
    const candidate = { id: "", surveyId: survey.id, createdAt: new Date().toISOString(), answers: record.answers, meta: record.meta } as SurveyResponse;
    return { ...record, meta: { ...record.meta, quality: qualityFlags(survey, candidate, { median: medianSeconds(survey, recent), others: recent }) } };
  };

  /** The invitation the request's `X-Kvesto-Invite` header names. Null without the header, a refusal for a wrong or used token. */
  const inviteOf = async (c: Context, surveyId: string) => {
    const given = c.req.header("x-kvesto-invite");
    if (!given) return null;
    const parsed = parseInviteToken(given);
    const found = parsed && inviteStore ? await inviteStore.findInvite(surveyId, parsed.id) : null;
    if (!parsed || !found || !parsed.matches(found.invite.tokenHashes)) return { status: 403 as const, body: { error: "Wrong invitation link" } };
    if (found.invite.completedAt) {
      const [status, error] = CLOSED.answered;
      return { status, body: { error, reason: "answered" as const } };
    }
    return found;
  };

  app.openapi(routes.submitResponse, async (c) => {
    const { id } = c.req.valid("param");
    const given = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const partial = given.status === "partial";
    // A time-out the start time doesn't bear out is dropped: it would let required answers be skipped.
    const late = !partial && lateFor(survey, given.meta);
    const input = late ? given : { ...given, meta: withoutTimeout(given.meta) };
    // A retry of a submission that was stored already (an offline queue sending twice) gets the stored response back.
    const rawKey = input.meta?.idempotencyKey;
    if (rawKey !== undefined && !(typeof rawKey === "string" && IDEMPOTENCY_KEY.test(rawKey))) return c.json({ error: "Invalid idempotency key" }, 400);
    const idempotencyKey = rawKey as string | undefined;
    if (idempotencyKey) {
      const stored = await repo.findResponseByKey(id, idempotencyKey);
      if (stored) return c.json(replayOf(stored), 200);
    }
    const invited = await inviteOf(c, id);
    if (invited && "body" in invited) return c.json(invited.body, invited.status);
    const admitted = await admit(c, survey, input.meta, { creating: true, completing: !partial, ...invitedAs(invited) });
    if (!("respondent" in admitted)) return c.json(admitted.body, admitted.status);
    const { respondent } = admitted;
    const hidden = hiddenOf(survey, input.meta);
    const spam = await spamCheck(c, survey, input.meta, { completing: !partial });
    if (spam) return c.json(spam.body, spam.status);
    const checked = check(survey, input.answers, partial, c.req.header("accept-language"), hidden, input.meta, late);
    if ("bad" in checked) return c.json(checked.bad, 400);
    if (!partial && (await isDuplicate(c, survey, checked.answers))) return c.json(DUPLICATE, 409);
    const overQuota = await overResponseQuota(survey, checked.answers, originOfRequest(c));
    if (overQuota) return c.json(overQuota, 413);
    const refused = await verified(survey, checked.answers, partial);
    if (refused) return c.json(refused, 400);
    // Answers to questions hidden by conditional logic are dropped, as the core runtime does. What the verifiers checked
    // is used up (`commit`) only when the response is stored, below.
    const { status: _status, ...kept } = withoutBrowserId(input);
    const rest = withQuiz(survey, withHidden(kept, hidden), checked.answers, hidden, partial);
    const record = await withQuality(survey, finalize(survey, { ...rest, answers: checked.answers }, partial), partial);
    // Every response gets a token: it resumes a partial one, and lets the respondent download or delete theirs.
    const secret = randomBytes(32).toString("base64url");
    try {
      if (!partial) {
        const quotas = quotasOf(survey, checked.answers, record.meta, options.functions);
        const max = survey.settings?.maxResponses;
        const result = await storeCommitted(survey, checked.answers, partial, () =>
          repo.saveResponse(id, record, { respondent, tokenHash: hashSecret(secret), ...(quotas ? { quotas } : {}), ...(idempotencyKey ? { idempotencyKey } : {}), ...(max !== undefined ? { maxResponses: max } : {}) }),
        );
        if ("refused" in result) return c.json(result.refused, 400);
        const saved = result.stored;
        await claimFiles(survey, saved);
        qualityWindow.add(id, saved);
        if (invited) await inviteStore!.markCompleted(invited.invite.id, survey.settings?.anonymous ? null : saved.id, new Date().toISOString());
        notify(survey, saved);
        mail(c, survey, saved);
        return c.json({ ...forRespondent(saved), resumeToken: `${saved.id}.${secret}` }, 201);
      }
      const saved = await repo.savePartialResponse(id, record, hashSecret(secret), respondent, idempotencyKey);
      await claimFiles(survey, saved);
      // The draft is kept with the invitation, so finishing it without the header still completes the invitation.
      if (invited) await inviteStore!.markStarted(invited.invite.id, new Date().toISOString(), saved.id);
      notify(survey, saved);
      return c.json({ ...forRespondent(saved), resumeToken: `${saved.id}.${secret}` }, 201);
    } catch (e) {
      if (e instanceof QuotaFullError) return c.json(quotaFull(survey, e.quotaId), 409);
      const full = e instanceof SurveyFullError;
      if (!full && !duplicate(e)) throw e;
      // Two sends of the same submission at once: the second finds the first.
      const stored = idempotencyKey ? await repo.findResponseByKey(id, idempotencyKey) : null;
      if (stored) return c.json(replayOf(stored), 200);
      if (full) return c.json({ error: CLOSED.full[1], reason: "full" as const }, 409);
      const [status, error] = CLOSED.answered;
      return c.json({ error, reason: "answered" as const }, status);
    }
  });

  /** What a retry gets back: which response it is, not its answers (the key is not a secret). */
  const replayOf = (r: { id: string; status?: "partial" | "complete" | undefined; createdAt: string }) => ({ id: r.id, ...(r.status ? { status: r.status } : {}), createdAt: r.createdAt });

  /** A response, if `token` is its token. */
  const ownedResponse = async (surveyId: string, responseId: string, token: string) => {
    const found = await repo.loadResponse(surveyId, responseId);
    if (!found) return { status: 404 as const, error: "Response not found" };
    const [rid, secret = ""] = token.split(".");
    const expected = Buffer.from(found.tokenHash ?? "", "hex");
    const given = Buffer.from(hashSecret(secret), "hex");
    if (rid !== responseId || !found.tokenHash || expected.length !== given.length || !timingSafeEqual(expected, given)) {
      return { status: 403 as const, error: "Wrong token" };
    }
    return { response: found.response };
  };

  app.openapi(routes.myResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const found = await ownedResponse(id, responseId, c.req.valid("json").token);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    return c.json(found.response && forRespondent(found.response), 200);
  });

  app.openapi(routes.forgetResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const found = await ownedResponse(id, responseId, c.req.valid("json").token);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    const deleted = await repo.deleteResponse(id, responseId);
    qualityWindow.drop(id);
    if (deleted) {
      // The respondent's own uploads go whoever else names them: naming someone's file must not keep it alive. An
      // admin's delete and the purge leave a file another response names, which may be a second send of this one.
      await repo.deleteOwnedFiles(id, deleted.id);
      await deleteWithFiles(id, [deleted]);
    }
    return c.body(null, 204);
  });

  app.openapi(routes.deleteResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const deleted = await repo.deleteResponse(id, responseId);
    qualityWindow.drop(id);
    if (!deleted) return c.json({ error: "Response not found" }, 404);
    await deleteWithFiles(id, [deleted]);
    return c.body(null, 204);
  });

  /** A partial response, if `token` is its resume token. */
  const partialFor = async (surveyId: string, responseId: string, token: string, allowEdit = false) => {
    const found = await repo.loadResponse(surveyId, responseId);
    if (!found) return { status: 404 as const, error: "Response not found" };
    const [rid, secret = ""] = token.split(".");
    const expected = Buffer.from(found.tokenHash ?? "", "hex");
    const given = Buffer.from(hashSecret(secret), "hex");
    if (rid !== responseId || !found.tokenHash || expected.length !== given.length || !timingSafeEqual(expected, given)) {
      return { status: 403 as const, error: "Wrong resume token" };
    }
    // A survey with `allowEdit` lets the token holder change a submitted response too.
    if (found.response.status !== "partial" && !allowEdit) return { status: 409 as const, error: "The response is already complete" };
    return { response: found.response };
  };

  app.openapi(routes.updateResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const { token, ...input } = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    if (!survey) return c.json({ error: "Survey not found" }, 404);
    const found = await partialFor(id, responseId, token, survey.settings?.allowEdit);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    const partial = input.status === "partial";
    if (partial && found.response!.status !== "partial") return c.json({ error: "A submitted response can't go back to a draft" }, 409);
    const invited = await inviteOf(c, id);
    if (invited && "body" in invited) return c.json(invited.body, invited.status);
    const admitted = await admit(c, survey, input.meta, { creating: false, completing: !partial && found.response!.status === "partial" });
    if (!("respondent" in admitted)) return c.json(admitted.body, admitted.status);
    const spam = await spamCheck(c, survey, input.meta, { completing: !partial, createdAt: found.response!.createdAt });
    if (spam) return c.json(spam.body, spam.status);
    // The sent meta is merged into the stored one (a partial save that sends only `progress` keeps the rest, such as
    // `start` and `hidden`); `hidden` merges per key.
    const keptMeta = found.response!.meta;
    const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
    const merged = keptMeta || input.meta ? { ...keptMeta, ...input.meta } : undefined;
    if (merged && "hidden" in merged) {
      merged.hidden = { ...asObject(keptMeta?.hidden), ...asObject(input.meta?.hidden) };
    }
    const claimed = withoutBrowserId({ meta: merged }).meta;
    // Only a draft can run out of time; an edit of a submitted response is checked in full.
    const late = !partial && found.response!.status === "partial" && lateFor(survey, claimed, found.response!);
    const meta = late ? claimed : withoutTimeout(claimed);
    const hidden = hiddenOf(survey, meta);
    const checked = check(survey, input.answers, partial, c.req.header("accept-language"), hidden, meta, late);
    if ("bad" in checked) return c.json(checked.bad, 400);
    if (!partial && (await isDuplicate(c, survey, checked.answers))) return c.json(DUPLICATE, 409);
    const overQuota = await overResponseQuota(survey, checked.answers, originOfRequest(c));
    if (overQuota) return c.json(overQuota, 413);
    // An edit of a completed response: what its stored answers hold is its own already (see `verifyAnswers`).
    const stored = found.response!.status === "partial" ? undefined : found.response!.answers;
    // What earlier edits of it replaced is its own too.
    const earlier = Array.isArray(keptMeta?.heldBefore) ? (keptMeta.heldBefore as string[]) : [];
    const marks = new Set(earlier);
    const heldBefore = stored ? (key: string, value: unknown) => marks.has(heldMark(signingSecret, key, value)) : undefined;
    const refused = await verified(survey, checked.answers, partial, stored, heldBefore);
    if (refused) return c.json(refused, 400);
    const record = await withQuality(
      survey,
      finalize(
        survey,
        withQuiz(
          survey,
          withHidden({ ...input, meta, answers: checked.answers, status: partial ? ("partial" as const) : ("complete" as const) }, hidden),
          checked.answers,
          hidden,
          partial,
        ),
        partial,
      ),
      partial,
    );
    if (stored) {
      const now = new Set(heldMarks(signingSecret, survey, checked.answers, claimedTypes));
      const replaced = heldMarks(signingSecret, survey, stored, claimedTypes).filter((m) => !now.has(m) && !marks.has(m));
      const kept = [...earlier, ...replaced].slice(-200);
      if (kept.length) record.meta = { ...record.meta, heldBefore: kept };
    }
    let updated: SurveyResponse;
    try {
      const quotas = partial ? undefined : quotasOf(survey, checked.answers, record.meta, options.functions);
      // A draft is updated only while it is still one, so another request completing it at the same moment wins once.
      const draft = found.response!.status === "partial";
      const max = draft && !partial ? survey.settings?.maxResponses : undefined;
      const result = await storeCommitted(survey, checked.answers, partial, () =>
        repo.updateResponse(id, responseId, record, {
          ...(quotas ? { quotas } : {}),
          ...(draft ? { onlyIfPartial: true } : {}),
          ...(max !== undefined ? { maxResponses: max } : {}),
        }),
        stored,
        heldBefore,
      );
      if ("refused" in result) return c.json(result.refused, 400);
      updated = result.stored;
      await claimFiles(survey, updated);
      qualityWindow.drop(id);
    } catch (e) {
      if (e instanceof QuotaFullError) return c.json(quotaFull(survey, e.quotaId), 409);
      if (e instanceof SurveyFullError) return c.json({ error: CLOSED.full[1], reason: "full" as const }, 409);
      if (e instanceof ResponseCompleteError) return c.json({ error: e.message }, 409);
      throw e;
    }
    const at = new Date().toISOString();
    if (invited) {
      await (partial ? inviteStore!.markStarted(invited.invite.id, at, updated.id) : inviteStore!.markCompleted(invited.invite.id, survey.settings?.anonymous ? null : updated.id, at));
    } else if (!partial && found.response!.status === "partial" && inviteStore?.findInviteByResponse) {
      // A draft started with a personal link and finished without the header completes that invitation too.
      const started = await inviteStore.findInviteByResponse(id, responseId);
      if (started) await inviteStore.markCompleted(started.id, survey.settings?.anonymous ? null : updated.id, at);
    }
    // An approval given to the answers before this change may not cover them as they are now.
    try {
      await reopenApprovals(options.publicUrl, survey, found.response!, updated);
    } catch (e) {
      // The answers are stored: the respondent is not told to send them again.
      log.error("[kvesto] checking a response's approvals failed", e);
    }
    notify(survey, updated);
    if (!partial && found.response!.status === "partial") mail(c, survey, updated);
    return c.json(forRespondent(updated), 200);
  });

  app.openapi(routes.releaseScore, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const found = await repo.loadResponse(id, responseId);
    if (!found) return c.json({ error: "Response not found" }, 404);
    const quiz = (found.response.meta?.quiz ?? null) as Record<string, unknown> | null;
    if (!quiz) return c.json({ error: "Not a quiz response" }, 409);
    const { id: _id, surveyId: _s, createdAt: _c, updatedAt: _u, ...input } = found.response;
    const updated = await repo.updateResponse(id, responseId, { ...input, meta: { ...input.meta, quiz: { ...quiz, released: true } } });
    // Like every route that returns a stored response: without response:read-pii the pii answers are masked.
    const survey = await repo.loadSurvey(id);
    const shown = survey && !(await canReadPii(c, id)) ? maskResponse(survey, updated, piiQuestions(survey)) : updated;
    return c.json(resignFiles(shown, originOfRequest(c), answerFacts(survey)), 200);
  });

  app.openapi(routes.resumeResponse, async (c) => {
    const { id, responseId } = c.req.valid("param");
    const survey = await repo.loadSurvey(id);
    const found = await partialFor(id, responseId, c.req.valid("json").token, survey?.settings?.allowEdit);
    if (!("response" in found)) return c.json({ error: found.error }, found.status);
    return c.json(forRespondent(found.response!), 200);
  });
}
