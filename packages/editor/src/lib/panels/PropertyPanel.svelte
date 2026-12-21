<script lang="ts">
  import { textOf, withText, type Choice, type Question, type Validator } from "@kvesto/core";
  import type { DocumentState, SurveyDocument } from "../doc/document.js";
  import type { Condition, Trigger } from "@kvesto/core";
  import ChoiceList from "./ChoiceList.svelte";
  import SurveyTargeting from "./property/SurveyTargeting.svelte";
  import SurveyAvailability from "./property/SurveyAvailability.svelte";
  import SurveyScreens from "./property/SurveyScreens.svelte";
  import SurveyQuotas from "./property/SurveyQuotas.svelte";
  import SurveyApprovals from "./property/SurveyApprovals.svelte";
  import SurveyChoiceLists from "./property/SurveyChoiceLists.svelte";
  import SurveyVariables from "./property/SurveyVariables.svelte";
  import MediaFields from "./property/MediaFields.svelte";
  import HotspotFields from "./property/HotspotFields.svelte";
  import GridColumns from "./property/GridColumns.svelte";
  import RepeatFields from "./property/RepeatFields.svelte";
  import QuizFields from "./property/QuizFields.svelte";
  import { labelClass, checkClass, fieldClass, h3Class, h4Class, hintClass, errorClass, nameList, num } from "./property/shared.js";
  import ConditionBuilder from "./ConditionBuilder.svelte";
  import ValidatorList from "./ValidatorList.svelte";
  import TriggerList from "./TriggerList.svelte";
  import { conditionSources, expressionError } from "../doc/conditions.js";
  import type { ApproverCandidate } from "../doc/people.js";
  import { useLabels } from "../labels.js";

  let {
    doc,
    docState: view,
    actions,
    members = [],
    commentCount,
    oncomments,
    capabilities,
  }: {
    /** What the server behind the editor can honour; false disables the matching settings. */
    capabilities?: { challenge?: boolean; mail?: boolean };
    doc: SurveyDocument;
    docState: DocumentState;
    actions?: string[];
    members?: ApproverCandidate[];
    /** Open comments on the selected element; undefined hides the comments link (no comment storage). */
    commentCount?: number;
    oncomments?: () => void;
  } = $props();
  const t = useLabels();

  // Editing works on survey JSON as authored, which may be mid-edit, so fields are read loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Loose = Record<string, any>;

  const found = $derived(view.selected ? doc.find(view.selected) : undefined);
  const el = $derived(found?.element as Loose | undefined);
  /** How many repeating panels the selected element is inside (repeats may be nested two levels). */
  const repeatDepth = $derived(found?.panels.filter((id) => (doc.find(id)?.element as Loose | undefined)?.repeat).length ?? 0);
  let idDraft = $state("");
  let idError = $state("");
  $effect(() => {
    idDraft = view.selected ?? "";
    idError = "";
  });

  // Display text may be translated (an object per locale): fields show and edit the default locale's text.
  const dl = $derived(((view.survey as Loose).defaultLocale ?? "en") as string);
  const tx = (v: unknown) => textOf(v as string | undefined, dl, dl);
  const isLocalized = (v: unknown) =>
    typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
  /** The new value of a text field: keeps the other locales of a translated text. */
  const textValue = (old: unknown, value: unknown) =>
    typeof value === "string" && isLocalized(old) ? withText(old as Record<string, string>, dl, value, dl) : value;
  const set = (key: string, value: unknown) => {
    if (!el) return;
    const next = textValue(el[key], value);
    doc.updateElement(el.id, { [key]: next === "" ? undefined : next }, { mergeKey: `${el.id}.${key}` });
  };
  const setTitle = (value: string) => el && doc.updateElement(el.id, { title: textValue(el.title, value) }, { mergeKey: `${el.id}.title` });
  const choiceTypes = ["single-choice", "multiple-choice", "dropdown"];
  /** Earlier questions whose choices (or rows) another question can carry forward. */
  const carrySources = $derived(
    el && choiceTypes.includes(el.type)
      ? conditionSources(view.survey, { element: el.id }, {}, t).filter(
          (s) => !s.scope && ["single-choice", "multiple-choice", "dropdown", "ranking", "matrix"].includes(s.type),
        )
      : [],
  );
  const setCarry = (patch: Loose | undefined) => el && doc.updateElement(el.id, patch ? { choicesFrom: { ...el.choicesFrom, ...patch } } : { choicesFrom: undefined, choices: sharedChoices(undefined) });
  const listNames = $derived(Object.keys(((view.survey as Loose).choiceLists ?? {}) as Loose));
  /** A copy of a shared list's choices, to edit them on the question alone. */
  const sharedChoices = (name: string | undefined): Choice[] =>
    JSON.parse(JSON.stringify(((view.survey as Loose).choiceLists ?? {})[name ?? ""] ?? [{ value: "option1", label: "Option 1" }]));
  const setOther = (key: string, value: unknown) => {
    if (!el) return;
    const next: Loose = { ...(el.other ?? {}) };
    const v = textValue(next[key], value);
    if (v === undefined || v === "") delete next[key];
    else next[key] = v;
    set("other", next);
  };
  function rename() {
    if (!el || idDraft === el.id) return;
    if (!/^[A-Za-z0-9_-]+$/.test(idDraft)) {
      idError = t("props.idInvalid");
      return;
    }
    if (!doc.updateElement(el.id, { id: idDraft })) idError = t("props.idUsed", { id: idDraft });
  }
  const setCondition = (key: "visibleIf" | "requiredIf" | "enableIf" | "resetIf", c: Condition | undefined, typing: boolean) =>
    el && doc.updateElement(el.id, { [key]: c }, typing ? { mergeKey: `${el.id}.${key}` } : {});
  const setPageCondition = (id: string, c: Condition | undefined, typing: boolean) =>
    doc.updatePage(id, { visibleIf: c }, typing ? { mergeKey: `page.${id}.visibleIf` } : {});
  const setSurvey = (key: string, value: string) => {
    const next = textValue((view.survey as Loose)[key], value);
    doc.updateSurvey({ [key]: next === "" && key !== "title" ? undefined : next }, { mergeKey: `survey.${key}` });
  };
  const setPage = (id: string, key: string, value: string) => {
    const page = view.survey.pages.find((p) => p.id === id) as Loose | undefined;
    const next = textValue(page?.[key], value);
    doc.updatePage(id, { [key]: next === "" ? undefined : next }, { mergeKey: `page.${id}.${key}` });
  };
  /** Choose a mask type (keeping what fits), or change one of its settings. */
  function setMask(type: string, patch: Loose = {}) {
    if (!el) return;
    if (!type) return void set("mask", undefined);
    const base: Loose = el.mask?.type === type ? { ...el.mask } : type === "pattern" ? { pattern: "99-999" } : type === "currency" ? { currency: "EUR" } : {};
    const next: Loose = { ...base, ...patch, type };
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === "") delete next[k];
    set("mask", next);
  }
  function setPhone(text: string) {
    const countries = text.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);
    set("phone", countries.length ? { ...(el?.phone ?? {}), countries } : undefined);
  }
  /** Earlier questions whose answer can be piped into this element's title: `{id}`, or `{$item.id}` in the same repeat item. */
  const pipeSources = $derived(el ? conditionSources(view.survey, { element: el.id }, {}, t) : []);
  function insertAnswer(select: HTMLSelectElement) {
    const source = pipeSources.find((s) => s.id === select.value);
    select.value = "";
    if (!el || !source) return;
    const current = tx(el.title);
    const title = `${current}${current ? " " : ""}{${source.scope ? `$${source.scope}.` : ""}${source.id}}`;
    doc.updateElement(el.id, { title: textValue(el.title, title) });
  }
  const quiz = $derived(((view.survey as Loose).settings?.quiz ?? null) as Loose | null);
  function setQuiz(next: Loose | undefined) {
    const settings: Loose = { ...((view.survey as Loose).settings ?? {}) };
    if (next === undefined) delete settings.quiz;
    else settings.quiz = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
    doc.updateSurvey({ settings: Object.keys(settings).length ? settings : undefined } as Loose, { mergeKey: "survey.quiz" });
  }
  /** Set (or with undefined, remove) one of the survey's settings. */
  function setRedirectHosts(text: string) {
    const hosts = text.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
    setSetting("redirectHosts", hosts.length ? hosts : undefined);
  }
  function setSetting(key: string, value: unknown) {
    // A snapshot: nested settings (antiSpam, quiz) are state proxies, which the document can't clone.
    const settings: Loose = { ...$state.snapshot((view.survey as Loose).settings ?? {}) };
    if (value === undefined) delete settings[key];
    else settings[key] = value;
    doc.updateSurvey({ settings: Object.keys(settings).length ? settings : undefined } as Loose, { mergeKey: `survey.settings.${key}` });
  }
  const surveySettings = $derived(((view.survey as Loose).settings ?? {}) as Loose);
  function setHiddenFields(text: string) {
    doc.updateSurvey({ hiddenFields: nameList(text) } as Loose);
  }
  const inputTypes = ["text", "email", "number", "date", "time", "url", "tel", "phone"];

