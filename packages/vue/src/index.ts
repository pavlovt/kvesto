/**
 * Vue bindings for Kvesto. `useSurvey` gives you the headless model and a
 * reactive state for your own UI; `<Survey>` renders the bundled DOM renderer.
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
import { defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, watch, type PropType, type ShallowRef } from "vue";

/** A survey model and its state as a shallow ref that updates on every change. Unsubscribes when the component unmounts. */
export function useSurvey(options: CreateSurveyOptions): { model: SurveyModel; state: ShallowRef<SurveyState> } {
  const model = createSurvey(options);
  const state = shallowRef(model.snapshot);
  const stop = model.subscribe((s) => (state.value = s));
  onBeforeUnmount(() => {
    stop();
    model.dispose();
  });
  return { model, state };
}

/** Renders a survey with Kvesto's DOM renderer. Emits `complete` and `change`. */
export const Survey = defineComponent({
  name: "KvestoSurvey",
  props: {
    survey: { type: null as unknown as PropType<unknown>, required: false },
    /** Use this model instead of creating one. */
    model: { type: Object as PropType<SurveyModel>, required: false },
    /** Any other `createSurvey` options (storage, locale, hidden, functions, …). */
    options: { type: Object as PropType<Omit<CreateSurveyOptions, "survey">>, default: () => ({}) },
    /** Render options (theme, layout, labels, …). */
    render: { type: Object as PropType<RenderOptions>, default: () => ({}) },
  },
  emits: ["complete", "change"],
  setup(props, { emit }) {
    const el = ref<HTMLDivElement>();
    let view: RenderedSurvey | null = null;
    /** The model made here (not one passed in), which goes with its view. */
    let own: SurveyModel | null = null;
    const unmount = () => {
      view?.destroy();
      own?.dispose();
      view = own = null;
    };
    const mount = () => {
      unmount();
      if (!el.value || (!props.model && props.survey === undefined)) return;
      const modelOptions: CreateSurveyOptions = {
        ...props.options,
        survey: props.survey,
        onComplete: (result) => {
          emit("complete", result);
          return props.options.onComplete?.(result);
        },
        onChange: (answers, questionId) => {
          emit("change", answers, questionId);
          props.options.onChange?.(answers, questionId);
        },
      };
      // Kiosk mode makes a new model for each respondent, so it needs the options and not one model; it disposes them.
      if (!props.model && props.render.mode === "kiosk") {
        view = mountSurvey(el.value, { ...modelOptions, ...props.render });
        return;
      }
      const model = props.model ?? createSurvey(modelOptions);
      if (!props.model) own = model;
      view = renderSurvey(el.value, model, props.render);
    };
    onMounted(mount);
    // Watch the values, not the objects: a new inline `options` or `render` object with the same values keeps the form.
    watch([() => props.survey, () => props.model, () => props.options.locale, () => props.render.layout, () => props.render.mode, () => JSON.stringify(props.render.theme ?? null), () => JSON.stringify(props.render.classes ?? null)], mount);
    onBeforeUnmount(unmount);
    return () => h("div", { ref: el });
  },
});
