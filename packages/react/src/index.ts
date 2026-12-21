/**
 * React bindings for Kvesto. `useSurvey` gives you the headless model and its
 * state for your own UI; `<Survey>` renders the bundled DOM renderer.
 */
import {
  createSurvey,
  mountSurvey,
  renderSurvey,
  type CreateSurveyOptions,
  type RenderOptions,
  type SurveyModel,
  type SurveyState,
} from "@kvesto/core";
import { createElement, useEffect, useRef, useState, useSyncExternalStore, type HTMLAttributes, type ReactElement } from "react";

export type UseSurveyOptions = CreateSurveyOptions;

/** `options` whose `onComplete` and `onChange` call the latest ones held in `ref`. */
function withLatest(options: CreateSurveyOptions, ref: { current: CreateSurveyOptions }): CreateSurveyOptions {
  return {
    ...options,
    onComplete: (result) => ref.current.onComplete?.(result),
    onChange: (answers, questionId) => ref.current.onChange?.(answers, questionId),
  };
}

/**
 * A survey model and its current state, re-rendering on every change. The
 * model is created once per `survey` value; pass a stable object (state,
 * `useMemo` or a module constant).
 */
export function useSurvey(options: UseSurveyOptions): { model: SurveyModel; state: SurveyState } {
  // The callbacks are read through this ref when they run, so a new `onComplete` or `onChange` is used without a new model.
  const latest = useRef(options);
  latest.current = options;
  const [model, setModel] = useState(() => createSurvey(withLatest(options, latest)));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    // The model being replaced is this hook's own: stop its time limit.
    model.dispose();
    setModel(createSurvey(withLatest(latest.current, latest)));
    // A new survey (or locale) means a new model; other options are read when they are used.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.survey, options.locale]);
  // On unmount, stop the model's time limit. StrictMode runs this cleanup and then the effect again at once, on a
  // model that stays in use, so the dispose waits a tick and the second run cancels it.
  const disposal = useRef<{ model: SurveyModel; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => {
    if (disposal.current?.model === model) clearTimeout(disposal.current.timer);
    return () => {
      disposal.current = { model, timer: setTimeout(() => model.dispose()) };
    };
  }, [model]);
  const state = useSyncExternalStore(
    (onChange) => model.subscribe(() => onChange()),
    () => model.snapshot,
    () => model.snapshot,
  );
  return { model, state };
}

export type SurveyProps = CreateSurveyOptions &
  RenderOptions &
  Omit<HTMLAttributes<HTMLDivElement>, "onChange"> & {
    /** Use this model instead of creating one (for example from `useSurvey`). */
    model?: SurveyModel;
  };

const MODEL_KEY_MAP: Record<keyof CreateSurveyOptions, true> = {
  survey: true, storage: true, onComplete: true, onChange: true, initialAnswers: true, meta: true, seed: true,
  validators: true, functions: true, choiceSources: true, actions: true, onActionError: true, now: true,
  locale: true, resume: true, autoSaveProgress: true, onProgress: true, hidden: true, challenge: true,
  answered: true, hiddenFromUrl: true, completeResponses: true,
};
const RENDER_KEY_MAP: Record<keyof RenderOptions, true> = {
  labels: true, mode: true, mapAdapter: true, scanBarcode: true, geolocation: true, recorder: true,
  kiosk: true, onRedirect: true, sanitizeHtml: true, layout: true, progressBar: true, autoAdvance: true,
  theme: true, classes: true, headingLevel: true,
};
const MODEL_KEYS = Object.keys(MODEL_KEY_MAP) as (keyof CreateSurveyOptions)[];
const RENDER_KEYS = Object.keys(RENDER_KEY_MAP) as (keyof RenderOptions)[];

/** Renders a survey with Kvesto's DOM renderer. Import `@kvesto/core/styles.css` (or your own CSS) for the look. */
export function Survey(props: SurveyProps): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const modelOptions = Object.fromEntries(MODEL_KEYS.filter((k) => k in props).map((k) => [k, props[k]])) as unknown as CreateSurveyOptions;
  const renderOptions = Object.fromEntries(RENDER_KEYS.filter((k) => k in props && props[k] !== undefined).map((k) => [k, props[k]])) as RenderOptions;
  const rest = Object.fromEntries(Object.entries(props).filter(([k]) => k !== "model" && !(MODEL_KEYS as readonly string[]).includes(k) && !(RENDER_KEYS as readonly string[]).includes(k)));
  const latest = useRef({ modelOptions, renderOptions });
  latest.current = { modelOptions, renderOptions };

  useEffect(() => {
    if (!ref.current) return;
    const { modelOptions: m, renderOptions: r } = latest.current;
    const modelWithLatest = () => withLatest(m, { get current() { return latest.current.modelOptions; } });
    // Kiosk mode makes a new model for each respondent, so it needs the options and not one model.
    if (!props.model && r.mode === "kiosk") {
      const kiosk = mountSurvey(ref.current, { ...modelWithLatest(), ...r });
      return () => kiosk.destroy();
    }
    const own = props.model ? null : createSurvey(modelWithLatest());
    const view = renderSurvey(ref.current, props.model ?? own!, r);
    return () => {
      view.destroy();
      // A model passed in is the caller's; one made here goes with the view.
      own?.dispose();
    };
    // Rebuilt when the survey, model, locale, layout or theme changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.model, props.survey, props.locale, props.layout, JSON.stringify(props.theme ?? null), JSON.stringify(props.classes ?? null)]);

  return createElement("div", { ...rest, ref });
}
