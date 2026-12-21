import {
  type RepeatItem,
  panelQuestions,
  OTHER_CHOICE,
  otherKey,
  own,
  setOwn,
  textOf,
  type LocalizedText,
  type DisplayElement,
  type Answers,
  type AnswerValue,
  type Element,
  type Panel,
  type FileAnswer,
  type FileQuestion,
  type GridAnswer,
  type GridQuestion,
  type MatrixAnswer,
  type MatrixQuestion,
  type Question,
  type RankingQuestion,
  COUNTRY_DIAL,
  normalizePhone,
} from "@kvesto/schema";
import { createSurvey, type CreateSurveyOptions, type SurveyModel, type SurveyState } from "./model.js";
import { repeatItems, type ChoiceState, type ItemLogic, type QuestionChoiceStates } from "./logic.js";
import { reviewPages, type ReviewEntry } from "./review.js";
import { applyPattern, currencySymbol, formatNumber, maskPattern, typedNumber } from "./mask.js";
import { formatBytes, itemKey, type ItemPath } from "./validate.js";
import { formatAnswer, formatComputed, pipeText } from "./piping.js";
import { isRtlLocale, labelsFor, type Labels } from "./i18n.js";
import { applyTheme, type Theme } from "./theme.js";
import { applyClassMap, type ClassMap } from "./classes.js";
import { renderBarcode, renderLocation } from "./render-location.js";
import { renderRecording, type RecorderHooks } from "./render-recording.js";
import { renderCardSort, renderConstantSum, renderHotspot, renderMaxDiff, type ResearchContext } from "./render-research.js";
import type { MapAdapter, ScanResult } from "./location.js";
import { downsizeImage } from "./files.js";
import { questionType } from "./question-types.js";
import { parseMarkdown, type MarkdownInline } from "./markdown.js";

export interface RenderOptions {
  /** The level of the survey's title: 2 (default), so a host page keeps its own h1, or 1 when the survey is the whole page. Page titles follow it. */
  headingLevel?: 1 | 2;
  /** Text overrides for the built-in buttons and messages. */
  labels?: Partial<Labels>;
  /**
   * `"display"` shows the answers as read-only text (for a stored response in a back office, or to print), with no
   * buttons. Pass them as `initialAnswers`. Default `"fill"`.
   */
  mode?: "fill" | "display" | "kiosk";
  /** The map for location questions. Kvesto bundles none: a point can still be taken from the device's position. */
  mapAdapter?: MapAdapter;
  /** Scans a barcode for barcode questions (a native app's scanner, say). Without it the browser's BarcodeDetector is used, then typing. */
  scanBarcode?: () => Promise<ScanResult>;
  /** The Geolocation API to use for a location question. Default `navigator.geolocation`. */
  geolocation?: Pick<Geolocation, "getCurrentPosition">;
  /** The microphone and camera for a recording question. Default `navigator.mediaDevices` and the global `MediaRecorder`. */
  recorder?: RecorderHooks;
  /**
   * Kiosk mode, for a shared device: a finished survey starts over after `restartSeconds`, and one nobody uses
   * is cleared after `idleSeconds`, with a warning `warningSeconds` before. It never resumes saved progress.
   */
  kiosk?: { idleSeconds?: number; warningSeconds?: number; restartSeconds?: number };
  /**
   * Called when an end screen sends the respondent on (only to a host in `settings.redirectHosts`). Without it the
   * page navigates to the address itself.
   */
  onRedirect?: (url: string) => void;
  /**
   * Turns a content block's raw `html` into safe HTML (use a sanitizer such as
   * DOMPurify). Without it `html` is never shown: only the block's Markdown is.
   */
  sanitizeHtml?: (html: string) => string;
  /**
   * `"page"` (default) shows a page at a time; `"question"` one question,
   * panel or block at a time, with Enter to go on and number keys for choices.
   * Default: the survey's `settings.layout`.
   */
  layout?: "page" | "question";
  /** Show a progress bar. Default: the survey's `settings.progressBar`, else on in the question layout only. */
  progressBar?: boolean;
  /** In the question layout, go on by itself after a single-choice, yes/no or rating answer. Default: `settings.autoAdvance`, else true. */
  autoAdvance?: boolean;
  /** A preset ("dark", "auto", …) or theme variables. Default: the survey's `settings.theme`, else the light look. */
  theme?: Theme;
  /**
   * Extra classes by `kv-` class name, to style the form with a UI kit (see `@kvesto/ui-kits`) instead of, or on top of,
   * `@kvesto/core/styles.css`: `{ "kv-title": "text-2xl font-semibold" }`. They follow the markup as it changes.
   */
  classes?: ClassMap;
}

/** Question types answered with one click, which auto-advance and take number keys. */
const ONE_CLICK = new Set(["single-choice", "boolean", "rating", "image-choice"]);



export interface RenderedSurvey {
  model: SurveyModel;
  destroy(): void;
}

type El = HTMLElement;

/** The `autocomplete` token an input type gets when the question sets none. */
const DEFAULT_AUTOCOMPLETE: Record<string, string> = { email: "email", tel: "tel", url: "url" };

const isRecordValue = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Create an element. Text children may be display text: the model's survey is
 * already localized, so they are strings, but the type allows either.
 */
function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  props: Record<string, string | LocalizedText> = {},
  ...children: (Node | string | LocalizedText)[]
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, textOf(v));
  for (const c of children) el.append(typeof c === "string" || c instanceof Node ? c : textOf(c));
  return el;
}

/**
 * Where a rendered question reads and writes its answer: the survey's answers
 * for most questions, or one item of a repeating panel.
 */
interface Binding {
  /** Error key in `state.errors`, and the unique part of DOM ids. */
  key: string;
  get(state: SurveyState): AnswerValue | undefined;
  set(value: AnswerValue | undefined): void;
  visible(state: SurveyState): boolean;
  required(state: SurveyState): boolean;
  /** False for read-only and computed questions, and while `enableIf` does not hold. */
  enabled(state: SurveyState): boolean;
  /** The answer as submitted: for computed questions, the worked-out value. */
  shown(state: SurveyState): AnswerValue | undefined;
  /** Inside a repeating panel: the item's answers, for `{$item.q}` placeholders. */
  item?: (state: SurveyState) => Answers | undefined;
  /** For a question inside a repeating panel: the item it is in, with the items around it. */
  at?: ItemPath;
  /** Which choices (or matrix rows and columns) can't be picked right now. */
  states(state: SurveyState): QuestionChoiceStates | undefined;
  /** The text typed into the question's "Other" choice, and the way to change it. */
  getOther(state: SurveyState): string;
  setOther(text: string): void;
}

/** A rendered question: its element, plus a hook to refresh it from new state. */
interface QuestionView {
  el: El;
  update(state: SurveyState): void;
}

/**
 * Renders a survey into a DOM element using plain, unstyled-by-default HTML
 * (class names are prefixed with `kv-`; import "@kvesto/core/styles.css" for
 * a basic theme). Works in any framework or none.
 *
 * Questions hidden by conditional logic stay in the DOM with the `hidden`
 * attribute, so typing elsewhere on the page never loses focus.
 */
