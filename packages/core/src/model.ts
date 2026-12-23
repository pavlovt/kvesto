import { matchingQuotas, quotaRefusalOf } from "./quotas.js";
import { answeredInBrowser, browserId, closedReasonOf, rememberAnswered, surveyAvailability, type ClosedReason } from "./availability.js";
import {
  localizeSurvey,
  ChoiceSchema,
  OTHER_CHOICE,
  otherKey,
  type Choice,
  type Element,
  type EndScreen,
  ITEM_CHOICE,
  allQuestions,
  fileRules,
  isFileLike,
  isQuestion,
  migrateSurvey,
  OTHER_SUFFIX,
  own,
  setOwn,
  walkElements,
  type Panel,
  type RepeatItem,
  type AnswerValue,
  type Answers,
  type FileAnswer,
  type Page,
  type Question,
  type ResponseInput,
  type Survey,
  type SurveyInput,
  type SurveyResponse,
} from "@kvesto/schema";
import type { ProgressDraft, SurveyStorage } from "./storage.js";
import { fileToDataUrl } from "./files.js";
import { evaluateCondition, isEmptyAnswer, repeatChoices, repeatItems, repeatTarget, resolveLogic, visibleElements, type LogicOptions, type SurveyLogic } from "./logic.js";
import { surveyVariables, unknownFunctions, type EvaluateOptions, type ExpressionFunctions } from "./expression.js";
import { pipeText } from "./piping.js";
import { estimateMinutes, estimateSeconds, pickEndScreen, redirectUrl } from "./screens.js";
import { SEED_PATTERN, hasRandomization, newSeed, randomizeSurvey } from "./random.js";
import { message } from "./i18n.js";
import { checkQuestionTypes } from "./question-types.js";
import { scoreSurvey, type SurveyScore } from "./scoring.js";
import { defaultAnswer, itemKeyOf, validateAnswer, validateFile, validateRepeat, validationTargets, type ItemPath } from "./validate.js";
import type { CustomValidators } from "./validators.js";

export interface CreateSurveyOptions {
  /** Survey JSON. Validated (and migrated from older schema versions) on creation. */
  survey: SurveyInput | Survey | unknown;
  /** Where to save the response. Optional: without it the core is fully backend-free. */
  storage?: SurveyStorage;
  /**
   * Called after a successful completion with the response (stored or not). If it throws and there is a `storage`, the
   * survey stays completed (the response is saved) and the error is logged; with no storage the respondent can retry.
   */
  onComplete?: (result: CompletionResult) => void | Promise<void>;
  /** Called whenever an answer changes, with the question id (or the repeating panel id for item changes). */
  onChange?: (answers: Answers, questionId: string) => void;
  /** Pre-filled answers. */
  initialAnswers?: Answers;
  /** Extra data stored with the response (e.g. source, user id). */
  meta?: Record<string, unknown>;
  /** The seed for random orders and A/B groups. Leave it out for a new random one; use `model.seed` to read it. */
  seed?: string;
  /** Functions for the survey's `custom` validators, by name. Register the same ones on the server. */
  validators?: CustomValidators;
  /** Functions the survey's expressions may call, by name. Register the same ones on the server. */
  functions?: ExpressionFunctions;
  /**
   * The sources of questions with `choicesFrom: { source }`, by name. Each gets the answers of the question's
   * `dependsOn` questions (by id) and returns the choices, so the core makes no network calls of its own; see
   * `httpChoiceSource` for one that asks the server.
   */
  choiceSources?: Record<string, ChoiceSource>;
  /** The functions a trigger can `call`, by name. A survey that calls a name that isn't here fails to load. */
  actions?: Record<string, HostAction>;
  /** Called when a host action throws or rejects; the survey carries on. Default: log to the console. */
  onActionError?: (name: string, error: unknown) => void;
  /** The clock for `today()` and `age()` in expressions. Default: the system clock. */
  now?: () => Date;
  /**
   * The locale to show the survey in, such as "de" or "pt-BR". Missing
   * translations fall back to the language, then the survey's `defaultLocale`.
   * Default: the survey's `defaultLocale`, or "en".
   */
  locale?: string;
  /**
   * Continue from saved progress (from `storage.loadProgress`): its answers,
   * page and token, so the next saves update the same draft and completing
   * finishes it.
   */
  resume?: ProgressDraft;
  /**
   * How many complete responses the survey has, when the host knows (the hosted page does): with `settings.maxResponses`
   * reached the survey opens on its "full" screen instead of taking answers the server will refuse.
   */
  completeResponses?: number;
  /**
   * Save progress through `storage.saveProgress` after every page (or step)
   * change. Default true when the storage can. Call `saveProgress()` yourself
   * for other moments.
   */
  autoSaveProgress?: boolean;
  /** Called with the resume token after each progress save, e.g. to put it in a "continue later" link. */
  onProgress?: (token: string) => void;
  /** Values for the survey's `hiddenFields`, by name. Undeclared names are ignored. */
  hidden?: Record<string, string>;
  /**
   * For surveys with `settings.antiSpam.challenge`: returns a CAPTCHA token (from Turnstile, hCaptcha, reCAPTCHA…)
   * when the respondent submits. It is sent as `meta.challenge` for the server's `verifyChallenge`.
   */
  challenge?: () => string | Promise<string>;
  /**
   * Whether this respondent has answered already, for `settings.oneResponsePer`. Default: for "browser", whether
   * this browser submitted it (remembered in localStorage).
   */
  answered?: boolean;
  /**
   * Also read hidden fields from this URL's query parameters (pass `location.href`). Opt-in, and only
   * declared fields are read. Values passed in `hidden` win.
   */
  hiddenFromUrl?: string | URL;
}

/** What a host action (`{ type: "call" }` trigger) can see and do. */
export interface HostActionContext {
  /** A copy of the answers and of the survey's variables at the moment the trigger fired. */
  answers: Answers;
  variables: Record<string, unknown>;
  locale: string;
  /** Set an answer, the way a `setValue` trigger does: rules and other triggers run again. Does nothing once the survey is disposed. */
  setValue(question: string, value: AnswerValue | undefined): void;
  skipToPage(page: string): void;
  complete(): void;
  /** Fires on `dispose()`, so a function can stop what it is doing. */
  signal: AbortSignal;
}
export type HostAction = (context: HostActionContext) => void | Promise<void>;

/** Gives the choices of a remote source for the answers it depends on. Throw (or reject) when it can't. */
export type ChoiceSource = (params: Record<string, AnswerValue | undefined>) => Choice[] | Promise<Choice[]>;

export interface CompletionResult {
  surveyId: string;
  response: ResponseInput;
  /** Present when a storage adapter saved the response. */
  saved?: SurveyResponse;
}

export interface SurveyState {
  survey: Survey;
  /** Everything the respondent entered, including answers to questions that are now hidden. */
  answers: Answers;
  /**
   * Error messages by key: a question id, a repeating panel id (number of
   * items), or `panelId.index.questionId` for a question inside an item.
   */
  errors: Record<string, string>;
  /** Index into `survey.pages` (hidden pages are skipped by next/prev). */
  pageIndex: number;
  page: Page;
  /** The visible questions of the current page. */
  questions: Question[];
  /** Visible pages, in order. */
  pages: Page[];
  /** Position of the current page among the visible pages (0-based). */
  visiblePageIndex: number;
  /** Which questions and pages are visible or required right now. */
  logic: SurveyLogic;
  isFirstPage: boolean;
  isLastPage: boolean;
  /** Ids of file questions with an upload in progress. */
  uploading: string[];
  /** Ids of questions whose remote choices are being fetched, and of those whose fetch failed. */
  loadingChoices: string[];
  failedChoices: string[];
  /** True while a host action called with `wait` is running: Next and Submit are refused. */
  waiting: boolean;
  /** Goes up every time remote choices arrive, so a renderer knows to build the options again. */
  choicesVersion: number;
  /**
   * The steps of the one-question-at-a-time layout: every visible top-level
   * element (question, panel or block) of every visible page, in order.
   */
  steps: Step[];
  /** Index of the current step in `steps` (the first one on the current page until `nextStep` moves on). */
  stepIndex: number;
  /** The element id `nextStep` / `prevStep` last moved to, or null for the first step of the current page. */
  stepId: string | null;
  /** "closed" when the survey takes no responses (see `closedReason`). */
  status: "running" | "submitting" | "completed" | "closed";
  submitError: string | null;
  /** Why the survey is closed: not open yet, closed, full, already answered, or sign-in needed. */
  closedReason: ClosedReason | null;
  /** The id of the quota that is full, when `closedReason` is "full" because of one (see `quotas` on the survey). */
  closedQuota: string | null;
}

