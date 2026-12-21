/**
 * Svelte bindings for Kvesto. `survey` is an action that renders the bundled DOM renderer into an element;
 * `surveyStore` gives the headless model and its state as a store for your own UI. Both work in Svelte 4 and 5, and
 * neither needs a build step: they are plain functions.
 */
import {
  createSurvey,
  mountSurvey,
  renderSurvey,
  type CreateSurveyOptions,
  type RenderedSurvey,
  type RenderOptions,
  type SurveyModel,
  type SurveyState,
} from "@kvesto/core";

export interface SurveyActionParams {
  /** The survey (JSON or an object). Needed unless `model` is given. */
  survey?: unknown;
  /** Use this model instead of creating one. */
  model?: SurveyModel;
  /** Any other `createSurvey` options (storage, locale, hidden, functions, …). */
  options?: Omit<CreateSurveyOptions, "survey">;
  /** Render options (theme, layout, labels, classes, …). */
  render?: RenderOptions;
  /** Called with the completed response. */
  oncomplete?: (result: unknown) => void;
  /** Called after each answer change. */
  onchange?: (answers: Record<string, unknown>, questionId?: string) => void;
}

/**
 * `<div use:survey={{ survey, render: { theme: "auto" }, oncomplete: save }}></div>`. The survey is rendered again when
 * `survey`, `model`, the locale, the theme or the layout change, and stopped when the element goes away.
 */
export function survey(node: HTMLElement, params: SurveyActionParams) {
  let view: RenderedSurvey | null = null;
  let own: SurveyModel | null = null;
  let current = params;
  const unmount = () => {
    view?.destroy();
    own?.dispose();
    view = own = null;
  };
  const mount = () => {
    unmount();
    if (!current.model && current.survey === undefined) return;
    const modelOptions: CreateSurveyOptions = {
      ...current.options,
      survey: current.survey,
      // Read `current` when called, so the callbacks of the latest update are the ones that run.
      onComplete: (result) => {
        current.oncomplete?.(result);
        return current.options?.onComplete?.(result);
      },
      onChange: (answers, questionId) => {
        current.onchange?.(answers as Record<string, unknown>, questionId);
        current.options?.onChange?.(answers, questionId);
      },
    };
    // Kiosk mode makes a new model for each respondent, so it needs the options and not one model; it disposes them.
    if (!current.model && current.render?.mode === "kiosk") {
      view = mountSurvey(node, { ...modelOptions, ...current.render });
      return;
    }
    const model = current.model ?? createSurvey(modelOptions);
    if (!current.model) own = model;
    view = renderSurvey(node, model, current.render ?? {});
  };
  // `theme` and `classes` are compared by value: an inline object with the same content keeps the form and its answers.
  const key = (p: SurveyActionParams) => [p.survey, p.model, p.options?.locale, p.render?.layout, p.render?.mode, JSON.stringify(p.render?.theme ?? null), JSON.stringify(p.render?.classes ?? null)];
  mount();
  return {
    update(next: SurveyActionParams) {
      const before = key(current);
      const after = key(next);
      const changed = before.some((v, i) => v !== after[i]);
      current = next;
      if (changed) mount();
    },
    destroy: unmount,
  };
}

/** A Svelte store of the survey's state, with the model next to it. Call `destroy()` when the component goes away. */
export function surveyStore(options: CreateSurveyOptions): {
  model: SurveyModel;
  subscribe(run: (state: SurveyState) => void): () => void;
  destroy(): void;
} {
  const model = createSurvey(options);
  return {
    model,
    subscribe: (run) => model.subscribe(run),
    destroy: () => model.dispose(),
  };
}