export function renderSurvey(target: El, model: SurveyModel, options: RenderOptions = {}): RenderedSurvey {
  const doc = target.ownerDocument;
  // The built-in texts in the model's locale, with any overrides on top.
  const labels: Labels = { ...labelsFor(model.locale), ...options.labels };
  // `lang` so screen readers pronounce the survey's language right, even inside a page in another (WCAG 3.1.2).
  const root = h(doc, "form", { class: "kv-survey", novalidate: "", lang: model.locale, dir: isRtlLocale(model.locale) ? "rtl" : "ltr" });
  applyTheme(root, options.theme ?? (model.survey.settings?.theme as Theme | undefined));
  target.replaceChildren(root);

  let renderedPage = -1;
  let renderedChoices = 0;
  let renderedStatus: SurveyState["status"] | null = null;
  let views: QuestionView[] = [];
  const settings = model.survey.settings ?? {};
  const byQuestion = (options.layout ?? settings.layout ?? "page") === "question";
  // The survey's title is an h2 and its page titles h3, so a page that has its own h1 reads in order; `headingLevel: 1` makes
  // the title the page's h1 (the hosted page does).
  const titleTag = options.headingLevel === 1 ? "h1" : "h2";
  const subTag = options.headingLevel === 1 ? "h2" : "h3";
  const showProgress = options.progressBar ?? settings.progressBar ?? byQuestion;
  const autoAdvance = byQuestion && (options.autoAdvance ?? settings.autoAdvance ?? true);
  /** The page's top-level elements, by id: in the question layout only the current step's is shown. */
  let topNodes: [string, El][] = [];
  let renderedStep: string | undefined;
  const currentStep = (s: SurveyState) => s.steps[s.stepIndex];
  const isLastStep = (s: SurveyState) => s.stepIndex >= s.steps.length - 1;
  /** Refreshers for display text with answer placeholders, on the current page (or the repeat item being built). */
  let texts: ((state: SurveyState) => void)[] = [];
  /** The sets of each MaxDiff question, kept while the form is shown so they don't change when a page is shown again. */
  const maxdiffDesigns = new Map<string, string[][]>();

  const pipeOptions = { yes: labels.yes, no: labels.no };
  /**
   * Display text, with `{questionId}` placeholders filled from the answers and
   * kept up to date as they change. Always text, never HTML.
   */
  const txt = (text: string | LocalizedText, item?: (s: SurveyState) => Answers | undefined): Node | string => {
    const raw = textOf(text);
    if (!raw.includes("{") && !raw.includes("}")) return raw;
    const node = doc.createTextNode("");
    const refresh = (s: SurveyState) => {
      const next = pipeText(raw, s.survey, s.logic.answers, { ...pipeOptions, values: { ...model.hidden, ...s.logic.variables }, item: item?.(s) });
      if (node.data !== next) node.data = next;
    };
    refresh(model.snapshot);
    texts.push(refresh);
    return node;
  };

  /** Set after a submit that found errors: the summary stays up to date until they are fixed. */
  let attempted = false;
  const onSubmit = (e: Event) => {
    e.preventDefault();
    const s = model.snapshot;
    attempted = true;
    // With a review page, the last step checks everything and shows the answers; the review page submits.
    if (reviewPage && !reviewing && (byQuestion ? isLastStep(s) : s.isLastPage)) {
      if (model.review()) {
        reviewing = true;
        reviewShown = false;
        onState(model.snapshot);
      } else showSummary(true);
      return;
    }
    let moved: boolean | Promise<unknown>;
    if (byQuestion) moved = isLastStep(s) ? model.complete() : model.nextStep();
    else moved = s.isLastPage ? model.complete() : model.next();
    if (moved instanceof Promise) void moved.then(() => showSummary(true));
    else showSummary(true);
  };

  /**
   * The error summary: after a submit, a list of what to fix, each linking to its field (WCAG 3.3.1). Focus
   * moves to it so screen reader users hear it.
   */
  const summaryBox = h(doc, "div", { class: "kv-error-summary", role: "alert", tabindex: "-1", hidden: "" });
  function showSummary(focus = false) {
    const s = model.snapshot;
    const shown = Object.entries(s.errors).filter(([key]) => root.querySelector(`[data-key="${CSS.escape(key)}"]`));
    if (!attempted || !shown.length || s.status !== "running") {
      summaryBox.hidden = true;
      if (!shown.length) attempted = false;
      return;
    }
    const items = shown.map(([key, message]) => {
      const box = root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)!;
      const title = box.querySelector(".kv-question-title")?.firstChild?.textContent ?? "";
      const field = box.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea, canvas, button:not(:disabled), [tabindex]:not([tabindex='-1'])");
      // A control with no id of its own (a ranking's buttons) gets one, so the link's target exists.
      if (field && !field.id) field.id = `kv-focus-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
      const link = h(doc, "a", { href: `#${field?.id ?? ""}` }, `${title}: ${message}`);
      link.addEventListener("click", (e) => {
        e.preventDefault();
        field?.focus();
      });
      return h(doc, "li", {}, link);
    });
    summaryBox.replaceChildren(h(doc, "p", { class: "kv-error-summary-title" }, labels.errorSummary), h(doc, "ul", {}, ...items));
    summaryBox.hidden = false;
    if (focus) summaryBox.focus();
  }
  root.addEventListener("submit", onSubmit);

  const stepNode = () => {
    const step = currentStep(model.snapshot);
    return step ? topNodes.find(([id]) => id === step.id)?.[1] : undefined;
  };
  const stepQuestion = () => {
    const step = currentStep(model.snapshot);
    return step ? model.survey.pages[step.pageIndex]!.elements.find((e) => e.id === step.id) : undefined;
  };
  // Number keys pick the nth option of a one-click question (or that rating).
  const onKeydown = (e: KeyboardEvent) => {
    if (!byQuestion || !/^[0-9]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.closest("input:not([type=radio]):not([type=checkbox]), textarea, select")) return;
    const q = stepQuestion();
    const node = stepNode();
    if (!q || !node || !(ONE_CLICK.has(q.type) || q.type === "multiple-choice")) return;
    const radios = [...node.querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]")];
    const pick = q.type === "rating" ? radios.find((r) => r.value === e.key) : radios[Number(e.key) - 1];
    if (!pick) return;
    e.preventDefault();
    pick.click();
  };
  root.addEventListener("keydown", onKeydown);
  // After a one-click answer, go on to the next step (never submit by itself).
  const onChange = (e: Event) => {
    if (!autoAdvance || !(e.target instanceof HTMLInputElement) || e.target.type !== "radio") return;
    const q = stepQuestion();
    if (!q || !ONE_CLICK.has(q.type) || (q.type === "image-choice" && q.multiple)) return;
    if (!stepNode()?.contains(e.target) || isLastStep(model.snapshot)) return;
    queueMicrotask(() => model.nextStep());
  };
  root.addEventListener("change", onChange);

  // A countdown while a time limit runs.
  const clock = h(doc, "p", { class: "kv-timer", role: "timer", "aria-live": "off", hidden: "" });
  const tickClock = () => {
    const at = model.deadline;
    clock.hidden = at === null || model.snapshot.status !== "running";
    if (at === null) return;
    const left = Math.max(0, Math.ceil((at - (Date.now())) / 1000));
    const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    clock.textContent = labels.timeLeft.replace("{time}", time);
  };
  const clockTimer = model.deadline !== null || model.survey.pages.some((p) => p.timeLimit) ? setInterval(tickClock, 1000) : undefined;

  // A start screen comes first, unless the respondent is resuming further on.
  const startScreen = model.survey.startScreen;
  let started = !startScreen || model.snapshot.pageIndex > 0;
  let startShown = false;
  let redirectTimer: ReturnType<typeof setTimeout> | undefined;

  function renderStart(state: SurveyState): El {
    const screen = startScreen!;
    const values = { ...model.hidden, ...state.logic.variables };
    const text = (t: string | Record<string, string>) => pipeText(textOf(t), state.survey, state.logic.answers, { ...pipeOptions, values });
    const box = h(doc, "div", { class: "kv-start" });
    if (screen.imageUrl) box.append(h(doc, "img", { class: "kv-start-image", src: screen.imageUrl, alt: screen.imageAlt ? text(screen.imageAlt) : "" }));
    box.append(h(doc, titleTag, { class: "kv-start-title" }, text(screen.title ?? state.survey.title)));
    if (screen.description) box.append(h(doc, "p", { class: "kv-start-description" }, text(screen.description)));
    if (screen.showEstimate !== false) {
      const n = model.estimateMinutes();
      box.append(h(doc, "p", { class: "kv-start-estimate" }, n === 1 ? labels.estimateOne : labels.estimateMany.replaceAll("{n}", String(n))));
    }
    const go = h(doc, "button", { type: "button", class: "kv-start-button" }, screen.buttonLabel ? text(screen.buttonLabel) : labels.start);
    go.addEventListener("click", () => {
      started = true;
      startShown = false;
      renderedPage = -1;
      onState(model.snapshot);
      root.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    });
    box.append(go);
    return box;
  }

  /** What follows a submission: the end screen the answers choose (or the survey's completion text) and its redirect. */
  function renderEnd(state: SurveyState): Node[] {
    const values = { ...model.hidden, ...state.logic.variables };
    const text = (t: string | Record<string, string>) => pipeText(textOf(t), state.survey, state.logic.answers, { ...pipeOptions, values });
    const { screen, redirect, delay } = model.endScreen();
    const parts: Node[] = [];
    if (!screen) {
      parts.push(h(doc, "p", { class: "kv-completed", role: "status" }, text(state.survey.completedText ?? labels.completed)));
    } else {
      const box = h(doc, "div", { class: "kv-end kv-completed", role: "status", "data-end-screen": screen.id });
      if (screen.imageUrl) box.append(h(doc, "img", { class: "kv-end-image", src: screen.imageUrl, alt: screen.imageAlt ? text(screen.imageAlt) : "" }));
      if (screen.title) box.append(h(doc, titleTag, { class: "kv-end-title" }, text(screen.title)));
      box.append(h(doc, "p", { class: "kv-end-text" }, text(screen.text ?? state.survey.completedText ?? labels.completed)));
      parts.push(box);
    }
    parts.push(...quizResult(state));
    if (redirect) {
      parts.push(h(doc, "a", { class: "kv-end-redirect", href: redirect }, labels.redirecting));
      const go = () => (options.onRedirect ? options.onRedirect(redirect) : doc.defaultView?.location.assign(redirect));
      redirectTimer = setTimeout(go, delay * 1000);
    }
    return parts;
  }

  // The review page (`settings.reviewPage`) and the read-only display mode.
  const display = options.mode === "display";
  /**
   * What to release when the page is left: maps, custom questions' views. While a repeating panel builds its items,
   * `cleanups` is that panel's own list, released when the items are built again (and with the page).
   */
  const pageCleanups: (() => void)[] = [];
  let cleanups = pageCleanups;
  const release = (list: (() => void)[]) => {
    for (const fn of list.splice(0)) {
      // One broken cleanup must not stop the others, nor the page being drawn.
      try {
        fn();
      } catch (e) {
        console.error("[kvesto] a question's cleanup failed", e);
      }
    }
  };
  const stopPage = () => release(pageCleanups);
  const captureHooks = {
    mapAdapter: options.mapAdapter,
    scanBarcode: options.scanBarcode,
    geolocation: options.geolocation,
    onDestroy: (fn: () => void) => void cleanups.push(fn),
  };
  const reviewPage = Boolean(model.survey.settings?.reviewPage) && !display;
  let reviewing = false;
  let reviewShown = false;
  let reviewError: El | undefined;

  /** The answers as text, page by page. With `editable`, each page has a link back to it, and the form can be submitted. */
  function renderReview(state: SurveyState, editable: boolean): El {
    const values = { ...model.hidden, ...state.logic.variables };
    const piped = { ...pipeOptions, values };
    const box = h(doc, "div", { class: editable ? "kv-review" : "kv-review kv-display" });
    if (editable) box.append(h(doc, titleTag, { class: "kv-review-title" }, labels.reviewTitle));
    else box.append(h(doc, titleTag, { class: "kv-review-title" }, pipeText(state.survey.title, state.survey, state.logic.answers, piped)));
    const list = (entries: ReviewEntry[]): El => {
      const dl = h(doc, "dl", { class: "kv-review-list" });
      for (const e of entries) {
        dl.append(h(doc, "dt", { class: "kv-review-question" }, e.title));
        if (e.items) {
          const dd = h(doc, "dd", { class: "kv-review-answer" });
          for (const item of e.items) dd.append(h(doc, "div", { class: "kv-review-item" }, h(doc, "strong", {}, item.title), list(item.entries)));
          dl.append(dd);
        } else {
          dl.append(
            h(doc, "dd", { class: e.lines.length ? "kv-review-answer" : "kv-review-answer kv-review-empty" }, ...(e.lines.length ? e.lines.flatMap((line, i) => (i ? [h(doc, "br", {}), line] : [line])) : [labels.reviewNoAnswer])),
          );
        }
      }
      return dl;
    };
    for (const page of reviewPages(state.survey, state.logic, { yes: labels.yes, no: labels.no, itemTitle: labels.itemTitle, gridRow: labels.gridRow }, piped)) {
      const section = h(doc, "section", { class: "kv-review-page", "data-page": String(page.pageIndex) });
      if (page.title) section.append(h(doc, subTag, { class: "kv-review-page-title" }, page.title));
      section.append(list(page.entries));
      if (editable) {
        const change = h(doc, "button", { type: "button", class: "kv-review-change" }, labels.reviewChange);
        change.addEventListener("click", () => {
          reviewing = false;
          reviewShown = false;
          renderedPage = -1;
          model.goToPage(page.pageIndex);
        });
        section.append(change);
      }
      box.append(section);
    }
    if (editable) {
      reviewError = h(doc, "p", { class: "kv-submit-error", role: "alert", hidden: "" });
      const back = h(doc, "button", { type: "button", class: "kv-prev" }, labels.prev);
      back.addEventListener("click", () => {
        reviewing = false;
        reviewShown = false;
        renderedPage = -1;
        onState(model.snapshot);
      });
      const submit = h(doc, "button", { type: "submit", class: "kv-next" }, labels.complete);
      box.append(reviewError, h(doc, "div", { class: "kv-nav" }, back, submit));
    }
    return box;
  }

  /** The form gives way to another screen: release what its questions hold, and draw the page anew when it comes back. */
  const leavePage = () => {
    stopPage();
    views = [];
    texts = [];
    renderedPage = -1;
  };
  const onState = (state: SurveyState) => {
    if (display) {
      if (!reviewShown) {
        root.replaceChildren(renderReview(state, false));
        reviewShown = true;
      }
      renderedStatus = state.status;
      return;
    }
    if (state.status === "closed") {
      if (renderedStatus !== "closed") {
        leavePage();
        const key = ({ "not-open": "closedNotOpen", closed: "closedClosed", full: "closedFull", answered: "closedAnswered", "sign-in": "closedSignIn" } as const)[state.closedReason ?? "closed"];
        const quotaMessage = state.closedQuota ? state.survey.quotas?.find((q) => q.id === state.closedQuota)?.message : undefined;
        const text = quotaMessage !== undefined ? textOf(quotaMessage, state.survey.defaultLocale, state.survey.defaultLocale) : typeof settings.closedMessage === "string" ? settings.closedMessage : labels[key];
        root.replaceChildren(h(doc, "p", { class: "kv-closed", role: "status" }, pipeText(text, state.survey, state.logic.answers, pipeOptions)));
      }
      renderedStatus = state.status;
      return;
    }
    if (state.status === "completed") {
      if (renderedStatus !== "completed") {
        leavePage();
        root.replaceChildren(...renderEnd(state));
      }
      renderedStatus = state.status;
      return;
    }
    if (reviewing) {
      if (!reviewShown) {
        leavePage();
        root.replaceChildren(renderReview(state, true));
        reviewShown = true;
      }
      const busy = root.querySelector<HTMLButtonElement>(".kv-review .kv-next");
      if (busy) busy.disabled = state.status === "submitting" || state.uploading.length > 0 || state.waiting;
      if (reviewError) {
        reviewError.textContent = state.submitError ?? "";
        reviewError.hidden = !state.submitError;
      }
      renderedStatus = state.status;
      return;
    }
    if (!started) {
      if (!startShown) {
        root.replaceChildren(renderStart(state));
        startShown = true;
      }
      renderedStatus = state.status;
      return;
    }
    if (state.pageIndex !== renderedPage || state.choicesVersion !== renderedChoices) {
      // Remote choices (M45) arrived: build the page again, and put the focus back where it was.
      const active = doc.activeElement;
      const focused = renderedPage === state.pageIndex && active && root.contains(active) ? active.closest<HTMLElement>("[data-question]")?.dataset.question : undefined;
      renderPage(state);
      renderedPage = state.pageIndex;
      renderedChoices = state.choicesVersion;
      if (focused) root.querySelector<HTMLElement>(`[data-question="${focused}"]`)?.querySelector<HTMLElement>("input, select, textarea")?.focus();
    }
    for (const node of root.querySelectorAll<HTMLElement>("[data-question]")) {
      const id = node.dataset.question!;
      node.classList.toggle("kv-loading", state.loadingChoices.includes(id));
      node.classList.toggle("kv-choices-failed", state.failedChoices.includes(id));
    }
    for (const v of views) v.update(state);
    for (const t of texts) t(state);
    if (clockTimer !== undefined) tickClock();
    if (attempted) showSummary();
    if (byQuestion) {
      const step = currentStep(state);
      for (const [id, node] of topNodes) if (id !== step?.id) node.hidden = true;
      if (step && step.id !== renderedStep) {
        // Move focus to the new step, except on the first render.
        if (renderedStep !== undefined) {
          topNodes.find(([id]) => id === step.id)?.[1].querySelector<HTMLElement>("input, select, textarea, button, canvas")?.focus();
        }
        renderedStep = step.id;
      }
    }
    const progress = root.querySelector<HTMLProgressElement>(".kv-progress-bar");
    if (progress) {
      const n = byQuestion ? state.stepIndex + 1 : state.visiblePageIndex + 1;
      const total = byQuestion ? state.steps.length : state.pages.length;
      progress.max = Math.max(total, 1);
      progress.value = Math.min(n, total);
      const text = labels.progress.replaceAll("{n}", String(n)).replaceAll("{total}", String(total));
      progress.setAttribute("aria-valuetext", text);
      root.querySelector(".kv-progress-text")!.textContent = text;
    }
    const submit = root.querySelector<HTMLButtonElement>(".kv-next");
    if (submit) {
      submit.disabled = state.status === "submitting" || state.uploading.length > 0 || state.waiting;
      root.setAttribute("aria-busy", String(state.waiting));
      submit.textContent = (byQuestion ? isLastStep(state) : state.isLastPage) ? (reviewPage ? labels.review : labels.complete) : labels.next;
    }
    const back = root.querySelector<HTMLButtonElement>(".kv-prev");
    if (back) back.hidden = byQuestion ? state.stepIndex === 0 : state.isFirstPage;
    const err = root.querySelector<El>(".kv-submit-error");
    if (err) {
      err.textContent = state.submitError ?? "";
      err.hidden = !state.submitError;
    }
    renderedStatus = state.status;
  };
  const unsubscribe = model.subscribe(onState);

  /** After a quiz: the score, pass or fail, and (when shown) each answer with the right one and its feedback. */
  function quizResult(state: SurveyState): Node[] {
    const quiz = state.survey.settings?.quiz;
    if (!quiz) return [];
    if (quiz.releaseScores === "manual") return [h(doc, "p", { class: "kv-quiz-later" }, labels.scoreLater)];
    const out: Node[] = [];
    const s = model.score();
    const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (w, k: string) => (k in v ? String(v[k]) : w));
    if (quiz.showScore !== false) {
      out.push(h(doc, "p", { class: "kv-quiz-score" }, fill(labels.score, { score: s.score, max: s.max })));
      if (s.passed !== undefined) out.push(h(doc, "p", { class: s.passed ? "kv-quiz-passed" : "kv-quiz-failed" }, s.passed ? labels.passed : labels.failed));
    }
    if (quiz.showCorrect) {
      const list = h(doc, "ol", { class: "kv-quiz-answers" });
      for (const qs of s.questions) {
        const q = model.questions.find((x) => x.id === qs.questionId)!;
        const answer = formatAnswer(q, own(state.logic.answers, q.id), [], pipeOptions);
        const right = (q as { correctAnswer?: unknown }).correctAnswer;
        const fb = (q as { feedback?: { correct?: string; wrong?: string } }).feedback;
        const item = h(doc, "li", { class: qs.correct === false ? "kv-quiz-wrong" : "kv-quiz-right" }, h(doc, "strong", {}, q.title));
        item.append(h(doc, "p", {}, fill(labels.yourAnswer, { answer: answer || "–" })));
        if (right !== undefined && qs.correct === false) item.append(h(doc, "p", {}, fill(labels.correctAnswer, { answer: formatAnswer(q, right, [], pipeOptions) })));
        const text = qs.correct === false ? fb?.wrong : fb?.correct;
        if (text) item.append(h(doc, "p", { class: "kv-quiz-feedback" }, text));
        list.append(item);
      }
      out.push(list);
    }
    return out;
  }

  function renderPage(state: SurveyState) {
    const parts: Node[] = [];
    stopPage();
    views = [];
    texts = [];
    topNodes = [];
    attempted = false;
    summaryBox.hidden = true;
    parts.push(summaryBox);
    if (showProgress) {
      parts.push(
        h(
          doc,
          "div",
          { class: "kv-progress" },
          h(doc, "progress", { class: "kv-progress-bar", "aria-label": labels.progressLabel }),
          h(doc, "span", { class: "kv-progress-text", "aria-hidden": "true" }),
        ),
      );
    }
    if (state.visiblePageIndex === 0) {
      parts.push(h(doc, titleTag, { class: "kv-title" }, txt(state.survey.title)));
      if (state.survey.description) parts.push(h(doc, "p", { class: "kv-description" }, txt(state.survey.description)));
    }
    if (state.page.title) parts.push(h(doc, subTag, { class: "kv-page-title" }, txt(state.page.title)));
    for (const el of state.page.elements) {
      const node = renderElement(el, state);
      topNodes.push([el.id, node]);
      parts.push(node);
    }

    const nav = h(doc, "div", { class: "kv-nav" });
    const back = h(doc, "button", { type: "button", class: "kv-prev" }, labels.prev);
    back.addEventListener("click", () => (byQuestion ? model.prevStep() : model.prev()));
    nav.append(back, h(doc, "button", { type: "submit", class: "kv-next" }, labels.next));
    if (settings.antiSpam?.honeypot) parts.push(honeypot());
    parts.push(h(doc, "p", { class: "kv-submit-error", role: "alert", hidden: "" }), nav);
    if (clockTimer !== undefined) parts.unshift(clock);
    root.replaceChildren(...parts);
  }

  /** A field that people can't see or reach (bots fill it in). */
  function honeypot(): El {
    const input = h(doc, "input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off" }) as HTMLInputElement;
    input.addEventListener("input", () => model.setHoneypot(input.value));
    return h(doc, "div", { class: "kv-hp", "aria-hidden": "true" }, h(doc, "label", {}, "Leave this empty", input));
  }

  /** Render a question or a panel (with its contents), registering a view for each. */
  function topBinding(q: Question): Binding {
    return {
      key: q.id,
      get: (s) => own(s.answers, q.id),
      set: (v) => model.setValue(q.id, v),
      visible: (s) => s.logic.visibleQuestions.has(q.id),
      required: (s) => s.logic.requiredQuestions.has(q.id),
      enabled: (s) => !s.logic.disabledQuestions.has(q.id),
      shown: (s) => own(s.logic.answers, q.id),
      states: (s) => s.logic.choiceStates[q.id],
      getOther: (s) => String(s.answers[otherKey(q.id)] ?? ""),
      setOther: (text) => model.setValue(otherKey(q.id), text === "" ? undefined : text),
    };
  }

  /** A content block or an image. `item` gives the repeat item's answers for `{$item.q}`. */
  function renderBlock(el: DisplayElement, item?: (s: SurveyState) => Answers | undefined): El {
    const wrap = h(doc, "div", { class: `kv-block kv-${el.type}`, "data-block": el.id });
    if (el.type === "image") {
      const img = h(doc, "img", { src: el.src, alt: "", loading: "lazy" });
      if (el.width) img.width = el.width;
      const alt = txt(el.alt, item);
      // Keep the alt text up to date when it pipes answers.
      if (typeof alt === "string") img.alt = alt;
      else {
        img.alt = alt.textContent ?? "";
        texts.push(() => void (img.alt = alt.textContent ?? ""));
      }
      wrap.append(img);
    } else if (el.html && options.sanitizeHtml) {
      wrap.innerHTML = options.sanitizeHtml(el.html);
    } else {
      const inline = (nodes: MarkdownInline[]): (Node | string)[] =>
        nodes.map((n) => {
          if (n.type === "text") return txt(n.text, item);
          if (n.type === "link") {
            return h(doc, "a", { href: n.href, target: "_blank", rel: "noopener noreferrer" }, ...inline(n.children));
          }
          return h(doc, n.type === "strong" ? "strong" : "em", {}, ...inline(n.children));
        });
      for (const block of parseMarkdown(textOf(el.markdown))) {
        if (block.type === "paragraph") wrap.append(h(doc, "p", {}, ...inline(block.children)));
        else wrap.append(h(doc, block.ordered ? "ol" : "ul", {}, ...block.items.map((i) => h(doc, "li", {}, ...inline(i)))));
      }
    }
    return wrap;
  }

  function renderElement(el: Element, state: SurveyState): El {
    if (el.type === "content" || el.type === "image") {
      const block = renderBlock(el);
      views.push({ el: block, update: (s) => void (block.hidden = !s.logic.visibleBlocks.has(el.id)) });
      return block;
    }
    if (el.type !== "panel") {
      const view = renderQuestion(el, state, topBinding(el));
      views.push(view);
      return view.el;
    }
    if (el.repeat) {
      const view = renderRepeat(el, state);
      views.push(view);
      return view.el;
    }
    const wrap = h(doc, "fieldset", { class: "kv-panel", "data-panel": el.id });
    if (el.title) wrap.append(h(doc, "legend", { class: "kv-panel-title" }, txt(el.title)));
    if (el.description) wrap.append(h(doc, "p", { class: "kv-panel-description" }, txt(el.description)));
    const body = h(doc, "div", { class: "kv-panel-body" });
    for (const child of el.elements) body.append(renderElement(child, state));
    wrap.append(body);
    views.push({ el: wrap, update: (s) => void (wrap.hidden = !s.logic.visiblePanels.has(el.id)) });
    return wrap;
  }

  /**
   * A repeating panel: its items, each with its own copy of the panel's
   * contents, plus add and remove buttons. Items are rebuilt only when their
   * number changes, so typing never loses focus. A repeating panel inside an
   * item is drawn the same way, with a scope that reaches its items through
   * the item around it.
   */
  function renderRepeat(panel: Panel, state: SurveyState, scope: RepeatScope = topScope(panel)): QuestionView {
    const repeat = panel.repeat ?? {};
    const table = repeat.layout === "table";
    const wrap = h(doc, "fieldset", { class: `kv-panel kv-repeat${table ? " kv-repeat--table" : ""}`, "data-panel": panel.id });
    if (panel.title) wrap.append(h(doc, "legend", { class: "kv-panel-title" }, txt(panel.title)));
    if (panel.description) wrap.append(h(doc, "p", { class: "kv-panel-description" }, txt(panel.description)));
    const list = h(doc, "div", { class: "kv-repeat-items" });
    const add = h(doc, "button", { type: "button", class: "kv-repeat-add" }, repeat.addLabel ?? labels.addItem);
    add.addEventListener("click", () => model.addItem(panel.id, scope.parent));
    const err = h(doc, "p", { class: "kv-error", role: "alert", hidden: "" });
    wrap.append(list, add, err);

    let itemViews: QuestionView[] = [];
    let itemTexts: ((state: SurveyState) => void)[] = [];
    // The items' maps and custom views: released when the items are built again, and with the page (or the item) around.
    const itemCleanups: (() => void)[] = [];
    cleanups.push(() => release(itemCleanups));
    let renderedCount = -1;
    const build = (s: SurveyState) => {
      const items = scope.items(s);
      release(itemCleanups);
      itemViews = [];
      // Texts inside items are refreshed by this panel, and dropped with the items when they are rebuilt.
      const pageTexts = texts;
      texts = itemTexts = [];
      const outerCleanups = cleanups;
      cleanups = itemCleanups;
      // A table has a heading for each question; every item below it is one row.
      const columns = panelQuestions<Element>(panel);
      if (table) list.style.setProperty("--kv-repeat-cols", String(columns.length));
      const heading = table && items.length ? [h(doc, "div", { class: "kv-repeat-columns", "aria-hidden": "true" }, ...columns.map((q) => h(doc, "span", {}, txt(q.title))))] : [];
      list.replaceChildren(
        ...heading,
        ...items.map((_, index) => {
          const item = h(doc, "div", { class: "kv-repeat-item", "data-item": String(index) });
          const logicOf = (st: SurveyState) => scope.logic(st)?.[index];
          const itemAnswers = (st: SurveyState) => logicOf(st)?.answers;
          const here: ItemPath = [...scope.parent, { panel: panel.id, index }];
          const rawTitle = textOf(repeat.itemTitle ?? labels.itemTitle).replaceAll("{n}", String(index + 1));
          const title = pipeText(rawTitle, s.survey, s.logic.answers, { ...pipeOptions, item: itemAnswers(s) });
          const remove = h(
            doc,
            "button",
            { type: "button", class: "kv-repeat-remove", "aria-label": `${repeat.removeLabel ?? labels.removeItem}: ${title}` },
            repeat.removeLabel ?? labels.removeItem,
          );
          remove.addEventListener("click", () => model.removeItem(panel.id, index, scope.parent));
          item.append(h(doc, "div", { class: "kv-repeat-item-head" }, h(doc, "span", { class: "kv-repeat-item-title" }, txt(rawTitle, itemAnswers)), remove));
          const renderChild = (el: Element): El => {
            if (el.type === "content" || el.type === "image") {
              const block = renderBlock(el, itemAnswers);
              itemViews.push({ el: block, update: (st) => void (block.hidden = !logicOf(st)?.visibleBlocks.has(el.id)) });
              return block;
            }
            if (el.type === "panel" && el.repeat) {
              // Another repeating panel: its items live inside this item.
              const inner = renderRepeat(el, s, {
                key: itemKey(scope.key, index, el.id),
                parent: here,
                items: (st) => repeatItems(own(scope.items(st)[index], el.id)),
                logic: (st) => logicOf(st)?.items[el.id],
                visible: (st) => Boolean(logicOf(st)?.visiblePanels.has(el.id)),
              });
              itemViews.push(inner);
              return inner.el;
            }
            if (el.type === "panel") {
              const box = h(doc, "fieldset", { class: "kv-panel", "data-panel": el.id });
              if (el.title) box.append(h(doc, "legend", { class: "kv-panel-title" }, txt(el.title, itemAnswers)));
              if (el.description) box.append(h(doc, "p", { class: "kv-panel-description" }, txt(el.description, itemAnswers)));
              const body = h(doc, "div", { class: "kv-panel-body" });
              for (const c of el.elements) body.append(renderChild(c));
              box.append(body);
              itemViews.push({ el: box, update: (st) => void (box.hidden = !logicOf(st)?.visiblePanels.has(el.id)) });
              return box;
            }
            const view = renderQuestion(el, s, {
              key: itemKey(scope.key, index, el.id),
              get: (st) => own(scope.items(st)[index], el.id) as AnswerValue | undefined,
              set: (v) => model.setItemValue(panel.id, index, el.id, v, scope.parent),
              visible: (st) => Boolean(logicOf(st)?.visibleQuestions.has(el.id)),
              required: (st) => Boolean(logicOf(st)?.requiredQuestions.has(el.id)),
              enabled: (st) => !logicOf(st)?.disabledQuestions.has(el.id),
              shown: (st) => own(logicOf(st)?.answers, el.id),
              item: itemAnswers,
              at: here,
              states: (st) => logicOf(st)?.choiceStates[el.id],
              getOther: (st) => String(scope.items(st)[index]?.[otherKey(el.id)] ?? ""),
              setOther: (text) => model.setItemValue(panel.id, index, otherKey(el.id), text === "" ? undefined : text, scope.parent),
            });
            itemViews.push(view);
            return view.el;
          };
          const body = h(doc, "div", { class: "kv-panel-body" });
          for (const c of panel.elements) body.append(renderChild(c));
          item.append(body);
          return item;
        }),
      );
      texts = pageTexts;
      cleanups = outerCleanups;
    };

    return {
      el: wrap,
      update(s) {
        wrap.hidden = !scope.visible(s);
        const count = scope.items(s).length;
        if (count !== renderedCount) {
          renderedCount = count;
          build(s);
        }
        const { min = 0, max } = repeat;
        // With `count`, the number of items follows an answer, so there is nothing to add or remove.
        add.hidden = repeat.count !== undefined || repeat.from !== undefined || (max !== undefined && count >= max);
        for (const btn of list.querySelectorAll<HTMLButtonElement>(":scope > .kv-repeat-item > .kv-repeat-item-head > .kv-repeat-remove")) {
          btn.hidden = repeat.count !== undefined || repeat.from !== undefined || count <= min;
        }
        err.textContent = own(s.errors, scope.key) ?? "";
        err.hidden = !own(s.errors, scope.key);
        for (const v of itemViews) v.update(s);
        for (const t of itemTexts) t(s);
      },
    };
  }

  /** How a repeating panel reaches its items, for panels at the top and for panels inside items. */
  interface RepeatScope {
    /** The error key of the panel itself (`kids`, or `kids.0.toys`). */
    key: string;
    /** The items around the panel, outermost first. */
    parent: ItemPath;
    items(state: SurveyState): RepeatItem[];
    logic(state: SurveyState): ItemLogic[] | undefined;
    visible(state: SurveyState): boolean;
  }
  function topScope(panel: Panel): RepeatScope {
    return {
      key: panel.id,
      parent: [],
      items: (st) => repeatItems(own(st.answers, panel.id)),
      logic: (st) => st.logic.items[panel.id],
      visible: (st) => st.logic.visiblePanels.has(panel.id),
    };
  }

  function researchContext(b: Binding): ResearchContext {
    return { doc, labels, text: (t) => txt(t, b.item), designs: maxdiffDesigns };
  }

  function renderQuestion(q: Question, state: SurveyState, b: Binding): QuestionView {
    const value = b.get(state);
    const qid = `kv-${model.survey.id}-${b.key}`;
    const wrap = h(doc, "fieldset", { class: `kv-question kv-question--${q.type}`, "data-question": q.id, "data-key": b.key });
    const legend = h(doc, "legend", { class: "kv-question-title", id: `${qid}-title` }, txt(q.title, b.item));
    const star = h(doc, "span", { class: "kv-required", "aria-hidden": "true" }, " *");
    legend.append(star);
    wrap.append(legend);
    if (q.description) wrap.append(h(doc, "p", { class: "kv-question-description" }, txt(q.description, b.item)));

    const set = b.set;
    const current = () => b.get(model.snapshot);
    let refresh: (state: SurveyState) => void = () => {};

    switch (q.type) {
      case "text": {
        if (q.inputType === "phone") {
          refresh = renderPhone(q, qid, wrap, b, value);
          break;
        }
        const mask = q.mask;
        const input = h(doc, "input", { id: qid, type: mask ? "text" : (q.inputType ?? "text"), "aria-labelledby": `${qid}-title` });
        const auto = q.autocomplete ?? DEFAULT_AUTOCOMPLETE[q.inputType ?? ""];
        if (auto) input.setAttribute("autocomplete", auto);
        if (q.placeholder) input.placeholder = textOf(q.placeholder);
        if (!mask) {
          input.value = typeof value === "string" ? value : "";
          input.addEventListener("input", () => set(input.value));
          wrap.append(input);
          refresh = syncText(input, b);
          break;
        }
        // A mask shapes what is typed; the answer is the unmasked value.
        const shown = (v: unknown) =>
          mask.type === "pattern" ? (typeof v === "string" ? maskPattern(mask.pattern, v) : "") : typeof v === "number" ? formatNumber(mask, v, model.locale, true) : "";
        if (mask.type === "pattern") {
          if (!/[a*]/.test(mask.pattern)) input.setAttribute("inputmode", "numeric");
          if (!q.placeholder) input.placeholder = mask.pattern;
        } else {
          input.setAttribute("inputmode", (mask.decimals ?? (mask.type === "currency" ? 2 : 0)) > 0 ? "decimal" : "numeric");
        }
        input.value = shown(value);
        input.addEventListener("input", () => {
          if (mask.type === "pattern") {
            const r = applyPattern(mask.pattern, input.value);
            input.value = r.display;
            set(r.value === "" ? undefined : r.value);
          } else {
            const r = typedNumber(mask, input.value, model.locale);
            input.value = r.display;
            set(r.value);
          }
        });
        // Leaving a number or amount pads it to its decimals (12.5 becomes 12.50).
        if (mask.type !== "pattern") {
          input.addEventListener("blur", () => {
            const v = b.get(model.snapshot);
            if (typeof v === "number") input.value = shown(v);
          });
        }
        if (mask.type === "currency") {
          const unit = h(doc, "span", { class: "kv-mask-unit", "aria-hidden": "true" }, currencySymbol(mask.currency, model.locale));
          input.setAttribute("aria-label", `${textOf(q.title)} (${mask.currency})`);
          input.removeAttribute("aria-labelledby");
          wrap.append(h(doc, "div", { class: "kv-mask-field" }, input, unit));
        } else {
          wrap.append(input);
        }
        refresh = (st) => {
          const v = b.get(st);
          // What was typed already means this number: leave it alone (padding comes when the input is left).
          if (mask.type !== "pattern" && typeof v === "number" && typedNumber(mask, input.value, model.locale).value === v) return;
          const want = shown(v);
          if (doc.activeElement !== input && input.value !== want) input.value = want;
        };
        break;
      }
      case "comment": {
        const ta = h(doc, "textarea", { id: qid, rows: String(q.rows ?? 4), "aria-labelledby": `${qid}-title` });
        if (q.placeholder) ta.placeholder = textOf(q.placeholder);
        ta.value = typeof value === "string" ? value : "";
        ta.addEventListener("input", () => set(ta.value));
        wrap.append(ta);
        refresh = syncText(ta, b);
        break;
      }
      case "computed": {
        const out = h(doc, "output", { id: qid, class: "kv-computed", "aria-labelledby": `${qid}-title`, "aria-live": "polite" });
        wrap.append(out);
        refresh = (s) => {
          const text = formatComputed(q, b.shown(s));
          if (out.textContent !== text) out.textContent = text;
        };
        break;
      }
      case "dropdown": {
        if (q.searchable) {
          refresh = renderSearchable(q, qid, wrap, b);
          break;
        }
        refresh = renderChoices(q, qid, wrap, b, value);
        break;
      }
      case "single-choice":
      case "multiple-choice": {
        refresh = renderChoices(q, qid, wrap, b, value);
        break;
      }
      case "rating": {
        const row = h(doc, "div", { class: "kv-rating", role: "radiogroup", "aria-labelledby": `${qid}-title` });
        const radios: [number, HTMLInputElement][] = [];
        for (let n = q.min; n <= q.max; n++) {
          const input = h(doc, "input", { type: "radio", name: qid, value: String(n) });
          input.checked = value === n;
          input.addEventListener("change", () => set(n));
          radios.push([n, input]);
          row.append(h(doc, "label", { class: "kv-rating-item" }, input, ` ${n}`));
        }
        const prevRating = refresh;
        refresh = (s) => {
          prevRating(s);
          const now = b.get(s);
          for (const [n, input] of radios) input.checked = now === n;
        };
        wrap.append(row);
        // What the two ends mean, under the scale.
        if (q.lowLabel || q.highLabel) {
          row.setAttribute("aria-describedby", `${qid}-ends`);
          wrap.append(h(doc, "div", { id: `${qid}-ends`, class: "kv-rating-ends" }, h(doc, "span", {}, q.lowLabel ?? ""), h(doc, "span", {}, q.highLabel ?? "")));
        }
        break;
      }
      case "boolean": {
        if (q.consent) {
          // One checkbox; the question's title is what the respondent agrees to.
          const input = h(doc, "input", { type: "checkbox", name: qid, "aria-labelledby": `${qid}-title` }) as HTMLInputElement;
          input.checked = value === true;
          input.addEventListener("change", () => set(input.checked ? true : undefined));
          const prev = refresh;
          refresh = (s) => {
            prev(s);
            input.checked = b.get(s) === true;
          };
          wrap.append(h(doc, "label", { class: "kv-choice kv-consent" }, input, ` ${q.labelTrue ?? labels.agree}`));
          break;
        }
        for (const [v, label] of [
          [true, q.labelTrue ?? labels.yes],
          [false, q.labelFalse ?? labels.no],
        ] as const) {
          const input = h(doc, "input", { type: "radio", name: qid, value: String(v) });
          input.checked = value === v;
          input.addEventListener("change", () => set(v));
          const prev = refresh;
          refresh = (s) => {
            prev(s);
            input.checked = b.get(s) === v;
          };
          wrap.append(h(doc, "label", { class: "kv-choice" }, input, ` ${label}`));
        }
        break;
      }
      case "matrix": {
        const matrix = renderMatrix(q, qid, value, b);
        wrap.append(matrix.el);
        refresh = matrix.refresh;
        break;
      }
      case "grid": {
        const grid = renderGrid(q, qid, value, b);
        wrap.append(grid.el);
        refresh = grid.refresh;
        break;
      }
      case "ranking":
        refresh = renderRanking(q, wrap, b);
        break;
      case "file":
        refresh = renderFile(q, qid, wrap, b);
        break;
      case "multi-text": {
        const inputs: [HTMLInputElement, string][] = [];
        const box = h(doc, "div", { class: "kv-multi-text" });
        for (const item of q.items) {
          const input = h(doc, "input", { id: `${qid}-${item.value}`, type: item.inputType ?? "text", "data-item": item.value });
          const auto = item.autocomplete ?? DEFAULT_AUTOCOMPLETE[item.inputType ?? ""];
          if (auto) input.setAttribute("autocomplete", auto);
          const cur = isRecordValue(value) ? value[item.value] : undefined;
          input.value = typeof cur === "string" ? cur : "";
          input.addEventListener("input", () => {
            const prev = b.get(model.snapshot);
            const next: Record<string, string> = { ...(isRecordValue(prev) ? (prev as Record<string, string>) : {}) };
            if (input.value === "") delete next[item.value];
            else setOwn(next, item.value, input.value);
            set(Object.keys(next).length ? next : undefined);
          });
          inputs.push([input, item.value]);
          box.append(h(doc, "label", { class: "kv-multi-text-item", for: input.id }, h(doc, "span", {}, txt(item.label, b.item)), input));
        }
        wrap.append(box);
        refresh = (s) => {
          const v = b.get(s);
          for (const [input, key] of inputs) {
            const want = isRecordValue(v) && typeof v[key] === "string" ? (v[key] as string) : "";
            if (input.value !== want && doc.activeElement !== input) input.value = want;
          }
        };
        break;
      }
      case "slider": {
        const input = h(doc, "input", {
          id: qid,
          type: "range",
          min: String(q.min),
          max: String(q.max),
          step: String(q.step),
          "aria-labelledby": `${qid}-title`,
        });
        const out = h(doc, "output", { class: "kv-slider-value", for: qid });
        input.addEventListener("input", () => set(Number(input.value)));
        wrap.append(h(doc, "div", { class: "kv-slider" }, input, out));
        refresh = (s) => {
          const v = b.get(s);
          const answered = typeof v === "number";
          if (answered && doc.activeElement !== input) input.value = String(v);
          // An untouched slider has no answer yet: say so instead of showing the thumb's starting value.
          input.classList.toggle("kv-slider--unset", !answered);
          input.setAttribute("aria-valuetext", answered ? `${v}${q.unit ? ` ${q.unit}` : ""}` : labels.notSet);
          out.textContent = answered ? `${v}${q.unit ? ` ${q.unit}` : ""}` : labels.notSet;
        };
        break;
      }
      case "tags":
        refresh = renderTags(q, qid, wrap, b);
        break;
      case "signature":
        refresh = renderSignature(q, qid, wrap, b);
        break;
      case "location":
        refresh = renderLocation({ doc, labels, ...captureHooks }, q, qid, wrap, b);
        break;
      case "recording":
        refresh = renderRecording(
          { doc, labels, recorder: options.recorder, addFile: (file) => model.addFiles(q.id, [file], b.at), uploading: (s) => s.uploading.includes(b.key) },
          q,
          qid,
          wrap,
          b,
        );
        break;
      case "barcode":
        refresh = renderBarcode({ doc, labels, ...captureHooks }, q, qid, wrap, b);
        break;
      case "image-choice": {
        const multi = Boolean(q.multiple);
        const inputs: [HTMLInputElement, string, El][] = [];
        const grid = h(doc, "div", { class: "kv-image-choices" });
        for (const c of q.choices) {
          const input = h(doc, "input", { type: multi ? "checkbox" : "radio", name: qid, value: c.value });
          input.addEventListener("change", () => {
            if (!multi) return set(c.value);
            const v = current();
            const picked = new Set(Array.isArray(v) ? (v as string[]) : []);
            if (input.checked) picked.add(c.value);
            else picked.delete(c.value);
            const next = q.choices.map((x) => x.value).filter((x) => picked.has(x));
            set(next.length ? next : undefined);
          });
          const img = h(doc, "img", { src: c.imageUrl, alt: "", loading: "lazy" });
          const label = h(doc, "label", { class: "kv-image-choice" }, input, img, h(doc, "span", {}, txt(c.label, b.item)));
          inputs.push([input, c.value, label]);
          grid.append(label);
        }
        wrap.append(grid);
        refresh = (s) => {
          const v = b.get(s);
          const st = b.states(s)?.choices;
          for (const [input, choice, label] of inputs) {
            input.checked = multi ? Array.isArray(v) && (v as string[]).includes(choice) : v === choice;
            // A choice a condition hides is not shown, one it disables can't be picked.
            label.hidden = st?.hidden.has(choice) ?? false;
            input.disabled = st?.disabled.has(choice) ?? false;
          }
        };
        break;
      }
      case "constant-sum":
        refresh = renderConstantSum(researchContext(b), q, qid, wrap, b);
        break;
      case "hotspot":
        refresh = renderHotspot(researchContext(b), q, qid, wrap, b);
        break;
      case "card-sort":
        refresh = renderCardSort(researchContext(b), q, qid, wrap, b);
        break;
      case "maxdiff":
        refresh = renderMaxDiff(researchContext(b), q, qid, wrap, b, state);
        break;
      default: {
        // A registered custom type draws itself; without a renderer it gets a plain text input.
        const def = questionType(q.type);
        if (def?.render) {
          const view = def.render({ question: q, value, setValue: set, document: doc, id: qid, labelId: `${qid}-title` });
          wrap.append(view.element);
          if (view.update) refresh = (s) => view.update!(b.get(s));
          if (view.destroy) cleanups.push(() => view.destroy!());
        } else {
          const input = h(doc, "input", { id: qid, type: "text", "aria-labelledby": `${qid}-title` });
          input.value = typeof value === "string" ? value : "";
          input.addEventListener("input", () => set(input.value));
          wrap.append(input);
          refresh = syncText(input, b);
        }
      }
    }

    const err = h(doc, "p", { class: "kv-error", id: `${qid}-error`, role: "alert", hidden: "" });
    wrap.append(err);
    // The question's own inputs (not those of a nested question), which point at the error while there is one.
    const ownInputs = () => [...wrap.querySelectorAll<HTMLElement>("input, select, textarea")].filter((i) => i.closest("[data-question]") === wrap);
    let invalid = false;
    return {
      el: wrap,
      update(s) {
        wrap.hidden = !b.visible(s);
        star.hidden = !b.required(s);
        // A disabled fieldset disables every input inside it.
        wrap.disabled = q.type !== "computed" && !b.enabled(s);
        const message = own(s.errors, b.key);
        err.textContent = message ?? "";
        err.hidden = !message;
        if (Boolean(message) !== invalid) {
          invalid = Boolean(message);
          for (const input of ownInputs()) {
            if (invalid) {
              input.setAttribute("aria-invalid", "true");
              input.setAttribute("aria-describedby", err.id);
            } else {
              input.removeAttribute("aria-invalid");
              input.removeAttribute("aria-describedby");
            }
          }
        }
        refresh(s);
      },
    };
  }

  /**
   * A signature pad: draw with a mouse, pen or finger (pointer events). Each
   * finished stroke saves the drawing as a PNG through `model.addFiles`, so it
   * is uploaded and checked like any file.
   */
  function renderSignature(q: Extract<Question, { type: "signature" }>, qid: string, wrap: El, b: Binding) {
    const canvas = h(doc, "canvas", {
      id: qid,
      class: "kv-signature-pad",
      width: String(q.width),
      height: String(q.height),
      role: "img",
      "aria-labelledby": `${qid}-title`,
    });
    canvas.style.touchAction = "none";
    const clear = h(doc, "button", { type: "button", class: "kv-signature-clear" }, labels.clearSignature);
    const status = h(doc, "p", { class: "kv-signature-status", "aria-live": "polite" });
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.strokeStyle = q.penColor ?? "#000";
    }
    let drawing = false;
    let strokes = 0;
    // False while the question is read-only or its `enableIf` does not hold: nothing can be drawn, typed or cleared.
    let enabled = true;
    const point = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const sx = r.width ? canvas.width / r.width : 1;
      const sy = r.height ? canvas.height / r.height : 1;
      return [(e.clientX - r.left) * sx, (e.clientY - r.top) * sy] as const;
    };
    canvas.addEventListener("pointerdown", (e) => {
      if (!ctx || !enabled) return;
      drawing = true;
      canvas.setPointerCapture?.(e.pointerId);
      const [x, y] = point(e);
      ctx.beginPath();
      ctx.moveTo(x, y);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drawing || !ctx) return;
      const [x, y] = point(e);
      ctx.lineTo(x, y);
      ctx.stroke();
    });
    const finish = () => {
      if (!drawing) return;
      drawing = false;
      strokes++;
      canvas.toBlob((blob) => {
        if (!blob) return;
        const file = new File([blob], "signature.png", { type: "image/png" });
        void model.addFiles(q.id, [file], b.at);
      }, "image/png");
    };
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", finish);
    clear.addEventListener("click", () => {
      if (!enabled) return;
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      strokes = 0;
      b.set(undefined);
    });
    // Keyboard and screen reader users can type their name instead of drawing (WCAG 2.1.1).
    const typed = h(doc, "input", { type: "text", autocomplete: "name", "aria-label": labels.typeToSign, placeholder: labels.typeToSign });
    typed.addEventListener("change", () => {
      const name = typed.value.trim();
      if (!ctx || !name || !enabled) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = q.penColor ?? "#000";
      ctx.font = `italic ${Math.round(canvas.height / 3)}px "Segoe Script", "Brush Script MT", cursive`;
      ctx.fillText(name, 16, canvas.height * 0.62, canvas.width - 32);
      strokes = 1;
      canvas.toBlob((blob) => {
        if (blob) void model.addFiles(q.id, [new File([blob], "signature.png", { type: "image/png" })], b.at);
      }, "image/png");
    });
    wrap.append(canvas, h(doc, "label", { class: "kv-signature-typed" }, typed), h(doc, "div", { class: "kv-signature-actions" }, clear, status));
    return (s: SurveyState) => {
      const v = b.get(s);
      const signed = Array.isArray(v) && v.length > 0;
      enabled = b.enabled(s);
      if (enabled) {
        canvas.removeAttribute("aria-disabled");
      } else {
        canvas.setAttribute("aria-disabled", "true");
        // A stroke in progress ends when the pad is turned off.
        drawing = false;
      }
      typed.disabled = clear.disabled = !enabled;
      clear.hidden = !signed && strokes === 0;
      status.textContent = s.uploading.includes(b.key) ? labels.uploading : signed ? labels.signed : "";
      // Cleared from outside (a reset): wipe the pad too.
      if (!signed && strokes > 0 && !s.uploading.includes(b.key) && !drawing && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        strokes = 0;
      }
    };
  }

  /** A dropdown you can type into: an input with a list of the choice labels. */
  function renderSearchable(q: Extract<Question, { type: "dropdown" }>, qid: string, wrap: El, b: Binding) {
    const list = h(doc, "datalist", { id: `${qid}-list` });
    const input = h(doc, "input", { id: qid, type: "text", list: list.id, autocomplete: "off", "aria-labelledby": `${qid}-title` });
    const labelOf = (v: unknown) => textOf(q.choices.find((c) => c.value === v)?.label);
    input.value = labelOf(b.get(model.snapshot));
    // Only a label that matches a choice that can be picked sets the answer; anything else clears it.
    input.addEventListener("input", () => {
      const match = offeredChoices(q.choices, b.states(model.snapshot)?.choices).find((c) => textOf(c.label).toLowerCase() === input.value.trim().toLowerCase());
      b.set(match ? match.value : undefined);
    });
    wrap.append(input, list);
    return syncSuggestions(list, q.choices, b, (s) => {
      const want = labelOf(b.get(s));
      if (doc.activeElement !== input && input.value !== want) input.value = want;
    });
  }

  /** The choices a condition leaves open: not hidden and not disabled. */
  function offeredChoices<C extends { value: string }>(choices: C[], state: ChoiceState | undefined): C[] {
    return state ? choices.filter((c) => !state.hidden.has(c.value) && !state.disabled.has(c.value)) : choices;
  }

  /**
   * Keep a datalist offering the choices that can be picked right now (not those a condition hides or disables),
   * then run `after`. The list is rebuilt only when it changes.
   */
  function syncSuggestions(list: El, choices: { value: string; label: string | LocalizedText }[], b: Binding, after: (s: SurveyState) => void) {
    let rendered: string | undefined;
    return (s: SurveyState) => {
      const offered = offeredChoices(choices, b.states(s)?.choices);
      const key = offered.map((c) => c.value).join("\u0000");
      if (key !== rendered) {
        rendered = key;
        list.replaceChildren(...offered.map((c) => h(doc, "option", { value: textOf(c.label) })));
      }
      after(s);
    };
  }

  /** Tags: chips for the picked entries, and an input that suggests choices (and takes new entries with `allowCustom`). */
  function renderTags(q: Extract<Question, { type: "tags" }>, qid: string, wrap: El, b: Binding) {
    const chips = h(doc, "ul", { class: "kv-tags", "aria-label": labels.selected });
    const list = h(doc, "datalist", { id: `${qid}-list` });
    const input = h(doc, "input", { id: qid, type: "text", list: list.id, autocomplete: "off", "aria-labelledby": `${qid}-title` });
    const picked = (): string[] => {
      const v = b.get(model.snapshot);
      return Array.isArray(v) ? (v as string[]) : [];
    };
    const add = () => {
      const text = input.value.trim();
      if (!text) return;
      const matches = (c: { value: string; label: string | LocalizedText }) => textOf(c.label).toLowerCase() === text.toLowerCase() || c.value === text;
      const match = offeredChoices(q.choices, b.states(model.snapshot)?.choices).find(matches);
      // A choice that a condition hides or disables can't be added, not even as typed text.
      if (!match && q.choices.some(matches)) return;
      const value = match ? match.value : q.allowCustom ? text : undefined;
      if (value === undefined) return;
      input.value = "";
      if (!picked().includes(value)) b.set([...picked(), value]);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === ",") {
        e.preventDefault();
        add();
      }
    });
    // Picking a suggestion from the list adds it straight away.
    input.addEventListener("change", add);
    wrap.append(chips, input, list);
    let rendered = "";
    return syncSuggestions(list, q.choices, b, (s) => {
      const v = b.get(s);
      const items = Array.isArray(v) ? (v as string[]) : [];
      const key = items.join("\u0000");
      if (key === rendered) return;
      rendered = key;
      chips.replaceChildren(
        ...items.map((value) => {
          const label = q.choices.find((c) => c.value === value)?.label ?? value;
          const remove = h(doc, "button", { type: "button", class: "kv-tag-remove", "aria-label": `${labels.removeFile}: ${label}` }, "×");
          remove.addEventListener("click", () => {
            const next = picked().filter((x) => x !== value);
            b.set(next.length ? next : undefined);
          });
          return h(doc, "li", { class: "kv-tag" }, label, remove);
        }),
      );
    });
  }

  /**
   * A phone number: with `countries`, a dial code to pick and the national number; without, the whole number
   * typed with its `+`. The answer is the international form (`+359888123456`).
   */
  function renderPhone(q: Extract<Question, { type: "text" }>, qid: string, wrap: El, b: Binding, value: unknown) {
    const countries = q.phone?.countries;
    const input = h(doc, "input", { id: qid, type: "tel", autocomplete: q.autocomplete ?? "tel", "aria-labelledby": `${qid}-title` });
    if (q.placeholder) input.placeholder = textOf(q.placeholder);
    let select: HTMLSelectElement | undefined;
    if (countries) {
      let names: Intl.DisplayNames | undefined;
      try {
        names = new Intl.DisplayNames(model.locale, { type: "region" });
      } catch {
        names = undefined;
      }
      select = h(doc, "select", { class: "kv-phone-country", "aria-label": labels.phoneCountry }) as HTMLSelectElement;
      for (const code of countries) select.append(h(doc, "option", { value: code }, `${names?.of(code) ?? code} (+${COUNTRY_DIAL[code]})`));
      select.value = q.phone?.defaultCountry ?? countries[0]!;
    }
    const dial = () => (select ? COUNTRY_DIAL[select.value] : undefined);
    // The stored number back into a country and a national number.
    const show = (v: unknown) => {
      if (typeof v !== "string") return "";
      if (!select) return v;
      const match = countries!.filter((c) => v.startsWith(`+${COUNTRY_DIAL[c]}`)).sort((x, y) => COUNTRY_DIAL[y]!.length - COUNTRY_DIAL[x]!.length)[0];
      if (!match) return v;
      select.value = match;
      return v.slice(COUNTRY_DIAL[match]!.length + 1);
    };
    input.value = show(value);
    const commit = () => {
      const n = normalizePhone(input.value, dial());
      b.set(n === "" ? undefined : n);
    };
    input.addEventListener("input", commit);
    select?.addEventListener("change", commit);
    wrap.append(h(doc, "div", { class: "kv-phone" }, ...(select ? [select] : []), input));
    return (st: SurveyState) => {
      const v = b.get(st);
      if (doc.activeElement === input || doc.activeElement === select) return;
      const want = show(v);
      if (input.value !== want) input.value = want;
    };
  }

  /** Keep a text input showing the answer when the model changes it (a default or a reset), without fighting typing. */
  function syncText(input: HTMLInputElement | HTMLTextAreaElement, b: Binding) {
    return (s: SurveyState) => {
      const v = b.get(s);
      const want = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
      if (input.value !== want && doc.activeElement !== input) input.value = want;
    };
  }

  /**
   * Single choice, multiple choice and dropdown: the choices (those a condition hides are not shown, those it
   * disables can't be picked), an optional "Other" with a text box, and "Select all" on multiple choice.
   */
  function renderChoices(
    q: Extract<Question, { type: "single-choice" | "multiple-choice" | "dropdown" }>,
    qid: string,
    wrap: El,
    b: Binding,
    value: AnswerValue | undefined,
  ): (s: SurveyState) => void {
    const set = b.set;
    const multi = q.type === "multiple-choice";
    const other = q.other;
    const otherLabel = other ? (other.label !== undefined ? textOf(other.label) : labels.other) : "";
    const isPicked = (v: AnswerValue | undefined, choice: string) => (Array.isArray(v) ? (v as string[]).includes(choice) : v === choice);
    const entries: { value: string; label: El; input?: HTMLInputElement; option?: HTMLOptionElement }[] = [];
    const picks = (): string[] => {
      const v = b.get(model.snapshot);
      return Array.isArray(v) ? (v as string[]) : [];
    };
    /** The picks in the order of the choices, with "Other" last. */
    const ordered = (picked: Set<string>) => [...q.choices.map((x) => x.value), OTHER_CHOICE].filter((x) => picked.has(x));

    let select: HTMLSelectElement | undefined;
    let host: El = wrap;
    if (q.type === "dropdown") {
      select = h(doc, "select", { id: qid, "aria-labelledby": `${qid}-title` }, h(doc, "option", { value: "" }, ""));
      select.addEventListener("change", () => set(select!.value || null));
      wrap.append(select);
    } else if (q.columns && q.columns > 1) {
      host = h(doc, "div", { class: "kv-choices", style: `column-count: ${q.columns}` });
      wrap.append(host);
    }
    const items = [...q.choices.map((c) => ({ value: c.value, text: txt(c.label, b.item), exclusive: c.exclusive === true })), ...(other ? [{ value: OTHER_CHOICE, text: otherLabel, exclusive: false }] : [])];
    for (const c of items) {
      if (select) {
        const option = h(doc, "option", { value: c.value }, c.text);
        select.append(option);
        entries.push({ value: c.value, label: option, option });
        continue;
      }
      const input = h(doc, "input", { type: multi ? "checkbox" : "radio", name: qid, value: c.value });
      input.checked = isPicked(value, c.value);
      input.addEventListener("change", () => {
        if (!multi) return set(c.value);
        const picked = new Set(picks());
        if (input.checked) picked.add(c.value);
        else picked.delete(c.value);
        set(ordered(picked));
      });
      const label = h(doc, "label", { class: "kv-choice" }, input, " ", c.text);
      host.append(label);
      entries.push({ value: c.value, label, input });
    }

    let all: HTMLInputElement | undefined;
    if (multi && q.selectAll) {
      all = h(doc, "input", { type: "checkbox", "data-select-all": "" });
      const label = h(doc, "label", { class: "kv-choice kv-select-all" }, all, " ", labels.selectAll);
      host.insertBefore(label, host.firstChild);
      all.addEventListener("change", () => {
        const available = availableValues();
        const picked = new Set(picks());
        for (const v of available) {
          if (all!.checked) picked.add(v);
          else picked.delete(v);
        }
        if (all!.checked) for (const c of q.choices) if (c.exclusive) picked.delete(c.value);
        set(ordered(picked));
      });
    }
    /** The choices "Select all" ticks: not hidden, not disabled, not exclusive, and not "Other". */
    const availableValues = (): string[] => {
      const st = b.states(model.snapshot)?.choices;
      return q.choices.filter((c) => !c.exclusive && !st?.hidden.has(c.value) && !st?.disabled.has(c.value)).map((c) => c.value);
    };

    let text: HTMLInputElement | undefined;
    if (other) {
      text = h(doc, "input", { type: "text", class: "kv-other-text", id: `${qid}-other`, "aria-label": `${otherLabel}: ${labels.otherText}`, placeholder: labels.otherText, hidden: "" });
      text.value = b.getOther(model.snapshot);
      text.addEventListener("input", () => b.setOther(text!.value));
      host.append(text);
    }

    return (s) => {
      const v = b.get(s);
      const st = b.states(s)?.choices;
      for (const e of entries) {
        const hidden = st?.hidden.has(e.value) ?? false;
        const disabled = st?.disabled.has(e.value) ?? false;
        e.label.hidden = hidden;
        if (e.input) {
          e.input.checked = isPicked(v, e.value);
          e.input.disabled = disabled;
        }
        if (e.option) e.option.disabled = disabled || hidden;
      }
      if (select) {
        const want = typeof v === "string" ? v : "";
        if (select.value !== want) select.value = want;
      }
      if (all) {
        const available = availableValues();
        const picked = new Set(Array.isArray(v) ? (v as string[]) : []);
        all.checked = available.length > 0 && available.every((x) => picked.has(x));
      }
      if (text) {
        text.hidden = !isPicked(v, OTHER_CHOICE);
        const want = b.getOther(s);
        if (text.value !== want && doc.activeElement !== text) text.value = want;
      }
    };
  }

  function renderMatrix(q: MatrixQuestion, qid: string, value: AnswerValue | undefined, b: Binding) {
    const set = b.set;
    const current = (): MatrixAnswer => {
      const v = b.get(model.snapshot);
      return v && typeof v === "object" && !Array.isArray(v) ? (v as MatrixAnswer) : {};
    };
    const initial = value && typeof value === "object" && !Array.isArray(value) ? (value as MatrixAnswer) : {};
    const table = h(doc, "table", { class: "kv-matrix", "aria-labelledby": `${qid}-title` });
    const headRow = h(doc, "tr", {}, h(doc, "td", {}));
    const headCells = new Map<string, El>();
    for (const col of q.columns) {
      const th = h(doc, "th", { scope: "col" }, col.label);
      headCells.set(col.value, th);
      headRow.append(th);
    }
    const rowEls = new Map<string, El>();
    /** Per row and column: the cell and its input, so conditions on rows and columns can hide and disable them. */
    const cells: { row: string; column: string; td: El; input: HTMLInputElement }[] = [];
    table.append(h(doc, "thead", {}, headRow));
    const body = h(doc, "tbody");
    for (const row of q.rows) {
      const rowId = `${qid}-row-${row.value}`;
      const tr = h(doc, "tr", {}, h(doc, "th", { scope: "row", id: rowId }, row.label));
      rowEls.set(row.value, tr);
      for (const col of q.columns) {
        const input = h(doc, "input", {
          type: q.multiple ? "checkbox" : "radio",
          name: rowId,
          value: col.value,
          "aria-label": `${row.label}: ${col.label}`,
        });
        const cell = own(initial, row.value);
        input.checked = Array.isArray(cell) ? cell.includes(col.value) : cell === col.value;
        input.addEventListener("change", () => {
          const next = { ...current() };
          if (q.multiple) {
            const prev = own(next, row.value);
            const picked = new Set(Array.isArray(prev) ? prev : []);
            if (input.checked) picked.add(col.value);
            else picked.delete(col.value);
            const ordered = q.columns.map((c) => c.value).filter((c) => picked.has(c));
            if (ordered.length) setOwn(next, row.value, ordered);
            else delete next[row.value];
          } else {
            setOwn(next, row.value, col.value);
          }
          set(Object.keys(next).length ? next : undefined);
        });
        const td = h(doc, "td", {}, h(doc, "label", { class: "kv-matrix-cell" }, input));
        cells.push({ row: row.value, column: col.value, td, input });
        tr.append(td);
      }
      body.append(tr);
    }
    table.append(body);
    const refresh = (s: SurveyState) => {
      const st = b.states(s);
      for (const [value, el] of rowEls) el.hidden = st?.rows?.hidden.has(value) ?? false;
      for (const [value, el] of headCells) el.hidden = st?.columns?.hidden.has(value) ?? false;
      const answer = b.get(s);
      const answers = answer && typeof answer === "object" && !Array.isArray(answer) ? (answer as MatrixAnswer) : {};
      for (const c of cells) {
        const picked = own(answers, c.row);
        c.input.checked = Array.isArray(picked) ? picked.includes(c.column) : picked === c.column;
        c.td.hidden = st?.columns?.hidden.has(c.column) ?? false;
        c.input.disabled = (st?.rows?.disabled.has(c.row) ?? false) || (st?.columns?.disabled.has(c.column) ?? false);
      }
    };
    return { el: h(doc, "div", { class: "kv-matrix-scroll" }, table), refresh };
  }

  /** A table with one input per cell; each column has its own input type. */
  function renderGrid(q: GridQuestion, qid: string, value: AnswerValue | undefined, b: Binding) {
    const current = (): GridAnswer => {
      const v = b.get(model.snapshot);
      return v && typeof v === "object" && !Array.isArray(v) ? (v as GridAnswer) : {};
    };
    const setCell = (row: string, col: string, cell: string | number | boolean | undefined) => {
      const next: GridAnswer = { ...current() };
      const cells = { ...(own(next, row) ?? {}) };
      if (cell === undefined || cell === "") delete cells[col];
      else setOwn(cells, col, cell);
      if (Object.keys(cells).length || q.addRows) setOwn(next, row, cells);
      else delete next[row];
      b.set(Object.keys(next).length ? next : undefined);
    };
    const table = h(doc, "table", { class: "kv-grid", "aria-labelledby": `${qid}-title` });
    const headRow = h(doc, "tr", {}, h(doc, "td", {}));
    for (const col of q.columns) headRow.append(h(doc, "th", { scope: "col" }, col.label));
    table.append(h(doc, "thead", {}, headRow));
    const body = h(doc, "tbody");
    const addedKeys = (v: AnswerValue | undefined) => (q.addRows && v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).filter((k) => !q.rows.some((r) => r.value === k)) : []);
    /** Every cell input with the answer it shows, so a reset or a change from outside reaches the table. */
    let cellInputs: { row: string; col: string; input: HTMLInputElement | HTMLSelectElement }[] = [];
    const renderRow = (row: { value: string; label: string | LocalizedText }, added: boolean, answers: GridAnswer) => {
      const tr = h(doc, "tr", {}, h(doc, "th", { scope: "row" }, row.label));
      for (const col of q.columns) {
        const label = `${row.label}: ${col.label}`;
        const cell = own(own(answers, row.value), col.value);
        let input: HTMLInputElement | HTMLSelectElement;
        if (col.cellType === "dropdown" || col.cellType === "boolean") {
          const options =
            col.cellType === "dropdown"
              ? (col.choices ?? [])
              : [
                  { value: "true", label: labels.yes },
                  { value: "false", label: labels.no },
                ];
          const select = h(doc, "select", { "aria-label": label }, h(doc, "option", { value: "" }, ""));
          for (const o of options) select.append(h(doc, "option", { value: o.value }, o.label));
          select.value = cell === undefined ? "" : String(cell);
          select.addEventListener("change", () =>
            setCell(row.value, col.value, col.cellType === "boolean" ? (select.value === "" ? undefined : select.value === "true") : select.value),
          );
          input = select;
        } else {
          const field = h(doc, "input", { type: col.cellType === "number" ? "number" : "text", "aria-label": label });
          field.value = cell === undefined ? "" : String(cell);
          field.addEventListener("input", () => {
            const raw = field.value;
            if (col.cellType !== "number") return setCell(row.value, col.value, raw);
            const n = raw.trim() === "" ? undefined : Number(raw);
            setCell(row.value, col.value, n !== undefined && Number.isFinite(n) ? n : undefined);
          });
          input = field;
        }
        input.dataset.cell = `${row.value}.${col.value}`;
        cellInputs.push({ row: row.value, col: col.value, input });
        tr.append(h(doc, "td", {}, input));
      }
      if (added) {
        const remove = h(doc, "button", { type: "button", class: "kv-grid-remove", "aria-label": `${labels.removeRow}: ${row.label}` }, labels.removeRow);
        remove.addEventListener("click", () => {
          const next: GridAnswer = { ...current() };
          delete next[row.value];
          b.set(Object.keys(next).length ? next : undefined);
        });
        tr.append(h(doc, "td", {}, remove));
      }
      body.append(tr);
    };
    let rendered = "";
    /** (Re)build the rows: the fixed ones, then those the respondent added. */
    const build = (v: AnswerValue | undefined) => {
      const keys = addedKeys(v);
      rendered = keys.join("\n");
      const answers = v && typeof v === "object" && !Array.isArray(v) ? (v as GridAnswer) : {};
      body.replaceChildren();
      cellInputs = [];
      for (const row of q.rows) renderRow(row, false, answers);
      keys.forEach((key, i) => renderRow({ value: key, label: labels.gridRow.replace("{n}", String(i + 1)) }, true, answers));
    };
    build(value);
    table.append(body);
    const wrap = h(doc, "div", { class: "kv-matrix-scroll" }, table);
    /** Show the model's value in the cells (after a reset, a default or a change from outside), except the one being typed in. */
    const syncCells = (v: AnswerValue | undefined) => {
      const answers = v && typeof v === "object" && !Array.isArray(v) ? (v as GridAnswer) : {};
      for (const c of cellInputs) {
        const cell = own(own(answers, c.row), c.col);
        const want = cell === undefined ? "" : String(cell);
        if (c.input.value !== want && doc.activeElement !== c.input) c.input.value = want;
      }
    };
    if (!q.addRows) return { el: wrap, refresh: (s: SurveyState) => syncCells(b.get(s)) };
    const add = h(doc, "button", { type: "button", class: "kv-grid-add" }, q.addRowLabel === undefined ? labels.addRow : textOf(q.addRowLabel));
    add.addEventListener("click", () => {
      const next: GridAnswer = { ...current() };
      if (q.maxRows !== undefined && addedKeys(next).length >= q.maxRows) return;
      let n = 1;
      while (next[`r${n}`] || q.rows.some((r) => r.value === `r${n}`)) n++;
      next[`r${n}`] = {};
      b.set(next);
    });
    wrap.append(add);
    return {
      el: wrap,
      refresh: (s: SurveyState) => {
        const v = b.get(s);
        if (addedKeys(v).join("\n") !== rendered) build(v);
        else syncCells(v);
        add.hidden = q.maxRows !== undefined && addedKeys(v).length >= q.maxRows;
      },
    };
  }



  function renderRanking(q: RankingQuestion, wrap: El, b: Binding) {
    const set = b.set;
    const labelOf = new Map(q.choices.map((c) => [c.value, c.label]));
    const order = (): string[] => {
      const v = b.get(model.snapshot);
      const valid = Array.isArray(v) && v.length === q.choices.length && v.every((x) => typeof x === "string" && labelOf.has(x));
      return valid ? [...(v as string[])] : q.choices.map((c) => c.value);
    };
    // False while the question is read-only or its `enableIf` does not hold: no moving by button or by drag.
    let enabled = true;
    const move = (from: number, to: number) => {
      const next = order();
      if (!enabled || to < 0 || to >= next.length || from === to) return;
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item!);
      set(next);
    };

    wrap.append(h(doc, "p", { class: "kv-ranking-hint" }, labels.rankingHint));
    const list = h(doc, "ol", { class: "kv-ranking" });
    // Screen readers hear where an item went after a move.
    const said = h(doc, "p", { class: "kv-sr-only", "aria-live": "polite" });
    wrap.append(said);
    const keep = h(doc, "button", { type: "button", class: "kv-ranking-keep" }, labels.keepOrder);
    keep.addEventListener("click", () => {
      if (enabled) set(order());
    });
    wrap.append(list, keep);

    let dragFrom = -1;
    let rendered = "";
    // After a keyboard move, focus follows the moved item.
    let focusAfter: { value: string; dir: "up" | "down" } | null = null;

    return (state: SurveyState) => {
      const answered = Array.isArray(b.get(state));
      enabled = b.enabled(state);
      keep.hidden = answered;
      keep.disabled = !enabled;
      const items = order();
      const key = `${answered}:${enabled}:${items.join("\u0000")}`;
      if (key === rendered) return;
      rendered = key;
      list.replaceChildren(
        ...items.map((value, i) => {
          const label = pipeText(labelOf.get(value)!, state.survey, state.logic.answers, { ...pipeOptions, item: b.item?.(state) });
          const up = h(doc, "button", { type: "button", class: "kv-ranking-up", "aria-label": `${labels.moveUp}: ${label}` }, "↑");
          const down = h(doc, "button", { type: "button", class: "kv-ranking-down", "aria-label": `${labels.moveDown}: ${label}` }, "↓");
          up.disabled = !enabled || i === 0;
          down.disabled = !enabled || i === items.length - 1;
          up.addEventListener("click", () => {
            focusAfter = { value, dir: "up" };
            move(i, i - 1);
          });
          down.addEventListener("click", () => {
            focusAfter = { value, dir: "down" };
            move(i, i + 1);
          });
          const li = h(
            doc,
            "li",
            { class: "kv-ranking-item", draggable: String(enabled), "data-value": value },
            h(doc, "span", { class: "kv-ranking-pos" }, `${i + 1}`),
            h(doc, "span", { class: "kv-ranking-label" }, label),
            up,
            down,
          );
          li.addEventListener("dragstart", (e) => {
            dragFrom = i;
            e.dataTransfer?.setData("text/plain", value);
            li.classList.add("kv-dragging");
          });
          li.addEventListener("dragend", () => li.classList.remove("kv-dragging"));
          li.addEventListener("dragover", (e) => e.preventDefault());
          li.addEventListener("drop", (e) => {
            e.preventDefault();
            if (dragFrom >= 0) move(dragFrom, i);
            dragFrom = -1;
          });
          return li;
        }),
      );
      if (focusAfter) {
        const { value, dir } = focusAfter;
        focusAfter = null;
        const label = pipeText(labelOf.get(value)!, state.survey, state.logic.answers, { ...pipeOptions, item: b.item?.(state) });
        said.textContent = labels.rankPosition
          .replace("{item}", label)
          .replace("{n}", String(items.indexOf(value) + 1))
          .replace("{total}", String(items.length));
        const li = [...list.children].find((c) => (c as El).dataset.value === value) as El | undefined;
        const btn = li?.querySelector<HTMLButtonElement>(dir === "up" ? ".kv-ranking-up" : ".kv-ranking-down");
        (btn && !btn.disabled ? btn : li?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
      }
    };
  }

  function renderFile(q: FileQuestion, qid: string, wrap: El, b: Binding) {
    const input = h(doc, "input", { id: qid, type: "file", "aria-labelledby": `${qid}-title` });
    if (q.accept?.length) input.accept = q.accept.join(",");
    input.multiple = q.maxFiles > 1;
    // `capture` opens the camera on a phone.
    if (q.capture) input.setAttribute("capture", q.capture);
    input.addEventListener("change", async () => {
      let files = [...(input.files ?? [])];
      input.value = "";
      if (q.maxImageWidth) files = await Promise.all(files.map((f) => downsizeImage(f, q.maxImageWidth!)));
      if (files.length) void model.addFiles(q.id, files, b.at);
    });
    const status = h(doc, "p", { class: "kv-file-status", role: "status" });
    const list = h(doc, "ul", { class: "kv-files" });
    wrap.append(input, status, list);
    let rendered: unknown = undefined;

    return (state: SurveyState) => {
      const busy = state.uploading.includes(b.key);
      status.textContent = busy ? labels.uploading : "";
      status.hidden = !busy;
      const value = b.get(state);
      const files = Array.isArray(value) ? (value as FileAnswer[]) : [];
      input.disabled = busy || files.length >= q.maxFiles;
      if (value === rendered) return;
      rendered = value;
      list.replaceChildren(
        ...files.map((f, i) => {
          const remove = h(doc, "button", { type: "button", class: "kv-file-remove", "aria-label": `${labels.removeFile}: ${f.name}` }, labels.removeFile);
          remove.addEventListener("click", () => model.removeFile(q.id, i, b.at));
          return h(
            doc,
            "li",
            { class: "kv-file" },
            h(doc, "span", { class: "kv-file-name" }, f.name),
            h(doc, "span", { class: "kv-file-size" }, ` (${formatBytes(f.size)}) `),
            remove,
          );
        }),
      );
    };
  }

  const stopClasses = options.classes ? applyClassMap(root, options.classes) : undefined;
  return {
    model,
    destroy() {
      stopClasses?.();
      stopPage();
      unsubscribe();
      root.removeEventListener("submit", onSubmit);
      root.removeEventListener("keydown", onKeydown);
      clearInterval(clockTimer);
      clearTimeout(redirectTimer);
      root.removeEventListener("change", onChange);
      root.remove();
    },
  };
}