</script>

<template lang="braceml">
  .kv-props class="kv:grid kv:gap-[0.45rem] kv:[align-content:start]" {
    if !el {
      h3 class={h3Class} '{t("props.survey")}'
      label class={labelClass} {
        span '{t("props.title")}'
        input class={fieldClass} value={tx(view.survey.title)} oninput={(e) => setSurvey("title", e.currentTarget.value)}
      }
      label class={labelClass} {
        span '{t("props.description")}'
        textarea class={fieldClass} rows=2 value={tx(view.survey.description)} oninput={(e) => setSurvey("description", e.currentTarget.value)}
      }
      h3 class={h3Class} '{t("props.pages")}'
      each view.survey.pages as page, pi (page.id) {
        label class={labelClass} {
          span '{page.id}'
          input class={fieldClass} value={tx(page.title)} placeholder={t('props.pageTitle')} oninput={(e) => setPage(page.id, "title", e.currentTarget.value)}
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean((page as Loose).randomize)} aria-label={t('props.shuffleOfPage', { id: page.id })} onchange={(e) => doc.updatePage(page.id, { randomize: e.currentTarget.checked || undefined })}
          span '{t("props.shuffleItsQuestions")}'
        }
        label class={labelClass} {
          span '{t("props.aBGroup")}'
          input class={fieldClass} value={(page as Loose).randomGroup ?? ""} placeholder={t('props.pagesWithThisName')} oninput={(e) => doc.updatePage(page.id, { randomGroup: e.currentTarget.value.trim() || undefined }, { mergeKey: `page.${page.id}.randomGroup` })}
        }
        if pi > 0 {
          .kv-props-logic class="kv:ps-[6.9rem]" {
            ConditionBuilder(
              survey={view.survey}
              owner={{ page: page.id }}
              condition={page.visibleIf as Condition | undefined}
              prefix={t('props.pageShownWhen')}
              addLabel={t('props.showThisPageOnly')}
              onchange={(c, typing) => setPageCondition(page.id, c, typing)}
            )
          }
        }
      }
      h3 class={h3Class} '{t("props.quiz")}'
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(quiz)} onchange={(e) => setQuiz(e.currentTarget.checked ? {} : undefined)}
        span '{t("props.scoreAnswersAQuiz")}'
      }
      if quiz {
        label class={labelClass} {
          span '{t("props.passMark")}'
          input class={fieldClass} type=number min=0 max=100 value={quiz.passMark !== undefined ? Math.round(quiz.passMark * 100) : ""} oninput={(e) => setQuiz({ ...quiz, passMark: num(e.currentTarget.value) === undefined ? undefined : num(e.currentTarget.value)! / 100 })}
        }
        label class={labelClass} {
          span '{t("props.timeLimitS")}'
          input class={fieldClass} type=number min=1 value={quiz.timeLimit ?? ""} oninput={(e) => setQuiz({ ...quiz, timeLimit: num(e.currentTarget.value) })}
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(quiz.showCorrect)} onchange={(e) => setQuiz({ ...quiz, showCorrect: e.currentTarget.checked || undefined })}
          span '{t("props.showCorrectAnswersAfter")}'
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={quiz.releaseScores === "manual"} onchange={(e) => setQuiz({ ...quiz, releaseScores: e.currentTarget.checked ? "manual" : undefined })}
          span '{t("props.releaseScoresByHand")}'
        }
      }
      SurveyTargeting docState={view} setSetting={setSetting}
      SurveyAvailability docState={view} tx={tx} textValue={textValue} setSetting={setSetting} capabilities={capabilities}
      SurveyScreens doc={doc} docState={view} tx={tx} textValue={textValue}
      label class={labelClass} {
        span '{t("props.redirectHosts")}'
        input class={fieldClass} placeholder="example.com, *.partner.org" value={(surveySettings.redirectHosts ?? []).join(", ")} onchange={(e) => setRedirectHosts(e.currentTarget.value)}
      }
      SurveyQuotas doc={doc} docState={view} tx={tx} textValue={textValue}
      h3 class={h3Class} '{t("props.hiddenFields")}'
      p.kv-props-hint class={hintClass} '{t("props.valuesYourSitePasses")}'
      input.kv-props-hidden(
        class={fieldClass}
        aria-label={t('props.hiddenFields')}
        placeholder="source, userId"
        value={((view.survey as Loose).hiddenFields ?? []).join(", ")}
        onchange={(e) => setHiddenFields(e.currentTarget.value)}
      )
      SurveyApprovals docState={view} members={members} setSetting={setSetting}
      SurveyChoiceLists doc={doc} docState={view} dl={dl}
      SurveyVariables doc={doc} docState={view}
      h3 class={h3Class} '{t("props.triggers")}'
      p.kv-props-hint class={hintClass} '{t("props.actionsThatRunWhen")}'
      TriggerList(
        survey={view.survey}
        triggers={((view.survey as Loose).triggers ?? []) as Trigger[]}
        actions={actions}
        onchange={(next, typing) => doc.updateSurvey({ triggers: next } as Loose, typing ? { mergeKey: "survey.triggers" } : {})}
      )
      p.kv-props-hint class={hintClass} '{t("props.selectAQuestionOr")}'
    } else {
      h3 class={h3Class} '{el.type === "panel" ? (el.repeat ? t("props.repeatingPanel") : t("props.panel")) : el.type === "content" ? t("props.content") : el.type === "image" ? t("props.image") : t("props.questionKind", { type: el.type })}'
      if commentCount !== undefined {
        button.kv-props-comments(
          type=button
          class="kv:justify-self-start kv:font-inherit kv:text-[0.8rem] kv:cursor-pointer"
          onclick={() => oncomments?.()}
        ) '{commentCount === 0 ? t("props.comment") : t.plural("props.openComments", commentCount)}'
      }
      label class={labelClass} {
        span '{t("props.id")}'
        input.kv-props-id class={fieldClass} value={idDraft} oninput={(e) => (idDraft = e.currentTarget.value)} onchange={rename}
      }
      if idError {
        p.kv-props-error class={errorClass} '{idError}'
      }
      if el.type === "content" || el.type === "image" {
        if el.type === "content" {
          label class={labelClass} {
            span '{t("props.text")}'
            textarea.kv-props-markdown class={fieldClass} rows=6 value={tx(el.markdown)} oninput={(e) => set("markdown", e.currentTarget.value)}
          }
          p.kv-props-hint class={hintClass} '{t("props.markdownHelp")}'
        } else {
          label class={labelClass} {
            span '{t("props.imageUrl")}'
            input class={fieldClass} value={el.src ?? ""} oninput={(e) => set("src", e.currentTarget.value)}
          }
          label class={labelClass} {
            span '{t("props.altText")}'
            input class={fieldClass} value={tx(el.alt)} placeholder={t('props.describeTheImage')} oninput={(e) => doc.updateElement(el.id, { alt: textValue(el.alt, e.currentTarget.value) }, { mergeKey: `${el.id}.alt` })}
          }
          label class={labelClass} {
            span '{t("props.width")}'
            input class={fieldClass} type=number min=1 value={el.width ?? ""} oninput={(e) => set("width", num(e.currentTarget.value))}
          }
        }
        h4 class={h4Class} '{t("props.logic")}'
        ConditionBuilder(
          survey={view.survey}
          owner={{ element: el.id }}
          condition={el.visibleIf}
          prefix={t('props.shownWhen')}
          addLabel={t('props.showOnlyWhen')}
          onchange={(c, typing) => setCondition("visibleIf", c, typing)}
        )
      } else {
      label class={labelClass} {
        span '{t("props.title")}'
        input class={fieldClass} value={tx(el.title)} oninput={(e) => (el.type === "panel" ? set("title", e.currentTarget.value) : setTitle(e.currentTarget.value))}
      }
      if pipeSources.length {
        select.kv-props-pipe class={fieldClass} aria-label={t('props.insertAnEarlierAnswer')} onchange={(e) => insertAnswer(e.currentTarget)} {
          option value="" '{t("props.insertAnAnswer")}'
          each pipeSources as s (s.id) {
            option value={s.id} '{s.label}{s.scope === "parent" ? " " + t("conditions.itemAround") : s.scope ? " " + t("conditions.sameItem") : ""}'
          }
        }
      }
      label class={labelClass} {
        span '{t("props.description")}'
        textarea class={fieldClass} rows=2 value={tx(el.description)} oninput={(e) => set("description", e.currentTarget.value)}
      }
      h4 class={h4Class} '{t("props.logic")}'
      ConditionBuilder(
        survey={view.survey}
        owner={{ element: el.id }}
        condition={el.visibleIf}
        prefix={t('props.shownWhen')}
        addLabel={t('props.showOnlyWhen')}
        onchange={(c, typing) => setCondition("visibleIf", c, typing)}
      )
      if el.type !== "panel" {
        ConditionBuilder(
          survey={view.survey}
          owner={{ element: el.id }}
          condition={el.requiredIf}
          prefix={t('props.requiredWhen')}
          addLabel={t('props.requireOnlyWhen')}
          onchange={(c, typing) => setCondition("requiredIf", c, typing)}
        )
      }
      if el.type !== "panel" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.required)} onchange={(e) => set("required", e.currentTarget.checked || undefined)}
          span '{t("props.required")}'
        }
      }
      if el.type !== "panel" && el.type !== "computed" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.readOnly)} onchange={(e) => set("readOnly", e.currentTarget.checked || undefined)}
          span '{t("props.readOnly")}'
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.pii)} onchange={(e) => set("pii", e.currentTarget.checked || undefined)}
          span '{t("props.personalDataMaskedFor")}'
        }
        ConditionBuilder(
          survey={view.survey}
          owner={{ element: el.id }}
          condition={el.enableIf}
          prefix={t('props.editableWhen')}
          addLabel={t('props.editableOnlyWhen')}
          onchange={(c, typing) => setCondition("enableIf", c, typing)}
        )
        ConditionBuilder(
          survey={view.survey}
          owner={{ element: el.id }}
          condition={el.resetIf}
          prefix={t('props.answerClearedWhen')}
          addLabel={t('props.clearTheAnswerWhen')}
          onchange={(c, typing) => setCondition("resetIf", c, typing)}
        )
        label class={labelClass} {
          span '{t("props.defaultExpression")}'
          input.kv-props-expr class={fieldClass} spellcheck=false value={el.defaultExpr ?? ""} placeholder={"e.g. {price} * 2"} oninput={(e) => set("defaultExpr", e.currentTarget.value)}
        }
        if el.defaultExpr && expressionError(el.defaultExpr, t) {
          p.kv-props-error class={errorClass} '{expressionError(el.defaultExpr, t)}'
        }
      }
      if el.type === "computed" {
        label class={labelClass} {
          span '{t("props.expression")}'
          input.kv-props-expr class={fieldClass} spellcheck=false value={el.expr ?? ""} oninput={(e) => set("expr", e.currentTarget.value)}
        }
        if expressionError(el.expr ?? "", t) {
          p.kv-props-error class={errorClass} '{expressionError(el.expr ?? "", t)}'
        }
        label class={labelClass} {
          span '{t("props.decimals")}'
          input class={fieldClass} type=number min=0 max=10 value={el.decimals ?? ""} oninput={(e) => set("decimals", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.prefix")}'
          input class={fieldClass} value={tx(el.prefix)} oninput={(e) => set("prefix", e.currentTarget.value)}
        }
        label class={labelClass} {
          span '{t("props.suffix")}'
          input class={fieldClass} value={tx(el.suffix)} oninput={(e) => set("suffix", e.currentTarget.value)}
        }
      }

      if el.type === "text" {
        label class={labelClass} {
          span '{t("props.inputType")}'
          select class={fieldClass} value={el.inputType ?? "text"} onchange={(e) => set("inputType", e.currentTarget.value === "text" ? undefined : e.currentTarget.value)} {
            each inputTypes as inputType (inputType) {
              option value={inputType} '{inputType}'
            }
          }
        }
      }
      if el.type === "text" && (el.inputType === undefined || el.inputType === "text") {
        label class={labelClass} {
          span '{t("props.mask")}'
          select class={fieldClass} value={el.mask?.type ?? ""} onchange={(e) => setMask(e.currentTarget.value)} {
            option value="" '{t("props.none")}'
            option value=pattern '{t("props.pattern99999")}'
            option value=number '{t("props.number")}'
            option value=currency '{t("props.amount")}'
          }
        }
        if el.mask?.type === "pattern" {
          label class={labelClass} {
            span '{t("props.pattern")}'
            input class={fieldClass} value={el.mask.pattern} placeholder="99-999" oninput={(e) => setMask("pattern", { pattern: e.currentTarget.value })}
          }
          p.kv-props-hint class={hintClass} '{t("props.9IsADigit")}'
        }
        if el.mask?.type === "currency" {
          label class={labelClass} {
            span '{t("props.currency")}'
            input class={fieldClass} value={el.mask.currency} placeholder="EUR" oninput={(e) => setMask("currency", { currency: e.currentTarget.value.toUpperCase() })}
          }
        }
        if el.mask?.type === "number" || el.mask?.type === "currency" {
          label class={labelClass} {
            span '{t("props.decimals")}'
            input class={fieldClass} type=number min=0 max=6 value={el.mask.decimals ?? ""} placeholder={el.mask.type === "currency" ? "2" : "0"} oninput={(e) => setMask(el.mask.type, { decimals: num(e.currentTarget.value) })}
          }
        }
      }
      if el.type === "text" && el.inputType === "phone" {
        label class={labelClass} {
          span '{t("props.countries")}'
          input class={fieldClass} value={(el.phone?.countries ?? []).join(", ")} placeholder={t('props.bgDeGbEmpty')} onchange={(e) => setPhone(e.currentTarget.value)}
        }
      }
      if el.type === "text" || el.type === "comment" {
        label class={labelClass} {
          span '{t("props.placeholder")}'
          input class={fieldClass} value={tx(el.placeholder)} oninput={(e) => set("placeholder", e.currentTarget.value)}
        }
      }
      if el.type === "comment" {
        label class={labelClass} {
          span '{t("props.rows")}'
          input class={fieldClass} type=number min=1 value={el.rows ?? ""} oninput={(e) => set("rows", num(e.currentTarget.value))}
        }
      }
      if el.type === "rating" {
        label class={labelClass} {
          span '{t("props.min")}'
          input class={fieldClass} type=number value={el.min ?? 1} oninput={(e) => set("min", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.max")}'
          input class={fieldClass} type=number value={el.max ?? 5} oninput={(e) => set("max", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.score")}'
          select class={fieldClass} value={el.metric ?? ""} onchange={(e) => set("metric", e.currentTarget.value || undefined)} {
            option value="" '{t("props.none")}'
            option value=nps '{t("props.nps0To10")}'
            option value=csat '{t("props.csat1To5")}'
            option value=ces '{t("props.ces1To7")}'
            option value=likert '{t("props.likertAgreement")}'
          }
        }
        label class={labelClass} {
          span '{t("props.lowEnd")}'
          input class={fieldClass} value={tx(el.lowLabel)} oninput={(e) => set("lowLabel", e.currentTarget.value || undefined)}
        }
        label class={labelClass} {
          span '{t("props.highEnd")}'
          input class={fieldClass} value={tx(el.highLabel)} oninput={(e) => set("highLabel", e.currentTarget.value || undefined)}
        }
      }
      if el.type === "boolean" {
        label class={labelClass} {
          span '{t("props.yesLabel")}'
          input class={fieldClass} value={tx(el.labelTrue)} placeholder={t('props.yes')} oninput={(e) => set("labelTrue", e.currentTarget.value)}
        }
        label class={labelClass} {
          span '{t("props.noLabel")}'
          input class={fieldClass} value={tx(el.labelFalse)} placeholder={t('props.no')} oninput={(e) => set("labelFalse", e.currentTarget.value)}
        }
      }
      if "choices" in el && el.type !== "grid" {
        h4 class={h4Class} '{t("props.choices")}'
        if choiceTypes.includes(el.type) && el.choicesFrom && el.choicesFrom.source !== undefined {
          label class={labelClass} {
            span '{t("props.sourceName")}'
            input class={fieldClass} value={el.choicesFrom.source} onchange={(e) => setCarry({ source: e.currentTarget.value })}
          }
          label class={labelClass} {
            span '{t("props.dependsOnIds")}'
            input class={fieldClass} value={(el.choicesFrom.dependsOn ?? []).join(', ')} placeholder="country" onchange={(e) => setCarry({ dependsOn: e.currentTarget.value.split(',').map((x) => x.trim()).filter(Boolean) })}
          }
          button type=button class={fieldClass} onclick={() => setCarry(undefined)} '{t("props.writeTheChoicesHere")}'
        } else if choiceTypes.includes(el.type) && el.choicesFrom {
          label class={labelClass} {
            span '{t("props.carryFrom")}'
            select class={fieldClass} value={el.choicesFrom.question} onchange={(e) => setCarry({ question: e.currentTarget.value })} {
              each carrySources as s (s.id) {
                option value={s.id} '{s.label}'
              }
            }
          }
          label class={labelClass} {
            span '{t("props.offer")}'
            select class={fieldClass} value={el.choicesFrom.filter ?? "selected"} onchange={(e) => setCarry({ filter: e.currentTarget.value })} {
              option value=selected '{t("props.whatWasSelected")}'
              option value=unselected '{t("props.whatWasNotSelected")}'
              option value=all '{t("props.everything")}'
            }
          }
          button type=button class={fieldClass} onclick={() => setCarry(undefined)} '{t("props.writeTheChoicesHere")}'
        } else if !Array.isArray(el.choices) {
          label class={labelClass} {
            span '{t("props.sharedList")}'
            select class={fieldClass} value={el.choices?.list ?? ""} onchange={(e) => set("choices", { list: e.currentTarget.value })} {
              each listNames as name (name) {
                option value={name} '{name}'
              }
            }
          }
          button type=button class={fieldClass} onclick={() => set("choices", sharedChoices(el.choices?.list))} '{t("props.writeTheChoicesHere")}'
        } else {
          ChoiceList(
            defaultLocale={dl}
            items={el.choices as Choice[]}
            min={el.type === "ranking" || el.type === "constant-sum" ? 2 : el.type === "maxdiff" ? 3 : 1}
            images={el.type === "image-choice"}
            exclusive={el.type === "multiple-choice"}
            pinned={Boolean(el.choicesOrder)}
            scores={choiceTypes.includes(el.type) && Boolean(surveySettings.quiz)}
            survey={choiceTypes.includes(el.type) ? view.survey : undefined}
            owner={choiceTypes.includes(el.type) ? { element: el.id } : undefined}
            onchange={(items) => set("choices", items)}
          )
          if carrySources.length {
            button type=button class={fieldClass} onclick={() => doc.updateElement(el.id, { choicesFrom: { question: carrySources.at(-1)!.id, filter: "selected" }, choices: [] })} '{t("props.takeTheChoicesFrom")}'
          }
          if choiceTypes.includes(el.type) {
            button type=button class={fieldClass} onclick={() => doc.updateElement(el.id, { choicesFrom: { source: 'choices' }, choices: [] })} '{t("props.askTheHostFor")}'
          }
          if listNames.length && choiceTypes.includes(el.type) {
            button type=button class={fieldClass} onclick={() => set("choices", { list: listNames[0] })} '{t("props.useASharedList")}'
          }
        }
      }
      if choiceTypes.includes(el.type) {
        label class={labelClass} {
          span '{t("props.order")}'
          select class={fieldClass} value={el.choicesOrder ?? ""} onchange={(e) => set("choicesOrder", e.currentTarget.value || undefined)} {
            option value="" '{t("props.asWritten")}'
            option value=random '{t("props.randomForEachRespondent")}'
            option value=asc '{t("props.aToZ")}'
            option value=desc '{t("props.zToA")}'
          }
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.other)} onchange={(e) => set("other", e.currentTarget.checked ? {} : undefined)}
          span '{t("props.offerOtherWithA")}'
        }
        if el.other {
          label class={labelClass} {
            span '{t("props.otherLabel")}'
            input class={fieldClass} value={tx(el.other.label)} placeholder={t('props.other')} oninput={(e) => setOther("label", e.currentTarget.value)}
          }
          label.kv-props-check class={checkClass} {
            input type=checkbox checked={Boolean(el.other.required)} onchange={(e) => setOther("required", e.currentTarget.checked || undefined)}
            span '{t("props.theTextIsRequired")}'
          }
        }
      }
      if el.type === "multiple-choice" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.selectAll)} onchange={(e) => set("selectAll", e.currentTarget.checked || undefined)}
          span '{t("props.offerSelectAll")}'
        }
      }
      if el.type === "single-choice" || el.type === "multiple-choice" {
        label class={labelClass} {
          span '{t("props.columns")}'
          input class={fieldClass} type=number min=1 max=6 value={el.columns ?? ""} oninput={(e) => set("columns", num(e.currentTarget.value))}
        }
      }
      if el.type === "dropdown" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.searchable)} onchange={(e) => set("searchable", e.currentTarget.checked || undefined)}
          span '{t("props.searchable")}'
        }
      }
      if el.type === "image-choice" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.multiple)} onchange={(e) => set("multiple", e.currentTarget.checked || undefined)}
          span '{t("props.severalPictures")}'
        }
      }
      if el.type === "tags" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.allowCustom)} onchange={(e) => set("allowCustom", e.currentTarget.checked || undefined)}
          span '{t("props.allowOwnEntries")}'
        }
        label class={labelClass} {
          span '{t("props.mostEntries")}'
          input class={fieldClass} type=number min=1 value={el.maxTags ?? ""} oninput={(e) => set("maxTags", num(e.currentTarget.value))}
        }
      }
      if el.type === "multi-text" {
        h4 class={h4Class} '{t("props.fields")}'
        ChoiceList defaultLocale={dl} items={el.items as Choice[]} noun="field" onchange={(items) => set("items", items)}
      }
      if el.type === "constant-sum" {
        label class={labelClass} {
          span '{t("props.totalToShare")}'
          input.kv-props-total class={fieldClass} type=number min=1 value={el.total ?? 100} oninput={(e) => set("total", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.unit")}'
          input class={fieldClass} value={tx(el.unit)} placeholder="%" oninput={(e) => set("unit", e.currentTarget.value)}
        }
      }
      if el.type === "maxdiff" {
        label class={labelClass} {
          span '{t("props.sets")}'
          input.kv-props-sets class={fieldClass} type=number min=1 max=30 value={el.sets ?? 8} oninput={(e) => set("sets", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.optionsInEachSet")}'
          input.kv-props-per-set class={fieldClass} type=number min=3 max=7 value={el.perSet ?? 4} oninput={(e) => set("perSet", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.bestLabel")}'
          input class={fieldClass} value={tx(el.bestLabel)} placeholder={t('props.best')} oninput={(e) => set("bestLabel", e.currentTarget.value || undefined)}
        }
        label class={labelClass} {
          span '{t("props.worstLabel")}'
          input class={fieldClass} value={tx(el.worstLabel)} placeholder={t('props.worst')} oninput={(e) => set("worstLabel", e.currentTarget.value || undefined)}
        }
      }
      if el.type === "card-sort" {
        h4 class={h4Class} '{t("props.cards")}'
        ChoiceList defaultLocale={dl} items={el.cards as Choice[]} min={2} noun="card" onchange={(items) => set("cards", items)}
        h4 class={h4Class} '{t("props.groups")}'
        ChoiceList defaultLocale={dl} items={el.groups as Choice[]} min={2} noun="group" onchange={(items) => set("groups", items)}
      }
      HotspotFields el={el} set={set} tx={tx} textValue={textValue}
      if el.type === "slider" {
        label class={labelClass} {
          span '{t("props.min")}'
          input class={fieldClass} type=number value={el.min ?? 0} oninput={(e) => set("min", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.max")}'
          input class={fieldClass} type=number value={el.max ?? 100} oninput={(e) => set("max", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.step")}'
          input class={fieldClass} type=number min=0 value={el.step ?? 1} oninput={(e) => set("step", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span '{t("props.unit")}'
          input class={fieldClass} value={tx(el.unit)} placeholder="%" oninput={(e) => set("unit", e.currentTarget.value)}
        }
      }
      if el.type === "matrix" || el.type === "grid" {
        h4 class={h4Class} '{t("props.rows")}'
        ChoiceList defaultLocale={dl} items={(el.rows ?? []) as Choice[]} noun="row" survey={el.type === "matrix" ? view.survey : undefined} owner={el.type === "matrix" ? { element: el.id } : undefined} onchange={(items) => set("rows", items.length ? items : undefined)}
      }
      if el.type === "grid" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.addRows)} onchange={(e) => set("addRows", e.currentTarget.checked || undefined)}
          span '{t("props.respondentsAddRows")}'
        }
        if el.addRows {
          label class={labelClass} {
            span '{t("props.minRows")}'
            input class={fieldClass} type=number min=0 value={el.minRows ?? ""} oninput={(e) => set("minRows", num(e.currentTarget.value))}
          }
          label class={labelClass} {
            span '{t("props.maxRows")}'
            input class={fieldClass} type=number min=1 value={el.maxRows ?? ""} oninput={(e) => set("maxRows", num(e.currentTarget.value))}
          }
        }
      }
      if el.type === "matrix" {
        h4 class={h4Class} '{t("props.columns")}'
        ChoiceList defaultLocale={dl} items={el.columns as Choice[]} noun="column" survey={view.survey} owner={{ element: el.id }} onchange={(items) => set("columns", items)}
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.multiple)} onchange={(e) => set("multiple", e.currentTarget.checked || undefined)}
          span '{t("props.severalAnswersPerRow")}'
        }
      }
      GridColumns el={el} set={set} tx={tx} textValue={textValue} dl={dl}
      MediaFields el={el} set={set}
      if el.type === "panel" {
        RepeatFields el={el} set={set} tx={tx} textValue={textValue} repeatDepth={repeatDepth}
      }
      if quiz && el.type !== "panel" && el.type !== "computed" {
        QuizFields el={el} set={set} tx={tx} textValue={textValue}
      }
      if el.type !== "panel" {
        h4 class={h4Class} '{t("props.rules")}'
        ValidatorList defaultLocale={dl} question={el as Question} items={(el.validators ?? []) as Validator[]} onchange={(items) => set("validators", items)}
      }
      }
    }
  }
</template>