type BaseState = Pick<SurveyState, "answers" | "errors" | "pageIndex" | "status" | "submitError" | "uploading" | "stepId" | "closedReason" | "closedQuota">;

/** One screen of the one-question-at-a-time layout. */
export interface Step {
  pageIndex: number;
  /** The id of the top-level element shown on this step. */
  id: string;
}

export type Listener = (state: SurveyState) => void;

/**
 * A survey runtime with no DOM and no framework dependency.
 *
 * `subscribe` follows the Svelte store contract (the listener runs immediately
 * and on every change), so the model can be used as a store in Svelte and
 * wrapped easily in React, Vue or plain JS.
 */
export class SurveyModel {
  /** The survey with every text in `locale`. */
  readonly survey: Survey;
  /** The locale texts are shown in. */
  readonly locale: string;
  /** The seed of this respondent's random orders and A/B groups; undefined when the survey has none. */
  readonly seed: string | undefined;
  /** The hidden field values this response carries. */
  readonly hidden: Record<string, string>;
  private state: SurveyState;
  private listeners = new Set<Listener>();
  /** The repeating panels outside other repeating panels, by id. */
  private readonly repeats = new Map<string, Panel>();
  /** Every repeating panel, by id, and the repeating panel each is inside (if any). */
  private readonly allRepeats = new Map<string, Panel>();
  private readonly parentRepeat = new Map<string, string>();
  /** The innermost repeating panel each of its questions belongs to. */
  private readonly repeatOf = new Map<string, string>();
  /** Questions outside repeating panels, in survey order. */
  private readonly topQuestions: Question[] = [];
  private readonly logicOptions: LogicOptions;
  private readonly expression: EvaluateOptions;
  /** Questions whose `defaultExpr` has been applied (it runs once, when the question is first shown). */
  private readonly defaulted = new Set<string>();
  /** The last value of each `resetIf`, so an answer is cleared only when the condition becomes true. */
  private readonly resetState = new Map<string, boolean>();
  /** The last value of each trigger's condition, so a trigger runs only when its condition becomes true. */
  private readonly triggerState: boolean[] = [];
  private token: string | undefined;
  /** When the whole survey's time is up (ms since 1970), and the current page's. */
  private surveyDeadline: number | null = null;
  private pageDeadline: { pageIndex: number; at: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Seconds spent on each page (and, shown one question at a time, each question), sent as `meta.timings`. */
  private readonly timings: Record<string, number> = Object.create(null); // keyed by ids, which may be `constructor`
  private timedSince = 0;
  private disposed = false;
  private progressTimer: ReturnType<typeof setTimeout> | undefined;
  /** Remote choices (M45): the questions that have them, what each was last asked with, and what is in flight. */
  private remote: { q: Question; source: string; dependsOn: string[] }[] = [];
  private asked = new Map<string, string>();
  private asking = new Map<string, number>();
  private loadingChoices = new Set<string>();
  private failedChoices = new Set<string>();
  private choicesVersion = 0;
  /** Host actions (M87): how many calls with `wait` are running, and what stops them all on `dispose()`. */
  private waiting = 0;
  private readonly abort = new AbortController();
  private progressSaving: Promise<string | undefined> = Promise.resolve(undefined);

  constructor(private readonly options: CreateSurveyOptions) {
    const source = migrateSurvey(options.survey);
    this.locale = options.locale ?? source.defaultLocale ?? "en";
    // Every display text resolved for the locale once, so everything below sees plain strings.
    const localized = localizeSurvey(source, this.locale);
    // A survey with random orders or A/B groups is shown the way the seed says: a given one, one saved with
    // resumed progress, or a new one. It goes to the server in `meta.seed`.
    const given = options.seed ?? options.resume?.meta?.seed;
    this.seed = hasRandomization(localized) ? (typeof given === "string" && SEED_PATTERN.test(given) ? given : newSeed()) : undefined;
    this.survey = this.seed ? randomizeSurvey(localized, this.seed, this.locale) : localized;
    const typeProblems = checkQuestionTypes(this.survey);
    if (typeProblems.length) throw new Error(typeProblems.join("; "));
    const unknownActions = [...new Set((localized.triggers ?? []).flatMap((t) => (t.action.type === "call" && !Object.hasOwn(options.actions ?? {}, t.action.name) ? [t.action.name] : [])))];
    if (unknownActions.length) {
      throw new Error(`The survey's triggers call unknown actions: ${unknownActions.join(", ")}. Register them with createSurvey({ actions }).`);
    }
    const missing = unknownFunctions(this.survey, options.functions);
    if (missing.length) {
      throw new Error(`The survey's expressions call unknown functions: ${missing.join(", ")}. Register them with createSurvey({ functions }).`);
    }
    walkElements(this.survey, (el, at) => {
      const inner = at.repeats?.at(-1);
      if (el.type === "panel" && el.repeat) {
        this.allRepeats.set(el.id, el);
        if (inner) this.parentRepeat.set(el.id, inner);
        else this.repeats.set(el.id, el);
      } else if (inner) this.repeatOf.set(el.id, inner);
      else if (isQuestion(el)) {
        this.topQuestions.push(el);
        const from = (el as { choicesFrom?: { source?: string; dependsOn?: string[] } }).choicesFrom;
        if (from?.source !== undefined) this.remote.push({ q: el, source: from.source, dependsOn: from.dependsOn ?? [] });
      }
    });
    const variables = surveyVariables(this.survey);
    this.hidden = collectHidden(this.survey, options.hidden, options.hiddenFromUrl);
    const hidden = Object.keys(this.hidden).length ? { hidden: this.hidden } : {};
    this.logicOptions = { functions: options.functions, now: options.now, ...(variables ? { variables } : {}), ...hidden };
    this.expression = { ...this.logicOptions };
    this.token = options.resume?.token;
    const answers: Answers = { ...(options.initialAnswers ?? {}), ...(options.resume?.answers ?? {}) };
    for (const q of this.topQuestions) {
      if (own(answers, q.id) === undefined && q.defaultValue !== undefined) setOwn(answers, q.id, q.defaultValue as AnswerValue);
      // A grid whose respondents add rows starts with its minimum number of them.
      if (own(answers, q.id) === undefined && q.type === "grid" && q.addRows && q.minRows) {
        setOwn(answers, q.id, Object.fromEntries(Array.from({ length: q.minRows }, (_, i) => [`r${i + 1}`, {}])));
      }
    }
    // Repeating panels start with their minimum number of items.
    for (const [id, panel] of this.repeats) {
      const min = panel.repeat?.min ?? 0;
      if (own(answers, id) === undefined && min > 0) setOwn(answers, id, Array.from({ length: min }, () => this.newItem(panel)));
    }
    const answered = options.answered ?? (this.survey.settings?.oneResponsePer === "browser" && answeredInBrowser(this.survey.id));
    const available = surveyAvailability(this.survey, { now: options.now?.(), answered, completeResponses: options.completeResponses });
    this.state = this.compute({
      answers,
      errors: {},
      pageIndex: 0,
      status: available.open ? "running" : "closed",
      submitError: null,
      uploading: [],
      stepId: null,
      closedReason: available.open ? null : available.reason,
      closedQuota: null,
    });
    const resumePage = options.resume?.pageIndex;
    if (resumePage !== undefined && resumePage > 0 && resumePage < this.survey.pages.length) {
      this.state = this.compute({ ...this.state, pageIndex: resumePage, stepId: options.resume?.stepId ?? null });
    }
    // Conditions that already hold at the start don't clear prefilled answers.
    for (const q of this.topQuestions) {
      if (q.resetIf) this.resetState.set(q.id, evaluateCondition(q.resetIf, this.state.logic.answers, undefined, this.logicOptions));
    }
    this.applyRules();
    if (this.syncChoiceSources()) this.state = this.compute(this.state);
    const limit = this.survey.settings?.quiz?.timeLimit;
    if (limit) this.surveyDeadline = this.now() + limit * 1000;
    this.timedSince = this.now();
    this.armTimer();
    // Triggers whose condition already holds at the start (from prefilled answers) don't run.
    (this.survey.triggers ?? []).forEach((t, i) => {
      this.triggerState[i] = evaluateCondition(t.when, this.state.logic.answers, undefined, this.logicOptions);
    });
  }

  /**
   * Run the triggers whose condition has just become true. Actions can change
   * answers, which can make other triggers fire; that is repeated a bounded
   * number of times, so triggers that set each other can't loop forever.
   */
  private runTriggers(): void {
    const triggers = this.survey.triggers ?? [];
    let complete = false;
    const calls: { name: string; wait: boolean }[] = [];
    for (let round = 0; round < 10 && triggers.length; round++) {
      const { logic } = this.state;
      let answers: Answers | null = null;
      let pageIndex: number | undefined;
      triggers.forEach((t, i) => {
        const holds = evaluateCondition(t.when, logic.answers, undefined, this.logicOptions);
        const before = this.triggerState[i] ?? false;
        this.triggerState[i] = holds;
        if (!holds || before) return;
        const a = t.action;
        switch (a.type) {
          case "setValue":
            answers ??= { ...this.state.answers };
            setOwn(answers, a.question, a.value as AnswerValue);
            break;
          case "copyValue": {
            answers ??= { ...this.state.answers };
            const v = own(logic.answers, a.from);
            if (v === undefined) delete answers[a.to];
            else setOwn(answers, a.to, v);
            break;
          }
          case "skipToPage": {
            const index = this.survey.pages.findIndex((p) => p.id === a.page);
            if (index >= 0) pageIndex = index;
            break;
          }
          case "complete":
            complete = true;
            break;
          case "call":
            calls.push({ name: a.name, wait: a.wait === true });
            break;
        }
      });
      if (answers) {
        this.state = this.compute({ ...this.state, answers });
        this.applyRules();
      }
      if (pageIndex !== undefined && this.state.logic.visiblePages.has(this.survey.pages[pageIndex]!.id)) {
        this.state = this.compute({ ...this.state, pageIndex });
      }
      if (!answers) break;
    }
    // After the listeners have seen the change.
    if (complete) queueMicrotask(() => void this.complete());
    for (const call of calls) this.callAction(call.name, call.wait);
  }

  /** Run a host action. It starts after the current change has settled, so it never runs inside the trigger loop. */
  private callAction(name: string, wait: boolean): void {
    const run = own(this.options.actions, name);
    if (!run || this.disposed) return;
    const alive = () => !this.disposed && !this.abort.signal.aborted;
    const context: HostActionContext = {
      answers: { ...this.state.logic.answers },
      variables: { ...this.state.logic.variables },
      locale: this.locale,
      setValue: (question, value) => {
        if (alive() && this.state.status === "running") this.setValue(question, value);
      },
      skipToPage: (page) => {
        const index = this.survey.pages.findIndex((p) => p.id === page);
        if (alive() && this.state.status === "running" && index >= 0 && this.state.logic.visiblePages.has(page)) this.update({ pageIndex: index, stepId: null });
      },
      complete: () => {
        if (alive()) void this.complete();
      },
      signal: this.abort.signal,
    };
    if (wait) {
      this.waiting++;
      this.state = this.compute(this.state);
      for (const l of this.listeners) l(this.state);
    }
    void Promise.resolve()
      .then(() => run(context))
      .catch((e) => {
        if (!alive()) return;
        if (this.options.onActionError) this.options.onActionError(name, e);
        else console.error(`[kvesto] the action "${name}" failed`, e);
      })
      .finally(() => {
        if (!wait) return;
        this.waiting--;
        if (this.disposed) return;
        this.state = this.compute(this.state);
        for (const l of this.listeners) l(this.state);
      });
  }

  /** A new item of a repeating panel, with the `defaultValue` of its questions. */
  private newItem(panel: Panel, choice?: string): RepeatItem {
    const item: RepeatItem = choice === undefined ? {} : { [ITEM_CHOICE]: choice };
    const { questions, repeats } = validationTargets(panel.elements);
    for (const q of questions) if (q.defaultValue !== undefined) setOwn(item, q.id, q.defaultValue as RepeatItem[string]);
    // Panels repeated inside the item start with their minimum number of items.
    for (const inner of repeats) {
      const min = inner.repeat?.min ?? 0;
      if (min > 0) setOwn(item, inner.id, Array.from({ length: min }, () => this.newItem(inner)));
    }
    return item;
  }

  /**
   * The items of a repeating panel that follows a `count`, brought to the counted number, and the same for the
   * panels repeated inside them. Null when nothing changed. `outer` holds the answers of the item around the
   * panel, for `{$item.q}` in a nested panel's count.
   */
  private syncItems(panel: Panel, items: RepeatItem[], logic: SurveyLogic["items"][string] | undefined, answers: Answers, outer: Answers | undefined): RepeatItem[] | null {
    let out = items;
    let changed = false;
    const choices = repeatChoices(panel, answers);
    if (choices) {
      // One item per picked choice, in the order picked: an item (with its answers) stays with its choice.
      const byChoice = new Map(out.flatMap((it) => (typeof it[ITEM_CHOICE] === "string" ? [[it[ITEM_CHOICE] as string, it] as const] : [])));
      const next = choices.map((c) => byChoice.get(c) ?? this.newItem(panel, c));
      if (next.length !== out.length || next.some((it, i) => it !== out[i])) {
        out = next;
        changed = true;
      }
    }
    const target = repeatTarget(panel, answers, { ...this.logicOptions, ...(outer ? { item: outer } : {}) });
    if (target !== null && out.length !== target) {
      out = target > out.length ? [...out, ...Array.from({ length: target - out.length }, () => this.newItem(panel))] : out.slice(0, target);
      changed = true;
    }
    const inner = validationTargets(panel.elements).repeats;
    if (inner.length) {
      out = out.map((item, i) => {
        const il = logic?.[i];
        if (!il) return item;
        let copy: RepeatItem | null = null;
        for (const p of inner) {
          if (!il.visiblePanels.has(p.id)) continue;
          const next = this.syncItems(p, repeatItems(own(item, p.id)), il.items[p.id], answers, il.answers);
          if (next) setOwn((copy ??= { ...item }), p.id, next);
        }
        if (copy) changed = true;
        return copy ?? item;
      });
    }
    return changed ? out : null;
  }

  /**
   * Apply `defaultExpr` (once, when a question is first shown) and `resetIf`
   * (clear the answer when the condition becomes true), until nothing changes.
   */
  private applyRules(): void {
    for (let round = 0; round < 10; round++) {
      const { logic } = this.state;
      let next: Answers | null = null;
      for (const q of this.topQuestions) {
        if (q.resetIf) {
          const holds = evaluateCondition(q.resetIf, logic.answers, undefined, this.logicOptions);
          const before = this.resetState.get(q.id) ?? false;
          this.resetState.set(q.id, holds);
          if (holds && !before && !isEmptyAnswer(own(next ?? this.state.answers, q.id))) {
            next ??= { ...this.state.answers };
            delete next[q.id];
          }
        }
        if (q.defaultExpr && !this.defaulted.has(q.id) && logic.visibleQuestions.has(q.id)) {
          this.defaulted.add(q.id);
          if (isEmptyAnswer(own(next ?? this.state.answers, q.id))) {
            const d = defaultAnswer(q, logic.answers, this.expression);
            if (d !== undefined) {
              next ??= { ...this.state.answers };
              setOwn(next, q.id, d);
            }
          }
        }
      }
      for (const [id, panel] of this.repeats) {
        if (!logic.visiblePanels.has(id)) continue;
        // `defaultExpr` and `resetIf` of the questions inside the items, then a repeating panel with `count` follows
        // the answer it counts by.
        const items = repeatItems(own(this.state.answers, id));
        const ruled = this.ruleItems(panel, items, logic.items[id], [], undefined, logic.answers);
        const synced = this.syncItems(panel, ruled ?? items, logic.items[id], logic.answers, undefined) ?? ruled;
        if (!synced) continue;
        next ??= { ...this.state.answers };
        setOwn(next, id, synced);
      }
      if (!next) return;
      this.state = this.compute({ ...this.state, answers: next });
    }
  }

  /**
   * `defaultExpr` and `resetIf` for the questions of each item of a repeating panel (and of the panels repeated inside
   * it), the way they run for questions outside: an expression sees the item's own answers as `{$item.q}`, a condition
   * with `scope: "item"` compares in the item. The state of each is kept by the item's place, like its errors are. An
   * item seen for the first time (a prefilled or a new one) doesn't have its answers cleared by a `resetIf` that already
   * holds. Returns the changed items, or null when nothing changed.
   */
  private ruleItems(panel: Panel, items: RepeatItem[], logics: SurveyLogic["items"][string] | undefined, path: ItemPath, outer: Answers | undefined, answers: Answers): RepeatItem[] | null {
    if (!logics) return null;
    const { questions, repeats } = validationTargets(panel.elements);
    const options = { ...this.logicOptions, ...(outer ? { parent: outer } : {}) };
    let out: RepeatItem[] | null = null;
    items.forEach((item, i) => {
      const il = logics[i];
      if (!il) return;
      const here: ItemPath = [...path, { panel: panel.id, index: i }];
      let current = item;
      for (const q of questions) {
        const key = itemKeyOf(here, q.id);
        if (q.resetIf) {
          const holds = evaluateCondition(q.resetIf, answers, il.answers, options);
          const before = this.resetState.get(key);
          this.resetState.set(key, holds);
          if (holds && before === false && !isEmptyAnswer(own(current, q.id))) {
            current = { ...current };
            delete current[q.id];
          }
        }
        if (q.defaultExpr && !this.defaulted.has(key) && il.visibleQuestions.has(q.id)) {
          this.defaulted.add(key);
          if (isEmptyAnswer(own(current, q.id))) {
            const d = defaultAnswer(q, answers, { ...this.expression, item: il.answers, ...(outer ? { parent: outer } : {}) });
            if (d !== undefined) current = { ...current, [q.id]: d as RepeatItem[string] };
          }
        }
      }
      for (const inner of repeats) {
        if (!il.visiblePanels.has(inner.id)) continue;
        const innerItems = repeatItems(own(current, inner.id));
        const ruled = this.ruleItems(inner, innerItems, il.items[inner.id], here, il.answers, answers);
        if (ruled) current = { ...current, [inner.id]: ruled };
      }
      if (current !== item) (out ??= [...items])[i] = current;
    });
    // Items that are gone leave no state behind for a later item at the same place.
    const prefix = [...path.map((s) => `${s.panel}.${s.index}`), panel.id].join(".");
    this.forgetItems(prefix, (index) => index >= items.length);
    return out;
  }

  /** Forget the rule state of the items of the panel at `prefix` whose index `drop` says so. */
  private forgetItems(prefix: string, drop: (index: number) => boolean): void {
    const indexOf = (key: string) => (key.startsWith(`${prefix}.`) ? Number.parseInt(key.slice(prefix.length + 1), 10) : Number.NaN);
    for (const key of [...this.resetState.keys(), ...this.defaulted]) {
      if (drop(indexOf(key))) {
        this.resetState.delete(key);
        this.defaulted.delete(key);
      }
    }
  }

  /** An item was removed: the items after it move up one place, and so does what the rules know of them. */
  private shiftItemState(prefix: string, removed: number): void {
    const move = (key: string) => {
      const rest = key.slice(prefix.length + 1);
      const index = Number.parseInt(rest, 10);
      return `${prefix}.${index - 1}${rest.slice(String(index).length)}`;
    };
    const after = (key: string) => key.startsWith(`${prefix}.`) && Number.parseInt(key.slice(prefix.length + 1), 10) > removed;
    this.forgetItems(prefix, (index) => index === removed);
    for (const [key, value] of [...this.resetState]) {
      if (!after(key)) continue;
      this.resetState.delete(key);
      this.resetState.set(move(key), value);
    }
    for (const key of [...this.defaulted]) {
      if (!after(key)) continue;
      this.defaulted.delete(key);
      this.defaulted.add(move(key));
    }
  }

  private now(): number {
    return (this.options.now?.() ?? new Date()).getTime();
  }

  /** When time runs out on this page or the survey (ms since 1970), or null without a time limit. */
  get deadline(): number | null {
    const page = this.pageDeadline?.pageIndex === this.state.pageIndex ? this.pageDeadline.at : null;
    const both = [page, this.surveyDeadline].filter((d): d is number => d !== null);
    return both.length ? Math.min(...both) : null;
  }

  /** Start the current page's clock, and wake up when the next limit runs out. */
  private armTimer(): void {
    clearTimeout(this.timer);
    if (this.disposed || this.state.status !== "running") return;
    // No timer without a DOM: a model made while rendering on the server is never disposed, so it would leak.
    if (typeof document === "undefined") return;
    const page = this.survey.pages[this.state.pageIndex]!;
    if (page.timeLimit && this.pageDeadline?.pageIndex !== this.state.pageIndex) {
      this.pageDeadline = { pageIndex: this.state.pageIndex, at: this.now() + page.timeLimit * 1000 };
    }
    const at = this.deadline;
    if (at === null) return;
    this.timer = setTimeout(() => this.timeUp(), Math.max(0, at - this.now()));
  }

  /** Time is up: the page moves on without checking it, or the survey submits what it has. */
  private timeUp(): void {
    if (this.state.status !== "running") return;
    const surveyOver = this.surveyDeadline !== null && this.now() >= this.surveyDeadline;
    const nextIndex = this.visiblePageIndexes().find((i) => i > this.state.pageIndex);
    if (surveyOver || nextIndex === undefined) {
      void this.complete({ timedOut: true });
      return;
    }
    this.update({ pageIndex: nextIndex, stepId: null });
    this.armTimer();
  }

  /** The quiz score of the current answers (visible questions only). */
  score(): SurveyScore {
    return scoreSurvey(this.survey, this.state.logic.answers, this.state.logic.visibleQuestions);
  }

  /**
   * The end screen for the answers as they stand: the first of the survey's `endScreens` whose condition holds
   * (null when none does, then `completedText` applies), and the address to send the respondent to, if that
   * screen has one and its host is allowed.
   */
  endScreen(): { screen: EndScreen | null; redirect: string | null; delay: number } {
    const { logic } = this.state;
    const screen = pickEndScreen(this.survey.endScreens, (s) => evaluateCondition(s.when!, logic.answers, undefined, this.logicOptions));
    const redirect = screen?.redirect ? redirectUrl(screen.redirect.url, { ...this.hidden, ...logic.variables, ...logic.answers }, this.survey.settings?.redirectHosts) : null;
    return { screen, redirect, delay: screen?.redirect?.delay ?? 0 };
  }

  /** About how long the questions the respondent sees now take, in whole minutes (at least 1). */
  estimateMinutes(): number {
    return estimateMinutes(estimateSeconds(this.survey, this.state.logic));
  }

  /** The token of the saved progress, once progress has been saved (or resumed). */
  get resumeToken(): string | undefined {
    return this.token;
  }

  /**
   * Save the answers so far through `storage.saveProgress`, so the respondent
   * can come back. Returns the resume token, or undefined when the storage
   * can't save progress. Saves run one after another.
   */
  saveProgress(): Promise<string | undefined> {
    const save = this.options.storage?.saveProgress?.bind(this.options.storage);
    if (!save || this.state.status !== "running") return Promise.resolve(this.token);
    this.progressSaving = this.progressSaving
      .catch(() => undefined)
      .then(async () => {
        const browser = this.browserMeta();
        const { token } = await save(this.survey.id, {
          answers: { ...this.state.logic.answers },
          pageIndex: this.state.pageIndex,
          stepId: this.state.stepId,
          ...(this.token ? { token: this.token } : {}),
          ...(browser ? { meta: browser } : {}),
        });
        this.token = token;
        this.options.onProgress?.(token);
        return token;
      });
    return this.progressSaving;
  }

  /** Save progress soon after a page change, once even when several happen together. */
  private queueProgress(): void {
    if (this.options.autoSaveProgress === false || !this.options.storage?.saveProgress) return;
    clearTimeout(this.progressTimer);
    this.progressTimer = setTimeout(() => void this.saveProgress().catch(() => undefined), 0);
  }

  get snapshot(): SurveyState {
    return this.state;
  }

  /**
   * Stop the time limit for good, so a survey nobody shows any more can't submit on its own. Call it when you
   * drop a model you made (a rendered survey that made its own model does this on `destroy()`). A progress save
   * that is already queued still goes out.
   */
  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    this.asking.clear();
    clearTimeout(this.timer);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  /** Every question, including those inside panels and repeating panels. */
  get questions(): Question[] {
    return allQuestions(this.survey);
  }

  getValue(questionId: string): AnswerValue | undefined {
    return own(this.state.answers, questionId);
  }

  isVisible(questionId: string): boolean {
    return this.state.logic.visibleQuestions.has(questionId);
  }

  isRequired(questionId: string): boolean {
    return this.state.logic.requiredQuestions.has(questionId);
  }

  /** False for computed and read-only questions, and while `enableIf` does not hold. */
  isEnabled(questionId: string): boolean {
    return !this.state.logic.disabledQuestions.has(questionId);
  }

  /**
   * Display text with `{questionId}` placeholders filled from the current
   * answers (hidden questions pipe as empty). For custom renderers; the
   * bundled renderer does this itself. `item` is a repeating panel item, for
   * `{$item.q}`: `{ panel: "children", index: 0 }`.
   */
  text(raw: string, item?: { panel: string; index: number }): string {
    const { logic } = this.state;
    const itemAnswers = item ? logic.items[item.panel]?.[item.index]?.answers : undefined;
    return pipeText(raw, this.survey, logic.answers, { values: { ...this.hidden, ...logic.variables }, ...(itemAnswers ? { item: itemAnswers } : {}) });
  }

  private question(questionId: string): Question {
    const q = this.questions.find((x) => x.id === questionId);
    if (!q) throw new Error(`Unknown question "${questionId}"`);
    return q;
  }

  private repeat(panelId: string): Panel {
    const panel = this.allRepeats.get(panelId);
    if (!panel) throw new Error(`"${panelId}" is not a repeating panel`);
    return panel;
  }

  /** The answers, with `change` applied to the items of `panelId` inside the item at `parent`. */
  private editItems(answers: Answers, panelId: string, parent: ItemPath, change: (items: RepeatItem[]) => RepeatItem[] | undefined): Answers {
    const go = (holder: Answers | RepeatItem, depth: number): Answers => {
      const copy = { ...holder } as Answers;
      if (depth === parent.length) {
        const next = change(repeatItems(own(holder, panelId)));
        if (next === undefined) delete copy[panelId];
        else setOwn(copy, panelId, next);
        return copy;
      }
      const seg = parent[depth]!;
      const items = repeatItems(own(holder, seg.panel));
      if (!items[seg.index]) throw new Error(`"${seg.panel}" has no item ${seg.index}`);
      setOwn(copy, seg.panel, items.map((it, i) => (i === seg.index ? (go(it, depth + 1) as RepeatItem) : it)));
      return copy;
    };
    return go(answers, 0);
  }

  /** Check that `parent` leads, through the panels around `panelId`, to where `panelId` is. */
  private checkPath(panelId: string, parent: ItemPath): void {
    let expected = this.parentRepeat.get(panelId);
    for (let i = parent.length - 1; i >= 0; i--, expected = expected ? this.parentRepeat.get(expected) : undefined) {
      if (parent[i]!.panel !== expected) throw new Error(`"${panelId}" is not inside item ${parent[i]!.index} of "${parent[i]!.panel}"`);
    }
    if (expected) throw new Error(`"${panelId}" is inside "${expected}": pass the item it is in`);
  }

  /**
   * Set an answer. Pass `undefined` to clear it. Also takes a repeating
   * panel id with its whole list of items.
   */
  setValue(questionId: string, value: AnswerValue | undefined): void {
    if (this.repeats.has(questionId)) return this.setItems(questionId, [], () => (value === undefined ? undefined : repeatItems(value)));
    const [id, isOther] = this.splitOther(questionId);
    const q = this.question(id);
    const inside = this.repeatOf.get(id);
    if (inside) throw new Error(`"${questionId}" is inside repeating panel "${inside}": use setItemValue`);
    if (q.type === "computed") throw new Error(`"${questionId}" is computed from other answers`);
    if (q.readOnly) throw new Error(`"${questionId}" is read-only`);
    if (!isOther) value = this.applyExclusive(q, own(this.state.answers, id), value);
    const answers = { ...this.state.answers };
    if (value === undefined) delete answers[questionId];
    else setOwn(answers, questionId, value);
    const errors = { ...this.state.errors };
    delete errors[id];
    this.update({ answers, errors });
    this.options.onChange?.(this.state.answers, questionId);
  }

  /**
   * `"q1.other"` is the text typed into the "Other" choice of question `q1`: returns `["q1", true]`. Any other id
   * comes back as it is. Throws when the question has no "Other".
   */
  private splitOther(id: string): [string, boolean] {
    if (!id.endsWith(OTHER_SUFFIX)) return [id, false];
    const base = id.slice(0, -OTHER_SUFFIX.length);
    const q = this.question(base);
    if (!("other" in q) || !q.other) throw new Error(`"${base}" has no "Other" choice`);
    return [base, true];
  }

  /** An exclusive choice ("None of the above") clears the other picks, and picking another one clears it. */
  private applyExclusive(q: Question, before: AnswerValue | undefined, value: AnswerValue | undefined): AnswerValue | undefined {
    if (q.type !== "multiple-choice" || !Array.isArray(value) || !q.choices.some((c) => c.exclusive)) return value;
    const exclusive = new Set(q.choices.filter((c) => c.exclusive).map((c) => c.value));
    const was = new Set(Array.isArray(before) ? (before as string[]) : []);
    const picked = value as string[];
    const added = picked.filter((v) => !was.has(v));
    const newExclusive = added.find((v) => exclusive.has(v));
    if (newExclusive !== undefined) return [newExclusive];
    return added.length ? picked.filter((v) => !exclusive.has(v)) : value;
  }

  /**
   * The items of a repeating panel. For a panel inside another repeating panel, `parent` names the items
   * around it, outermost first: `[{ panel: "kids", index: 0 }]`.
   */
  getItems(panelId: string, parent: ItemPath = []): RepeatItem[] {
    this.repeat(panelId);
    this.checkPath(panelId, parent);
    let holder: Answers | RepeatItem = this.state.answers;
    for (const seg of parent) holder = repeatItems(own(holder, seg.panel))[seg.index] ?? {};
    return repeatItems(own(holder, panelId));
  }

  /** Add an empty item to a repeating panel. Returns false when it already has `max` items. */
  addItem(panelId: string, parent: ItemPath = []): boolean {
    const panel = this.repeat(panelId);
    const items = this.getItems(panelId, parent);
    if (panel.repeat?.count || panel.repeat?.from || (panel.repeat?.max !== undefined && items.length >= panel.repeat.max)) return false;
    this.setItems(panelId, parent, (list) => [...list, this.newItem(panel)]);
    return true;
  }

  /** Remove an item from a repeating panel. Returns false when it has only `min` items. */
  removeItem(panelId: string, index: number, parent: ItemPath = []): boolean {
    const { repeat } = this.repeat(panelId);
    const items = this.getItems(panelId, parent);
    if (repeat?.count || repeat?.from || index < 0 || index >= items.length || items.length <= (repeat?.min ?? 0)) return false;
    // What the rules know of the items after this one moves up with them.
    this.shiftItemState([...parent.map((s) => `${s.panel}.${s.index}`), panelId].join("."), index);
    this.setItems(panelId, parent, (list) => list.filter((_, i) => i !== index));
    return true;
  }

  /** Set an answer to a question inside one item of a repeating panel. Pass `undefined` to clear it. */
  setItemValue(panelId: string, index: number, questionId: string, value: AnswerValue | undefined, parent: ItemPath = []): void {
    this.repeat(panelId);
    const [id, isOther] = this.splitOther(questionId);
    if (this.repeatOf.get(id) !== panelId) throw new Error(`"${questionId}" is not a question of "${panelId}"`);
    const items = this.getItems(panelId, parent);
    if (index < 0 || index >= items.length) throw new Error(`"${panelId}" has no item ${index}`);
    const q = this.question(id);
    if (q.type === "computed") throw new Error(`"${questionId}" is computed from other answers`);
    if (q.readOnly) throw new Error(`"${questionId}" is read-only`);
    // enableIf is the item's own: a question that is disabled right now takes no answer (the model's own clearing doesn't come through here).
    let holder: SurveyLogic["items"] | undefined = this.state.logic.items;
    for (const seg of parent) holder = holder?.[seg.panel]?.[seg.index]?.items;
    if (holder?.[panelId]?.[index]?.disabledQuestions.has(id)) throw new Error(`"${questionId}" is disabled`);
    if (!isOther) value = this.applyExclusive(this.question(id), own(items[index], id) as AnswerValue | undefined, value);
    const answers = this.editItems(this.state.answers, panelId, parent, (list) =>
      list.map((it, i) => {
        if (i !== index) return it;
        const item: RepeatItem = { ...it };
        if (value === undefined) delete item[questionId];
        else setOwn(item, questionId, value as RepeatItem[string]);
        return item;
      }),
    );
    const errors = { ...this.state.errors };
    delete errors[itemKeyOf([...parent, { panel: panelId, index }], id)];
    this.update({ answers, errors });
    this.options.onChange?.(this.state.answers, (parent[0] ?? { panel: panelId }).panel);
  }

  /** Replace a repeating panel's items. Errors of its items are cleared, since indexes may have moved. */
  private setItems(panelId: string, parent: ItemPath, change: (items: RepeatItem[]) => RepeatItem[] | undefined): void {
    const answers = this.editItems(this.state.answers, panelId, parent, change);
    const prefix = [...parent.map((s) => `${s.panel}.${s.index}`), panelId].join(".");
    const errors = Object.fromEntries(Object.entries(this.state.errors).filter(([k]) => k !== prefix && !k.startsWith(`${prefix}.`)));
    this.update({ answers, errors });
    this.options.onChange?.(this.state.answers, (parent[0] ?? { panel: panelId }).panel);
  }

  /**
   * Attach files to a file question. Each file is checked against the
   * question's `accept`, `maxSize` and `maxFiles`, then stored with the storage
   * adapter's `uploadFile`, or embedded as a data URL when there is none.
   * Returns false (and sets an error) if any file was rejected or failed.
   */
  async addFiles(questionId: string, files: Iterable<File>, item?: ItemPath): Promise<boolean> {
    const question = this.question(questionId);
    if (!isFileLike(question)) throw new Error(`"${questionId}" is not a file question`);
    const q = fileRules(question);
    const list = [...files];
    // Inside a repeating panel the answer, its error and its upload are those of one item.
    const key = item ? itemKeyOf(item, questionId) : questionId;
    // A new signature or recording replaces the old one.
    const current = () => {
      const v = this.valueAt(questionId, item);
      return Array.isArray(v) && question.type === "file" ? (v as FileAnswer[]) : [];
    };
    const fail = (message: string) => {
      this.update({ errors: { ...this.state.errors, [key]: message } });
      return false;
    };
    if (current().length + list.length > q.maxFiles) {
      return fail(q.maxFiles === 1 ? message(this.locale, "fileOne") : message(this.locale, "fileMax", { max: q.maxFiles }));
    }
    for (const f of list) {
      const err = validateFile(q, f, this.locale);
      if (err) return fail(err);
    }
    this.update({ uploading: [...this.state.uploading, key] });
    try {
      const upload = this.options.storage?.uploadFile?.bind(this.options.storage);
      const uploaded = await Promise.all(
        list.map((f) => (upload ? upload(this.survey.id, questionId, f) : fileToDataUrl(f))),
      );
      this.setAt(questionId, [...current(), ...uploaded], item);
      return true;
    } catch (err) {
      return fail(message(this.locale, "uploadFailed", { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      const rest = [...this.state.uploading];
      rest.splice(rest.indexOf(key), 1);
      this.update({ uploading: rest });
    }
  }

  /** The answer to a question, at the top level or inside the item at the end of `item`. */
  private valueAt(questionId: string, item: ItemPath | undefined): AnswerValue | undefined {
    if (!item?.length) return own(this.state.answers, questionId);
    const last = item.at(-1)!;
    return own(this.getItems(last.panel, item.slice(0, -1))[last.index], questionId) as AnswerValue | undefined;
  }

  private setAt(questionId: string, value: AnswerValue | undefined, item: ItemPath | undefined): void {
    if (!item?.length) return this.setValue(questionId, value);
    const last = item.at(-1)!;
    this.setItemValue(last.panel, last.index, questionId, value, item.slice(0, -1));
  }

  /** Remove one attached file from a file question's answer. `item` is the item it is in, for a question in a repeating panel. */
  removeFile(questionId: string, index: number, item?: ItemPath): void {
    const v = this.valueAt(questionId, item);
    if (!Array.isArray(v)) return;
    const next = (v as FileAnswer[]).filter((_, i) => i !== index);
    this.setAt(questionId, next.length ? next : undefined, item);
  }

  /** Validates the given page (default: current). Hidden questions are skipped. Returns true when it has no errors. */
  validatePage(pageIndex = this.state.pageIndex): boolean {
    const page = this.survey.pages[pageIndex];
    if (!page) return true;
    const { logic } = this.state;
    const errors = { ...this.state.errors };
    const { questions, repeats } = validationTargets(page.elements);
    let ok = true;
    for (const q of questions) {
      const err = logic.visibleQuestions.has(q.id)
        ? validateAnswer(q, own(logic.answers, q.id), {
            required: logic.requiredQuestions.has(q.id),
            validators: this.options.validators,
            answers: logic.answers,
            expression: this.expression,
            locale: this.locale,
          })
        : null;
      if (err) {
        setOwn(errors, q.id, err);
        ok = false;
      } else delete errors[q.id];
    }
    for (const panel of repeats) {
      for (const k of Object.keys(errors)) if (k === panel.id || k.startsWith(`${panel.id}.`)) delete errors[k];
      if (!logic.visiblePanels.has(panel.id)) continue;
      for (const issue of validateRepeat(panel, own(this.state.answers, panel.id), logic, { validators: this.options.validators, expression: this.expression, locale: this.locale })) {
        setOwn(errors, issue.questionId, issue.message);
        ok = false;
      }
    }
    this.update({ errors });
    return ok;
  }

  /** Every visible top-level element of every visible page, in order. */
  private stepsOf(logic: SurveyLogic, visiblePages: number[]): Step[] {
    const out: Step[] = [];
    for (const pi of visiblePages) {
      for (const el of this.survey.pages[pi]!.elements) {
        const shown =
          el.type === "panel"
            ? logic.visiblePanels.has(el.id)
            : el.type === "content" || el.type === "image"
              ? logic.visibleBlocks.has(el.id)
              : logic.visibleQuestions.has(el.id);
        if (shown) out.push({ pageIndex: pi, id: el.id });
      }
    }
    return out;
  }

  private order?: Map<string, number>;
  /** The position of every top-level element in the survey, to find where a hidden step was. */
  private stepOrder(): Map<string, number> {
    if (!this.order) {
      this.order = new Map();
      let n = 0;
      for (const page of this.survey.pages) for (const el of page.elements) this.order.set(el.id, n++);
    }
    return this.order;
  }

  private visiblePageIndexes(logic = this.state.logic): number[] {
    return this.survey.pages.flatMap((p, i) => (logic.visiblePages.has(p.id) ? [i] : []));
  }

  /** Validates one top-level element (a question, or every question in a panel). */
  private validateElement(element: Element): boolean {
    const { logic } = this.state;
    const errors = { ...this.state.errors };
    const { questions, repeats } = validationTargets([element]);
    let ok = true;
    for (const q of questions) {
      const err = logic.visibleQuestions.has(q.id)
        ? validateAnswer(q, own(logic.answers, q.id), {
            required: logic.requiredQuestions.has(q.id),
            validators: this.options.validators,
            answers: logic.answers,
            expression: this.expression,
            locale: this.locale,
          })
        : null;
      if (err) {
        setOwn(errors, q.id, err);
        ok = false;
      } else delete errors[q.id];
    }
    for (const panel of repeats) {
      for (const k of Object.keys(errors)) if (k === panel.id || k.startsWith(`${panel.id}.`)) delete errors[k];
      if (!logic.visiblePanels.has(panel.id)) continue;
      for (const issue of validateRepeat(panel, own(this.state.answers, panel.id), logic, { validators: this.options.validators, expression: this.expression, locale: this.locale })) {
        setOwn(errors, issue.questionId, issue.message);
        ok = false;
      }
    }
    this.update({ errors });
    return ok;
  }

  /**
   * One-question-at-a-time layout: validate the current step and go to the
   * next visible one, crossing pages as needed. Returns false when the step
   * has errors or it is the last step (then call `complete`).
   */
  nextStep(): boolean {
    const { steps, stepIndex, uploading } = this.state;
    const step = steps[stepIndex];
    if (!step || uploading.length) return false;
    const element = this.survey.pages[step.pageIndex]!.elements.find((e) => e.id === step.id);
    if (element && !this.validateElement(element)) return false;
    const next = this.state.steps[this.state.stepIndex + 1];
    if (!next) return false;
    this.update({ pageIndex: next.pageIndex, stepId: next.id });
    this.queueProgress();
    if (next.pageIndex !== step.pageIndex) this.checkQuotas();
    return true;
  }

  /** One-question-at-a-time layout: go back one visible step. */
  prevStep(): boolean {
    const prev = this.state.steps[this.state.stepIndex - 1];
    if (!prev) return false;
    this.update({ pageIndex: prev.pageIndex, stepId: prev.id });
    this.queueProgress();
    return true;
  }

  next(): boolean {
    if (this.state.isLastPage || this.state.uploading.length || this.waiting || !this.validatePage()) return false;
    const nextIndex = this.visiblePageIndexes().find((i) => i > this.state.pageIndex);
    if (nextIndex === undefined) return false;
    this.update({ pageIndex: nextIndex, stepId: null });
    this.queueProgress();
    this.checkQuotas();
    return true;
  }

  /**
   * Ask the storage which quotas are full for the answers so far. A respondent who is in a full quota is ended, or
   * sent on to the page the quota names. The check runs in the background, and Submit waits for it.
   */
  private checkQuotas(): void {
    const storage = this.options.storage;
    if (!storage?.checkQuotas || !this.survey.quotas?.length || !matchingQuotas(this.survey, this.state.logic.answers, this.logicOptions).length) return;
    this.waiting++;
    this.state = this.compute(this.state);
    for (const l of this.listeners) l(this.state);
    void Promise.resolve()
      .then(() => storage.checkQuotas!(this.survey.id, { ...this.state.logic.answers }, { ...this.hidden }))
      .then((full) => {
        if (this.disposed || this.state.status !== "running") return;
        const hit = full[0];
        if (!hit) return;
        if (hit.action === "end") {
          this.update({ status: "closed", closedReason: "full", closedQuota: hit.id, submitError: null });
          return;
        }
        const index = this.survey.pages.findIndex((p) => p.id === hit.page);
        if (index >= 0 && this.state.logic.visiblePages.has(hit.page!)) this.update({ pageIndex: index, stepId: null });
      })
      .catch(() => undefined)
      .finally(() => {
        this.waiting--;
        if (this.disposed) return;
        this.state = this.compute(this.state);
        for (const l of this.listeners) l(this.state);
      });
  }

  /**
   * Check every visible page without submitting (for a review page). The first page with a problem is shown and
   * false returned; true means the answers can be submitted.
   */
  review(): boolean {
    if (this.state.status !== "running" || this.state.uploading.length) return false;
    for (const i of this.visiblePageIndexes()) {
      if (!this.validatePage(i)) {
        this.update({ pageIndex: i, stepId: null });
        return false;
      }
    }
    return true;
  }

  /** Go to a visible page (for the "change" links of a review page). */
  goToPage(pageIndex: number): boolean {
    if (this.state.status !== "running" || !this.visiblePageIndexes().includes(pageIndex)) return false;
    this.update({ pageIndex, stepId: null });
    return true;
  }

  prev(): boolean {
    const prevIndex = this.visiblePageIndexes().filter((i) => i < this.state.pageIndex).at(-1);
    if (prevIndex === undefined) return false;
    this.update({ pageIndex: prevIndex, stepId: null });
    this.queueProgress();
    return true;
  }

  /**
   * Validates every visible page, saves through the storage adapter if any,
   * then calls onComplete. When a time limit ran out (`timedOut`), what was
   * answered is submitted without checking.
   */
  async complete({ timedOut = false }: { timedOut?: boolean } = {}): Promise<CompletionResult | null> {
    if (this.state.status !== "running" || ((this.state.uploading.length || this.waiting) && !timedOut)) return null;
    if (!timedOut) {
      for (const i of this.visiblePageIndexes()) {
        if (!this.validatePage(i)) {
          this.update({ pageIndex: i });
          return null;
        }
      }
    }
    clearTimeout(this.timer);
    clearTimeout(this.progressTimer);
    // From here on a second click (or the time running out) doesn't submit again.
    this.update({ status: "submitting", submitError: null });
    const quiz = this.survey.settings?.quiz;
    const scored = quiz ? this.score() : null;
    const antiSpam = this.survey.settings?.antiSpam;
    let challenge: string | undefined;
    if (antiSpam?.challenge && this.options.challenge) {
      try {
        challenge = await this.options.challenge();
      } catch (err) {
        this.update({ status: "running", submitError: err instanceof Error ? err.message : String(err) });
        // The time limit goes on; once it has run out, the respondent submits by hand (no retry loop).
        if (!timedOut) this.armTimer();
        return null;
      }
    }
    const meta: Record<string, unknown> = {
      ...this.options.meta,
      ...this.browserMeta(),
      ...this.timingsMeta(),
      ...(antiSpam?.honeypot ? { honeypot: this.honeypot } : {}),
      ...(challenge ? { challenge } : {}),
      ...(Object.keys(this.hidden).length ? { hidden: { ...this.hidden } } : {}),
      // The server recalculates this; it is here for storage that has no server.
      ...(scored ? { quiz: { score: scored.score, max: scored.max, ...(scored.passed !== undefined ? { passed: scored.passed } : {}), ...(timedOut ? { timedOut: true } : {}) } } : {}),
      ...(timedOut && !scored ? { timedOut: true } : {}),
    };
    const response: ResponseInput = {
      // Only visible questions: answers to questions hidden by logic are dropped.
      answers: { ...this.state.logic.answers },
      ...(Object.keys(meta).length ? { meta } : {}),
    };
    try {
      // Let a progress save that is under way finish first, so it can't land after the submission.
      await this.progressSaving.catch(() => undefined);
      const saved = await this.options.storage?.saveResponse(
        this.survey.id,
        response,
        ...(this.token ? [{ resumeToken: this.token }] : []),
      );
      const result: CompletionResult = { surveyId: this.survey.id, response, ...(saved ? { saved } : {}) };
      if (this.survey.settings?.oneResponsePer) rememberAnswered(this.survey.id);
      this.update({ status: "completed" });
      try {
        await this.options.onComplete?.(result);
      } catch (err) {
        // With no storage, onComplete is where the answers go: the respondent can try again.
        if (!this.options.storage) throw err;
        // The response is saved, so a second submit would store a second one: report the error and stay completed.
        console.error("[kvesto] onComplete failed after the response was saved", err);
      }
      return result;
    } catch (err) {
      // The server refused because the survey closed, filled up or was answered already: show that, not an error.
      const closed = closedReasonOf(err);
      if (closed) this.update({ status: "closed", closedReason: closed, closedQuota: quotaRefusalOf(err)?.id ?? null, submitError: null });
      else this.update({ status: "running", submitError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  private honeypot = "";
  /** What a bot typed into the hidden honeypot field (the renderer calls this). */
  setHoneypot(value: string): void {
    this.honeypot = value;
  }

  /** `{ browserId }` for a survey limited to one response per browser, so the server can enforce it. */
  /** What the server needs to know about this browser: its id (one response per browser) and the seed. */
  private browserMeta(): { browserId?: string; seed?: string } | undefined {
    const id = this.survey.settings?.oneResponsePer === "browser" ? browserId() : undefined;
    if (!id && !this.seed) return undefined;
    return { ...(id ? { browserId: id } : {}), ...(this.seed ? { seed: this.seed } : {}) };
  }

  /**
   * Ask the sources of remote choices again for the questions whose parameters changed. A parent that changed clears
   * the picks below it at once, and the fetch that comes back for an older set of answers is ignored.
   */
  private syncChoiceSources(): boolean {
    let changed = false;
    for (const { q, source, dependsOn } of this.remote) {
      const answers = this.state.answers;
      const params = Object.fromEntries(dependsOn.map((id) => [id, own(answers, id)]));
      const key = JSON.stringify(params);
      const before = this.asked.get(q.id);
      if (before === key) continue;
      this.asked.set(q.id, key);
      changed = true;
      const ticket = (this.asking.get(q.id) ?? 0) + 1;
      this.asking.set(q.id, ticket);
      this.failedChoices.delete(q.id);
      const filled = dependsOn.every((id) => {
        const v = own(answers, id);
        return v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);
      });
      const run = own(this.options.choiceSources, source);
      if (!filled || !run) {
        if (filled && !run) this.failedChoices.add(q.id);
        this.loadingChoices.delete(q.id);
        this.setRemoteChoices(q, [], before !== undefined);
        continue;
      }
      this.loadingChoices.add(q.id);
      // A changed parent clears the old picks now; the new choices may keep none of them anyway.
      if (before !== undefined) this.setRemoteChoices(q, [], true);
      Promise.resolve()
        .then(() => run(params as Record<string, AnswerValue | undefined>))
        .then((list) => {
          if (this.disposed || this.asking.get(q.id) !== ticket) return;
          const checked = ChoiceSchema.array().max(5000).safeParse(list);
          if (!checked.success) throw new Error("The choice source returned something that isn't a list of choices");
          this.loadingChoices.delete(q.id);
          this.setRemoteChoices(q, checked.data, true, true);
        })
        .catch((e) => {
          if (this.disposed || this.asking.get(q.id) !== ticket) return;
          console.error(`[kvesto] the choice source "${source}" failed`, e);
          this.loadingChoices.delete(q.id);
          this.failedChoices.add(q.id);
          this.setRemoteChoices(q, [], true, true);
        });
    }
    return changed;
  }

  /**
   * Put new remote choices on a question and drop the picks that are not among them. `keepKnown` keeps the picks
   * the new choices still have (a list that arrived for a question the respondent had answered, e.g. a resumed one).
   */
  private setRemoteChoices(q: Question, choices: Choice[], notify: boolean, keepKnown = false) {
    (q as { choices: Choice[] }).choices = choices;
    this.choicesVersion++;
    const values = new Set(choices.map((c) => c.value));
    const answers = { ...this.state.answers };
    const keep = (v: unknown) => keepKnown && typeof v === "string" && (values.has(v) || v === OTHER_CHOICE);
    const was = own(answers, q.id);
    if (Array.isArray(was)) {
      const next = was.filter(keep);
      if (next.length !== was.length) {
        if (next.length) setOwn(answers, q.id, next as AnswerValue);
        else delete answers[q.id];
      }
    } else if (was !== undefined && !keep(was)) delete answers[q.id];
    if (own(answers, q.id) === undefined) delete answers[otherKey(q.id)];
    const changed = Object.keys(answers).length !== Object.keys(this.state.answers).length || own(answers, q.id) !== own(this.state.answers, q.id);
    if (changed) this.update({ answers });
    else if (notify) this.update({});
  }

  /** Adds the time since the last change to the page (and question) the respondent was on. */
  private tick() {
    const now = this.now();
    if (this.state.status === "running" && now > this.timedSince) {
      const seconds = (now - this.timedSince) / 1000;
      const page = this.survey.pages[this.state.pageIndex];
      if (page) this.timings[page.id] = (this.timings[page.id] ?? 0) + seconds;
      if (this.state.stepId) this.timings[this.state.stepId] = (this.timings[this.state.stepId] ?? 0) + seconds;
    }
    this.timedSince = now;
  }

  private timingsMeta(): { timings?: Record<string, number> } {
    this.tick();
    // To a tenth of a second; what rounds to nothing (an instant skip) is left out.
    const entries = Object.entries(this.timings).map(([id, s]) => [id, Math.round(s * 10) / 10] as const).filter(([, s]) => s > 0);
    return entries.length ? { timings: Object.fromEntries(entries) } : {};
  }

  private update(patch: Partial<BaseState>) {
    this.tick();
    this.state = this.compute({ ...this.state, ...patch });
    if (patch.answers) {
      this.applyRules();
      this.runTriggers();
      if (this.syncChoiceSources()) this.state = this.compute(this.state);
    }
    if (patch.pageIndex !== undefined || patch.status !== undefined) this.armTimer();
    for (const l of this.listeners) l(this.state);
  }

  private compute(s: BaseState): SurveyState {
    const logic =
      this.state && s.answers === this.state.answers ? this.state.logic : resolveLogic(this.survey, s.answers, this.logicOptions);
    const visible = this.visiblePageIndexes(logic);
    const page = this.survey.pages[s.pageIndex]!;
    const steps = this.stepsOf(logic, visible);
    // The current step: the remembered element if it is still shown, otherwise the next shown one on or after it.
    let stepIndex = s.stepId === null ? -1 : steps.findIndex((st) => st.id === s.stepId);
    if (stepIndex < 0) {
      const order = this.stepOrder();
      const at = s.stepId === null ? -1 : (order.get(s.stepId) ?? -1);
      stepIndex = steps.findIndex((st) => (at >= 0 ? (order.get(st.id) ?? 0) >= at : st.pageIndex >= s.pageIndex));
      if (stepIndex < 0) stepIndex = Math.max(0, steps.length - 1);
    }
    return {
      steps,
      stepIndex,
      stepId: s.stepId,
      answers: s.answers,
      errors: s.errors,
      pageIndex: s.pageIndex,
      status: s.status,
      submitError: s.submitError,
      closedReason: s.closedReason,
      closedQuota: s.closedQuota,
      uploading: s.uploading,
      loadingChoices: [...this.loadingChoices],
      failedChoices: [...this.failedChoices],
      choicesVersion: this.choicesVersion,
      waiting: this.waiting > 0,
      survey: this.survey,
      page,
      questions: visibleElements(page, logic),
      pages: visible.map((i) => this.survey.pages[i]!),
      visiblePageIndex: Math.max(0, visible.indexOf(s.pageIndex)),
      logic,
      isFirstPage: !visible.some((i) => i < s.pageIndex),
      isLastPage: !visible.some((i) => i > s.pageIndex),
    };
  }
}

/** Longest hidden field value kept. */
const MAX_HIDDEN_LENGTH = 500;

/** The declared hidden fields' values, from the URL (when allowed) and then the `hidden` option. */
export function collectHidden(
  survey: { hiddenFields?: string[] },
  given: Record<string, string> = {},
  url?: string | URL,
): Record<string, string> {
  const out: Record<string, string> = {};
  const params = url === undefined ? undefined : new URL(String(url), "http://x").searchParams;
  for (const name of survey.hiddenFields ?? []) {
    const value = Object.hasOwn(given, name) ? given[name] : (params?.get(name) ?? undefined);
    if (typeof value === "string" && value !== "") setOwn(out, name, value.slice(0, MAX_HIDDEN_LENGTH));
  }
  return out;
}

/** Create a survey runtime from survey JSON. */
export function createSurvey(options: CreateSurveyOptions): SurveyModel {
  return new SurveyModel(options);
}

/** Load survey JSON by id from a storage adapter, then create the runtime. */
export async function loadSurvey(
  id: string,
  options: Omit<CreateSurveyOptions, "survey"> & { storage: SurveyStorage },
): Promise<SurveyModel> {
  const survey = await options.storage.loadSurvey(id);
  if (!survey) throw new Error(`Survey "${id}" not found`);
  return createSurvey({ ...options, survey });
}