/** One-call embed: create the model and render it into `target`. */
export function mountSurvey(target: El, options: CreateSurveyOptions & RenderOptions): RenderedSurvey {
  const { labels, sanitizeHtml, layout, headingLevel, progressBar, autoAdvance, theme, classes, onRedirect, mode, kiosk, mapAdapter, scanBarcode, geolocation, recorder, ...modelOptions } = options;
  if (mode === "kiosk") return mountKiosk(target, options);
  const render: RenderOptions = { labels, sanitizeHtml, layout, headingLevel, progressBar, autoAdvance, theme, classes, onRedirect, mode, mapAdapter, scanBarcode, geolocation, recorder };
  // Leave unset options out, so the survey's own settings apply.
  for (const k of Object.keys(render) as (keyof RenderOptions)[]) if (render[k] === undefined) delete render[k];
  const view = renderSurvey(target, createSurvey(modelOptions), render);
  // The model is this embed's own, so it goes with it.
  return {
    model: view.model,
    destroy() {
      view.destroy();
      view.model.dispose();
    },
  };
}

/**
 * Kiosk mode (M52): the survey for a device that many people use in turn. Each respondent gets a new model and a
 * new form, so nothing of the one before is left; saved progress is never offered.
 */
function mountKiosk(target: El, options: CreateSurveyOptions & RenderOptions): RenderedSurvey {
  const { kiosk, mode: _mode, resume: _resume, autoSaveProgress: _auto, mapAdapter: _m, scanBarcode: _s, geolocation: _g, recorder: _r, labels: _l, sanitizeHtml: _h, layout: _y, headingLevel: _hl, progressBar: _p, autoAdvance: _a, theme: _t, classes: _c, onRedirect: _o, ...rest } = options;
  const idle = (kiosk?.idleSeconds ?? 90) * 1000;
  const warn = Math.min(kiosk?.warningSeconds ?? 15, kiosk?.idleSeconds ?? 90) * 1000;
  const restartAfter = (kiosk?.restartSeconds ?? 5) * 1000;
  const doc = target.ownerDocument;
  const labels = { ...labelsFor(options.locale), ...options.labels };
  let view: RenderedSurvey | null = null;
  let touched = false;
  let warning: HTMLElement | null = null;
  let warnTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  const wrapper: RenderedSurvey = {
    get model() {
      return view!.model;
    },
    destroy() {
      clearTimers();
      target.removeEventListener("pointerdown", activity);
      target.removeEventListener("keydown", activity);
      target.removeEventListener("input", activity);
      unsubscribe?.();
      warning?.remove();
      view?.destroy();
      // Each form's model is made here, so it goes with the kiosk.
      view?.model.dispose();
    },
  };

  function clearTimers() {
    clearTimeout(warnTimer);
    clearTimeout(idleTimer);
    clearTimeout(restartTimer);
  }
  function hideWarning() {
    warning?.remove();
    warning = null;
  }
  function start() {
    clearTimers();
    hideWarning();
    unsubscribe?.();
    view?.destroy();
    view?.model.dispose();
    touched = false;
    const { locale, labels: given, sanitizeHtml, layout, headingLevel, progressBar, autoAdvance, theme, classes, onRedirect, mapAdapter, scanBarcode, geolocation, recorder } = options;
    const render: RenderOptions = { labels: given, sanitizeHtml, layout, headingLevel, progressBar, autoAdvance, theme, classes, onRedirect, mapAdapter, scanBarcode, geolocation, recorder };
    for (const k of Object.keys(render) as (keyof RenderOptions)[]) if (render[k] === undefined) delete render[k];
    view = renderSurvey(target, createSurvey({ ...rest, locale, answered: false }), render);
    unsubscribe = view.model.subscribe((state) => {
      if (state.status === "completed" || state.status === "closed") {
        clearTimeout(warnTimer);
        clearTimeout(idleTimer);
        hideWarning();
        clearTimeout(restartTimer);
        restartTimer = setTimeout(start, restartAfter);
      }
    });
  }
  function activity() {
    touched = true;
    clearTimeout(warnTimer);
    clearTimeout(idleTimer);
    hideWarning();
    const status = view?.model.snapshot.status;
    if (status === "completed" || status === "closed") return;
    warnTimer = setTimeout(showWarning, Math.max(idle - warn, 0));
    idleTimer = setTimeout(() => {
      if (touched) start();
    }, idle);
  }
  function showWarning() {
    warning = doc.createElement("div");
    warning.className = "kv-kiosk-warning";
    warning.setAttribute("role", "alert");
    const text = doc.createElement("p");
    text.textContent = labels.kioskWarning;
    const keep = doc.createElement("button");
    keep.type = "button";
    keep.textContent = labels.kioskContinue;
    keep.addEventListener("click", activity);
    warning.append(text, keep);
    target.append(warning);
  }

  target.addEventListener("pointerdown", activity);
  target.addEventListener("keydown", activity);
  target.addEventListener("input", activity);
  start();
  return wrapper;
}
