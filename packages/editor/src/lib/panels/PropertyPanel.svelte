<script lang="ts">
  import { gridCellQuestion, textOf, withText, type Choice, type GridColumn, type Question, type Validator } from "@kvesto/core";
  import type { DocumentState, SurveyDocument } from "../doc/document.js";
  import type { Condition, Trigger } from "@kvesto/core";
  import ChoiceList from "./ChoiceList.svelte";
  import ConditionBuilder from "./ConditionBuilder.svelte";
  import ValidatorList from "./ValidatorList.svelte";
  import TriggerList from "./TriggerList.svelte";
  import { comparisonFor, conditionSources, expressionError } from "../doc/conditions.js";
  import type { ApproverCandidate } from "../doc/people.js";

  let {
    doc,
    docState: view,
    actions,
    members = [],
    commentCount,
    oncomments,
  }: {
    doc: SurveyDocument;
    docState: DocumentState;
    actions?: string[];
    members?: ApproverCandidate[];
    /** Open comments on the selected element; undefined hides the comments link (no comment storage). */
    commentCount?: number;
    oncomments?: () => void;
  } = $props();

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
      ? conditionSources(view.survey, { element: el.id }).filter(
          (s) => !s.scope && ["single-choice", "multiple-choice", "dropdown", "ranking", "matrix"].includes(s.type),
        )
      : [],
  );
  const setCarry = (patch: Loose | undefined) => el && doc.updateElement(el.id, patch ? { choicesFrom: { ...el.choicesFrom, ...patch } } : { choicesFrom: undefined, choices: sharedChoices(undefined) });
  /** Email questions outside repeating panels: where the autoresponder can write to. */
  const emailQuestions = $derived.by(() => {
    const out: { id: string; title: string }[] = [];
    const walk = (els: Loose[]) => {
      for (const e of els) {
        if (e.type === "panel") {
          if (!e.repeat) walk(e.elements);
        } else if (e.type === "text" && e.inputType === "email") out.push({ id: e.id, title: tx(e.title) || e.id });
      }
    };
    for (const page of (view.survey as Loose).pages) walk(page.elements);
    return out;
  });
  const notifyTo = () => ((surveySettings.notify?.to ?? []) as string[]).join(", ");
  const setNotify = (patch: Loose) => {
    const next = { ...$state.snapshot(surveySettings.notify ?? {}), ...patch };
    setSetting("notify", next.to?.length ? next : undefined);
  };
  const setAuto = (patch: Loose | undefined) => {
    if (!patch) return setSetting("autoresponder", undefined);
    const next = { ...$state.snapshot(surveySettings.autoresponder ?? { message: "Thank you for your response." }), ...patch };
    for (const k of Object.keys(next)) if (next[k] === "" || next[k] === undefined) delete next[k];
    setSetting("autoresponder", next);
  };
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
  const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
  function rename() {
    if (!el || idDraft === el.id) return;
    if (!/^[A-Za-z0-9_-]+$/.test(idDraft)) {
      idError = "Use letters, digits, - or _.";
      return;
    }
    if (!doc.updateElement(el.id, { id: idDraft })) idError = `"${idDraft}" is already used.`;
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
  const setRepeat = (key: string, value: unknown) => {
    if (!el) return;
    const next: Loose = { ...(el.repeat ?? {}) };
    const v = textValue(next[key], value);
    if (v === undefined || v === "") delete next[key];
    else next[key] = v;
    set("repeat", next);
  };
  const editColumn = (i: number, patch: Loose) => {
    if (!el) return;
    const columns = (el.columns as Loose[]).map((c, j) => {
      if (j !== i) return c;
      const out: Loose = { ...c };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === "" || v === false) delete out[k];
        else out[k] = v;
      }
      if (out.cellType === "dropdown" && !out.choices) out.choices = [{ value: "a", label: "Option A" }];
      if (out.cellType !== "dropdown") delete out.choices;
      return out;
    });
    set("columns", columns);
  };
  const editRegion = (i: number, patch: Loose) => {
    if (!el) return;
    set("regions", (el.regions as Loose[]).map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  function addRegion() {
    if (!el) return;
    const regions = el.regions as Loose[];
    set("regions", [...regions, { shape: "rect", value: `area${regions.length + 1}`, label: `Area ${regions.length + 1}`, x: 10, y: 10, width: 20, height: 20 }]);
  }
  /** Changing a region's shape swaps the fields that go with it. */
  function setShape(i: number, shape: string) {
    if (!el) return;
    const r = (el.regions as Loose[])[i]!;
    const base = { value: r.value, label: r.label, x: r.x, y: r.y };
    set("regions", (el.regions as Loose[]).map((x, j) => (j === i ? (shape === "circle" ? { shape, ...base, radius: 10 } : { shape, ...base, width: 20, height: 20 }) : x)));
  }
  function addColumn() {
    if (!el) return;
    const cols = el.columns as Loose[];
    set("columns", [...cols, { value: `col${cols.length + 1}`, label: `Column ${cols.length + 1}`, cellType: "text" }]);
  }
  /** Earlier questions whose answer can be piped into this element's title: `{id}`, or `{$item.id}` in the same repeat item. */
  const pipeSources = $derived(el ? conditionSources(view.survey, { element: el.id }) : []);
  function insertAnswer(select: HTMLSelectElement) {
    const source = pipeSources.find((s) => s.id === select.value);
    select.value = "";
    if (!el || !source) return;
    const title = `${el.title ?? ""}${el.title ? " " : ""}{${source.scope ? `$${source.scope}.` : ""}${source.id}}`;
    doc.updateElement(el.id, { title });
  }
  const quiz = $derived(((view.survey as Loose).settings?.quiz ?? null) as Loose | null);
  function setQuiz(next: Loose | undefined) {
    const settings: Loose = { ...((view.survey as Loose).settings ?? {}) };
    if (next === undefined) delete settings.quiz;
    else settings.quiz = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
    doc.updateSurvey({ settings: Object.keys(settings).length ? settings : undefined } as Loose, { mergeKey: "survey.quiz" });
  }
  /** Set (or with undefined, remove) one of the survey's settings. */
  const startScreen = $derived(((view.survey as Loose).startScreen ?? null) as Loose | null);
  const endScreens = $derived((((view.survey as Loose).endScreens ?? []) as Loose[]));
  function setStart(patch: Loose | undefined) {
    const next: Loose | undefined = patch ? { ...(startScreen ?? {}), ...patch } : undefined;
    if (next) for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === "") delete next[k];
    doc.updateSurvey({ startScreen: next } as Loose, { mergeKey: "survey.startScreen" });
  }
  function setEnds(next: Loose[]) {
    doc.updateSurvey({ endScreens: next.length ? next : undefined } as Loose, { mergeKey: "survey.endScreens" });
  }
  function editEnd(i: number, patch: Loose) {
    setEnds(
      endScreens.map((e, j) => {
        if (j !== i) return e;
        const out: Loose = { ...e, ...patch };
        for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === "") delete out[k];
        return out;
      }),
    );
  }
  function addEnd() {
    let n = endScreens.length + 1;
    while (endScreens.some((e) => e.id === `end${n}`)) n++;
    setEnds([...endScreens, { id: `end${n}`, title: "Thank you" }]);
  }
  const quotas = $derived((((view.survey as Loose).quotas ?? []) as Loose[]));
  // Documents can't clone state proxies, so edits start from a plain copy.
  const surveyPages = $derived((((view.survey as Loose).pages ?? []) as Loose[]));
  function setQuotas(next: Loose[]) {
    doc.updateSurvey({ quotas: next.length ? next : undefined } as Loose, { mergeKey: "survey.quotas" });
  }
  function editQuota(i: number, patch: Loose) {
    setQuotas(
      $state.snapshot(quotas).map((q: Loose, j: number) => {
        if (j !== i) return q;
        const out: Loose = { ...q, ...patch };
        for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === "") delete out[k];
        // A page only belongs to skipToPage, and that action needs one.
        if (out.action === "end") delete out.page;
        else if (out.action === "skipToPage" && !out.page) out.page = surveyPages.at(-1)?.id;
        return out;
      }),
    );
  }
  function addQuota() {
    // `when` is required, so a new quota starts on the last question's default comparison.
    const source = conditionSources(view.survey, { survey: true }).at(-1);
    if (!source) return;
    let n = quotas.length + 1;
    while (quotas.some((q) => q.id === `quota${n}`)) n++;
    setQuotas([...$state.snapshot(quotas), { id: `quota${n}`, name: `Quota ${n}`, when: comparisonFor(source), limit: 100, action: "end" }]);
  }
  const quotaSources = $derived(conditionSources(view.survey, { survey: true }).length);
  type Step = { name: string; approvers: string[]; when?: Condition };
  /** How a member is written into a step: by email when they have one (the people mailed are the email addresses), else by id. */
  const approverOf = (m: ApproverCandidate) => m.email || m.id;
  const isMember = (who: string) => members.some((m) => [m.id, m.email].some((x) => x && x.toLowerCase() === who.toLowerCase()));
  const picked = (step: Step, m: ApproverCandidate) => step.approvers.some((a) => [m.id, m.email].some((x) => x && x.toLowerCase() === a.toLowerCase()));
  let newApprover = $state("");
  const setWorkflow = (next: Step[]) => setSetting("workflow", next.length ? $state.snapshot(next) : undefined);
  function editStep(i: number, patch: Partial<Step>) {
    setWorkflow(
      $state.snapshot(workflow).map((s, j) => {
        if (j !== i) return s;
        const out: Record<string, unknown> = { ...s, ...patch };
        for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
        return out as Step;
      }),
    );
  }
  function toggleApprover(i: number, m: ApproverCandidate, on: boolean) {
    const step = workflow[i]!;
    const rest = step.approvers.filter((a) => ![m.id, m.email].some((x) => x && x.toLowerCase() === a.toLowerCase()));
    const next = on ? [...rest, approverOf(m)] : rest;
    // A step needs someone to decide it.
    if (next.length) editStep(i, { approvers: next });
  }
  /** The approvers who are not members, as typed: emails or user ids separated by commas. */
  function setOtherApprovers(i: number, text: string) {
    const step = workflow[i]!;
    const others = [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];
    const next = [...step.approvers.filter(isMember), ...others];
    if (next.length) editStep(i, { approvers: next });
  }
  function addStep() {
    const who = newApprover.trim();
    if (!who || workflow.length >= 10) return;
    setWorkflow([...$state.snapshot(workflow), { name: `Step ${workflow.length + 1}`, approvers: [who] }]);
    newApprover = "";
  }
  function moveStep(i: number, d: number) {
    const next = $state.snapshot(workflow);
    const [s] = next.splice(i, 1);
    next.splice(i + d, 0, s!);
    setWorkflow(next);
  }
  const choiceLists = $derived((((view.survey as Loose).choiceLists ?? {}) as Record<string, Choice[]>));
  let listName = $state("");
  let listError = $state("");
  const setLists = (next: Record<string, Choice[]>) =>
    doc.updateSurvey({ choiceLists: Object.keys(next).length ? next : undefined } as Loose, { mergeKey: "survey.choiceLists" });
  function addList() {
    const name = listName.trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) listError = "Use letters, digits, '-' or '_'.";
    else if (name in choiceLists) listError = `There is a list called "${name}" already.`;
    else {
      listError = "";
      listName = "";
      setLists({ ...$state.snapshot(choiceLists), [name]: [{ value: "option1", label: "Option 1" }] });
    }
  }
  function removeList(name: string) {
    // Questions that use a list would lose their choices, so a list in use stays.
    if (JSON.stringify(view.survey.pages).includes(`"list":${JSON.stringify(name)}`)) {
      listError = `"${name}" is used by a question. Give that question its own choices first.`;
      return;
    }
    listError = "";
    const { [name]: _gone, ...rest } = $state.snapshot(choiceLists);
    setLists(rest);
  }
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
  const workflow = $derived(((surveySettings.workflow ?? []) as Step[]));
  /** The in-app targeting rules (M57): one trigger per line as `event:name`, `url:/pricing*` or `segment:name`. */
  const targeting = $derived((surveySettings.targeting ?? {}) as Loose);
  const triggerLines = $derived(
    ((targeting.triggers ?? []) as Loose[]).map((t) => (t.type === "url" ? `url:${t.match}` : `${t.type}:${t.name}`)).join("\n"),
  );
  function setTargeting(patch: Loose) {
    const next: Loose = { ...$state.snapshot(targeting), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === false) delete next[k];
    // Without a trigger there is nothing to target, so the rules go.
    setSetting("targeting", (next.triggers as unknown[] | undefined)?.length ? next : undefined);
  }
  function setTriggers(text: string) {
    const triggers: Loose[] = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .flatMap((l): Loose[] => {
        const at = l.indexOf(":");
        const type = l.slice(0, at);
        const value = l.slice(at + 1).trim();
        if (at < 0 || !value) return [];
        return type === "event" || type === "segment" ? [{ type, name: value }] : type === "url" ? [{ type, match: value }] : [];
      });
    setTargeting({ triggers });
  }
  /** Set (or with undefined, remove) one anti-spam setting; no settings left removes `antiSpam`. */
  function setAntiSpam(key: string, value: unknown) {
    const next: Loose = { ...(surveySettings.antiSpam ?? {}) };
    if (value === undefined) delete next[key];
    else next[key] = value;
    setSetting("antiSpam", Object.keys(next).length ? next : undefined);
  }
  const antiSpam = $derived((surveySettings.antiSpam ?? {}) as Loose);
  /** Names separated by commas, as a list (or undefined when empty). */
  const nameList = (text: string) => {
    const names = [...new Set(text.split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_-]+$/.test(s)))];
    return names.length ? names : undefined;
  };
  /** An ISO time as a datetime-local value, in this computer's time zone. */
  function localTime(iso: string | undefined): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }
  const isoTime = (local: string) => (local ? new Date(local).toISOString() : undefined);
  /** The correct answer as typed: one value, or several separated by commas for lists. */
  const answerText = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v === undefined || v === null ? "" : String(v));
  const listTypes = ["multiple-choice", "tags", "ranking"];
  function setCorrect(text: string) {
    if (!el) return;
    const many = listTypes.includes(el.type) || (el.type === "image-choice" && el.multiple);
    const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
    const value = text.trim() === "" ? undefined : many ? parts : el.type === "rating" || el.type === "slider" ? Number(text) : el.type === "boolean" ? text.trim() === "true" : text.trim();
    set("correctAnswer", value);
  }
  const setFeedback = (key: "correct" | "wrong", value: string) => {
    if (!el) return;
    const next: Loose = { ...(el.feedback ?? {}), [key]: value === "" ? undefined : value };
    if (next[key] === undefined) delete next[key];
    set("feedback", Object.keys(next).length ? next : undefined);
  };
  function setHiddenFields(text: string) {
    doc.updateSurvey({ hiddenFields: nameList(text) } as Loose);
  }
  // Survey variables: named expressions.
  const variables = $derived(((view.survey as Loose).variables ?? []) as { name: string; expr: string }[]);
  const setVariables = (next: { name: string; expr: string }[], key = "") =>
    doc.updateSurvey({ variables: next.length ? next : undefined } as Loose, key ? { mergeKey: key } : {});
  const editVariable = (i: number, patch: Partial<{ name: string; expr: string }>) =>
    setVariables(variables.map((v, j) => (j === i ? { ...v, ...patch } : v)), `survey.variables.${i}`);
  function addVariable() {
    let n = variables.length + 1;
    while (variables.some((v) => v.name === `var${n}`)) n++;
    setVariables([...variables, { name: `var${n}`, expr: "0" }]);
  }
  const inputTypes = ["text", "email", "number", "date", "time", "url", "tel", "phone"];
  const cellTypes = ["text", "number", "dropdown", "boolean"];

  // Tailwind classes for the panel's own elements (prefixed `kv:`; see editor.css).
  const labelClass = "kv:grid kv:grid-cols-[6.5rem_1fr] kv:gap-[0.4rem] kv:items-center kv:text-[0.9rem]";
  const checkClass = "kv:grid kv:grid-cols-[auto_1fr] kv:gap-[0.4rem] kv:items-center kv:text-[0.9rem]";
  const fieldClass = "kv:font-inherit kv:text-[0.9rem] kv:py-1 kv:px-[0.4rem] kv:min-w-0";
  const buttonClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer kv:[justify-self:start]";
  const h3Class = "kv:text-[1rem] kv:[margin:0.25rem_0]";
  const h4Class = "kv:text-[0.9rem] kv:[margin:0.5rem_0_0]";
  const hintClass = "kv:text-ui-muted kv:text-[0.85rem]";
  const errorClass = "kv:text-ui-danger kv:text-[0.85rem] kv:m-0";
</script>

<template lang="braceml">
  .kv-props class="kv:grid kv:gap-[0.45rem] kv:[align-content:start]" {
    if !el {
      h3 class={h3Class} 'Survey'
      label class={labelClass} {
        span 'Title'
        input class={fieldClass} value={tx(view.survey.title)} oninput={(e) => setSurvey("title", e.currentTarget.value)}
      }
      label class={labelClass} {
        span 'Description'
        textarea class={fieldClass} rows=2 value={tx(view.survey.description)} oninput={(e) => setSurvey("description", e.currentTarget.value)}
      }
      h3 class={h3Class} 'Pages'
      each view.survey.pages as page, pi (page.id) {
        label class={labelClass} {
          span '{page.id}'
          input class={fieldClass} value={tx(page.title)} placeholder="Page title" oninput={(e) => setPage(page.id, "title", e.currentTarget.value)}
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean((page as Loose).randomize)} aria-label="Shuffle the questions of page {page.id}" onchange={(e) => doc.updatePage(page.id, { randomize: e.currentTarget.checked || undefined })}
          span 'Shuffle its questions'
        }
        label class={labelClass} {
          span 'A/B group'
          input class={fieldClass} value={(page as Loose).randomGroup ?? ""} placeholder="Pages with this name: one is shown" oninput={(e) => doc.updatePage(page.id, { randomGroup: e.currentTarget.value.trim() || undefined }, { mergeKey: `page.${page.id}.randomGroup` })}
        }
        if pi > 0 {
          .kv-props-logic class="kv:ps-[6.9rem]" {
            ConditionBuilder(
              survey={view.survey}
              owner={{ page: page.id }}
              condition={page.visibleIf as Condition | undefined}
              prefix="Page shown when"
              addLabel="Show this page only when…"
              onchange={(c, typing) => setPageCondition(page.id, c, typing)}
            )
          }
        }
      }
      h3 class={h3Class} 'Quiz'
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(quiz)} onchange={(e) => setQuiz(e.currentTarget.checked ? {} : undefined)}
        span 'Score answers (a quiz or an assessment)'
      }
      if quiz {
        label class={labelClass} {
          span 'Pass mark (%)'
          input class={fieldClass} type=number min=0 max=100 value={quiz.passMark !== undefined ? Math.round(quiz.passMark * 100) : ""} oninput={(e) => setQuiz({ ...quiz, passMark: num(e.currentTarget.value) === undefined ? undefined : num(e.currentTarget.value)! / 100 })}
        }
        label class={labelClass} {
          span 'Time limit (s)'
          input class={fieldClass} type=number min=1 value={quiz.timeLimit ?? ""} oninput={(e) => setQuiz({ ...quiz, timeLimit: num(e.currentTarget.value) })}
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(quiz.showCorrect)} onchange={(e) => setQuiz({ ...quiz, showCorrect: e.currentTarget.checked || undefined })}
          span 'Show correct answers after submitting'
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={quiz.releaseScores === "manual"} onchange={(e) => setQuiz({ ...quiz, releaseScores: e.currentTarget.checked ? "manual" : undefined })}
          span 'Release scores by hand, after review'
        }
      }
      h3 class={h3Class} 'Targeting'
      label class={labelClass} {
        span 'Show in the app when (one per line: event:name, url:/pricing*, segment:name)'
        textarea class={fieldClass} rows=3 value={triggerLines} onchange={(e) => setTriggers(e.currentTarget.value)}
      }
      if targeting.triggers {
        label class={labelClass} {
          span 'Share of users (0 to 1)'
          input class={fieldClass} type=number min=0 max=1 step=0.05 value={targeting.sample ?? ""} oninput={(e) => setTargeting({ sample: num(e.currentTarget.value) })}
        }
        label class={labelClass} {
          span 'Show at most this many times'
          input class={fieldClass} type=number min=1 value={targeting.maxShows ?? ""} oninput={(e) => setTargeting({ maxShows: num(e.currentTarget.value) })}
        }
        label class={labelClass} {
          span 'Days between shows'
          input class={fieldClass} type=number min=0 value={targeting.everyDays ?? ""} oninput={(e) => setTargeting({ everyDays: num(e.currentTarget.value) })}
        }
        label class={labelClass} {
          span 'Days to wait after a user is first seen'
          input class={fieldClass} type=number min=0 value={targeting.waitDays ?? ""} oninput={(e) => setTargeting({ waitDays: num(e.currentTarget.value) })}
        }
        label class={labelClass} {
          span 'Seconds of delay'
          input class={fieldClass} type=number min=0 value={targeting.delaySeconds ?? ""} oninput={(e) => setTargeting({ delaySeconds: num(e.currentTarget.value) })}
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(targeting.allowNeverAgain)} onchange={(e) => setTargeting({ allowNeverAgain: e.currentTarget.checked })}
          span 'Offer a "Do not show again" button'
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(targeting.overrideGlobalWait)} onchange={(e) => setTargeting({ overrideGlobalWait: e.currentTarget.checked })}
          span 'Ignore the waiting period across surveys'
        }
      }
      h3 class={h3Class} 'Availability'
      label class={labelClass} {
        span 'Opens at'
        input class={fieldClass} type=datetime-local value={localTime(surveySettings.opensAt)} onchange={(e) => setSetting("opensAt", isoTime(e.currentTarget.value))}
      }
      label class={labelClass} {
        span 'Closes at'
        input class={fieldClass} type=datetime-local value={localTime(surveySettings.closesAt)} onchange={(e) => setSetting("closesAt", isoTime(e.currentTarget.value))}
      }
      label class={labelClass} {
        span 'Maximum responses'
        input class={fieldClass} type=number min=1 value={surveySettings.maxResponses ?? ""} oninput={(e) => setSetting("maxResponses", num(e.currentTarget.value))}
      }
      label class={labelClass} {
        span 'One response per'
        select class={fieldClass} value={surveySettings.oneResponsePer ?? ""} onchange={(e) => setSetting("oneResponsePer", e.currentTarget.value || undefined)} {
          option value="" 'No limit'
          option value=browser 'Browser'
          option value=respondent 'Signed-in respondent'
        }
      }
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(surveySettings.reviewPage)} onchange={(e) => setSetting("reviewPage", e.currentTarget.checked || undefined)}
        span 'Show a review page before submitting'
      }
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(surveySettings.allowEdit)} onchange={(e) => setSetting("allowEdit", e.currentTarget.checked || undefined)}
        span 'Respondents can edit a submitted response (with their link)'
      }
      label class={labelClass} {
        span 'Email new responses to (comma separated)'
        input class={fieldClass} type=text value={notifyTo()} onchange={(e) => setNotify({ to: e.currentTarget.value.split(",").map((a) => a.trim()).filter(Boolean) })}
      }
      label class={labelClass} {
        span 'Thank-you email to the address in'
        select class={fieldClass} value={surveySettings.autoresponder?.question ?? ""} onchange={(e) => setAuto(e.currentTarget.value ? { question: e.currentTarget.value } : undefined)} {
          option value="" 'Nobody'
          each emailQuestions as q (q.id) {
            option value={q.id} '{q.title}'
          }
        }
      }
      if surveySettings.autoresponder {
        label class={labelClass} {
          span 'Email subject'
          input class={fieldClass} type=text value={surveySettings.autoresponder.subject ?? ""} onchange={(e) => setAuto({ subject: e.currentTarget.value })}
        }
        label class={labelClass} {
          span 'Email message'
          textarea class={fieldClass} rows=3 value={surveySettings.autoresponder.message ?? ""} onchange={(e) => setAuto({ message: e.currentTarget.value })}
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(surveySettings.autoresponder.includeAnswers)} onchange={(e) => setAuto({ includeAnswers: e.currentTarget.checked || undefined })}
          span 'Include their answers'
        }
      }
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(surveySettings.randomizePages)} onchange={(e) => setSetting("randomizePages", e.currentTarget.checked || undefined)}
        span 'Shuffle the pages (the first and last stay)'
      }
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(surveySettings.requireRespondent)} onchange={(e) => setSetting("requireRespondent", e.currentTarget.checked || undefined)}
        span 'Only signed-in respondents'
      }
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(surveySettings.anonymous)} onchange={(e) => setSetting("anonymous", e.currentTarget.checked || undefined)}
        span 'Anonymous: keep no respondent id'
      }
      if surveySettings.anonymous {
        label class={labelClass} {
          span 'Hidden fields kept when anonymous'
          input(
            class={fieldClass}
            placeholder="source, campaign"
            value={(surveySettings.anonymousHidden ?? []).join(", ")}
            onchange={(e) => setSetting("anonymousHidden", nameList(e.currentTarget.value))}
          )
        }
      }
      label class={labelClass} {
        span 'Closed message'
        textarea class={fieldClass} rows=2 value={tx(surveySettings.closedMessage)} placeholder="This survey is closed." oninput={(e) => setSetting("closedMessage", e.currentTarget.value ? textValue(surveySettings.closedMessage, e.currentTarget.value) : undefined)}
      }
      h3 class={h3Class} 'Privacy and spam'
      label class={labelClass} {
        span 'Delete responses after (days)'
        input class={fieldClass} type=number min=1 max=36500 value={surveySettings.retentionDays ?? ""} oninput={(e) => setSetting("retentionDays", num(e.currentTarget.value))}
      }
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(antiSpam.honeypot)} onchange={(e) => setAntiSpam("honeypot", e.currentTarget.checked || undefined)}
        span 'Honeypot: refuse responses that fill in a hidden field'
      }
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(antiSpam.challenge)} onchange={(e) => setAntiSpam("challenge", e.currentTarget.checked || undefined)}
        span 'Require a CAPTCHA (checked by the server)'
      }
      label class={labelClass} {
        span 'Minimum seconds to answer'
        input class={fieldClass} type=number min=1 max=3600 value={antiSpam.minSeconds ?? ""} oninput={(e) => setAntiSpam("minSeconds", num(e.currentTarget.value))}
      }
      label class={labelClass} {
        span 'Refuse duplicate answers within (seconds)'
        input class={fieldClass} type=number min=1 max=86400 value={antiSpam.duplicateWindow ?? ""} oninput={(e) => setAntiSpam("duplicateWindow", num(e.currentTarget.value))}
      }
      h3 class={h3Class} 'Start screen'
      label.kv-props-check class={checkClass} {
        input type=checkbox checked={Boolean(startScreen)} onchange={(e) => setStart(e.currentTarget.checked ? {} : undefined)}
        span 'Show a screen before the first page'
      }
      if startScreen {
        label class={labelClass} {
          span 'Title'
          input class={fieldClass} value={tx(startScreen.title)} placeholder={tx((view.survey as Loose).title)} oninput={(e) => setStart({ title: textValue(startScreen.title, e.currentTarget.value) })}
        }
        label class={labelClass} {
          span 'Text'
          textarea class={fieldClass} rows=2 value={tx(startScreen.description)} oninput={(e) => setStart({ description: textValue(startScreen.description, e.currentTarget.value) })}
        }
        label class={labelClass} {
          span 'Button'
          input class={fieldClass} value={tx(startScreen.buttonLabel)} placeholder="Start" oninput={(e) => setStart({ buttonLabel: textValue(startScreen.buttonLabel, e.currentTarget.value) })}
        }
        label class={labelClass} {
          span 'Image URL'
          input class={fieldClass} value={startScreen.imageUrl ?? ""} oninput={(e) => setStart({ imageUrl: e.currentTarget.value })}
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={startScreen.showEstimate !== false} onchange={(e) => setStart({ showEstimate: e.currentTarget.checked ? undefined : false })}
          span 'Show the time it takes'
        }
      }
      h3 class={h3Class} 'End screens'
      p.kv-props-hint class={hintClass} 'After submitting, the first screen whose condition holds is shown. Without any, the completion text is.'
      each endScreens as end, ei (ei) {
        .kv-props-end class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
          label class={labelClass} {
            span 'Id'
            input class={fieldClass} value={end.id} onchange={(e) => editEnd(ei, { id: e.currentTarget.value })}
          }
          label class={labelClass} {
            span 'Title'
            input class={fieldClass} value={tx(end.title)} oninput={(e) => editEnd(ei, { title: textValue(end.title, e.currentTarget.value) })}
          }
          label class={labelClass} {
            span 'Text'
            textarea class={fieldClass} rows=2 value={tx(end.text)} oninput={(e) => editEnd(ei, { text: textValue(end.text, e.currentTarget.value) })}
          }
          label class={labelClass} {
            span 'Redirect to'
            input class={fieldClass} value={end.redirect?.url ?? ""} placeholder={"https://example.com/thanks?name={name}"} oninput={(e) => editEnd(ei, { redirect: e.currentTarget.value ? { ...end.redirect, url: e.currentTarget.value } : undefined })}
          }
          if end.redirect {
            label class={labelClass} {
              span 'After (s)'
              input class={fieldClass} type=number min=0 max=60 value={end.redirect.delay ?? ""} oninput={(e) => editEnd(ei, { redirect: { ...end.redirect, delay: num(e.currentTarget.value) } })}
            }
          }
          ConditionBuilder(
            survey={view.survey}
            owner={{ survey: true }}
            condition={end.when as Condition | undefined}
            prefix="Shown when"
            addLabel="Show only when…"
            onchange={(c) => editEnd(ei, { when: c })}
          )
          button class={buttonClass} type=button aria-label="Remove end screen {end.id}" onclick={() => setEnds(endScreens.filter((_, j) => j !== ei))} 'Remove this end screen'
        }
      }
      button class={buttonClass} type=button onclick={addEnd} 'Add an end screen'
      label class={labelClass} {
        span 'Redirect hosts'
        input class={fieldClass} placeholder="example.com, *.partner.org" value={(surveySettings.redirectHosts ?? []).join(", ")} onchange={(e) => setRedirectHosts(e.currentTarget.value)}
      }
      h3 class={h3Class} 'Quotas'
      p.kv-props-hint class={hintClass} 'Stop a group of respondents once enough of them have completed the survey. The server counts and enforces it.'
      each quotas as quota, qi (qi) {
        .kv-props-quota class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
          label class={labelClass} {
            span 'Id'
            input class={fieldClass} value={quota.id} onchange={(e) => editQuota(qi, { id: e.currentTarget.value })}
          }
          label class={labelClass} {
            span 'Name'
            input class={fieldClass} value={quota.name} oninput={(e) => editQuota(qi, { name: e.currentTarget.value })}
          }
          label class={labelClass} {
            span 'Limit'
            input class={fieldClass} type=number min=1 value={quota.limit} oninput={(e) => editQuota(qi, { limit: num(e.currentTarget.value) ?? 1 })}
          }
          label class={labelClass} {
            span 'When full'
            select class={fieldClass} value={quota.action} onchange={(e) => editQuota(qi, { action: e.currentTarget.value })} {
              option value=end 'End the survey'
              option value=skipToPage 'Skip to a page'
            }
          }
          if quota.action === "skipToPage" {
            label class={labelClass} {
              span 'Page'
              select class={fieldClass} value={quota.page ?? ""} onchange={(e) => editQuota(qi, { page: e.currentTarget.value })} {
                each surveyPages as page (page.id) {
                  option value={page.id} '{page.title ? tx(page.title) : page.id}'
                }
              }
            }
          } else {
            label class={labelClass} {
              span 'Message'
              input class={fieldClass} value={tx(quota.message)} placeholder="The survey's closed message" oninput={(e) => editQuota(qi, { message: e.currentTarget.value ? textValue(quota.message, e.currentTarget.value) : undefined })}
            }
          }
          ConditionBuilder(
            survey={view.survey}
            owner={{ survey: true }}
            condition={quota.when as Condition | undefined}
            prefix="Counts responses where"
            addLabel="Count only when…"
            onchange={(c) => c && editQuota(qi, { when: c })}
          )
          button class={buttonClass} type=button aria-label="Remove quota {quota.id}" onclick={() => setQuotas($state.snapshot(quotas).filter((_: Loose, j: number) => j !== qi))} 'Remove this quota'
        }
      }
      button class={buttonClass} type=button disabled={quotaSources === 0} onclick={addQuota} 'Add a quota'
      h3 class={h3Class} 'Hidden fields'
      p.kv-props-hint class={hintClass} 'Values your site passes in (a campaign, a user id), usable in conditions and text. Separate them with commas.'
      input.kv-props-hidden(
        class={fieldClass}
        aria-label="Hidden fields"
        placeholder="source, userId"
        value={((view.survey as Loose).hiddenFields ?? []).join(", ")}
        onchange={(e) => setHiddenFields(e.currentTarget.value)}
      )
      h3 class={h3Class} 'Approval steps'
      p.kv-props-hint class={hintClass} 'A response goes through these steps in order once someone puts it in review. Approvers who are email addresses are mailed when it is their turn.'
      each workflow as step, si (si) {
        .kv-props-step class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
          label class={labelClass} {
            span 'Step name'
            input class={fieldClass} value={step.name} oninput={(e) => editStep(si, { name: e.currentTarget.value })}
          }
          if members.length {
            fieldset.kv-props-approvers class="kv:border-0 kv:p-0 kv:m-0 kv:grid kv:gap-[0.15rem]" {
              legend class="kv:text-[0.9rem]" 'Approvers'
              each members as m (m.id) {
                label.kv-props-check class={checkClass} {
                  input type=checkbox checked={picked(step, m)} disabled={picked(step, m) && step.approvers.length === 1} onchange={(e) => toggleApprover(si, m, e.currentTarget.checked)}
                  span '{m.name || m.email || m.id}{m.name && m.email ? ` (${m.email})` : ""}'
                }
              }
            }
          }
          label class={labelClass} {
            span '{members.length ? "Others" : "Approvers"}'
            input.kv-props-other-approvers(
              class={fieldClass}
              placeholder="ana@example.com, user-id"
              value={step.approvers.filter((a) => !isMember(a)).join(", ")}
              onchange={(e) => setOtherApprovers(si, e.currentTarget.value)}
            )
          }
          ConditionBuilder(
            survey={view.survey}
            owner={{ survey: true }}
            condition={step.when as Condition | undefined}
            prefix="Applies when"
            addLabel="Apply only when…"
            onchange={(c) => editStep(si, { when: c })}
          )
          .kv-props-step-buttons class="kv:flex kv:gap-1" {
            button class={buttonClass} type=button aria-label="Move step {si + 1} up" disabled={si === 0} onclick={() => moveStep(si, -1)} '↑'
            button class={buttonClass} type=button aria-label="Move step {si + 1} down" disabled={si === workflow.length - 1} onclick={() => moveStep(si, 1)} '↓'
            button class={buttonClass} type=button aria-label="Remove step {si + 1}" onclick={() => setWorkflow($state.snapshot(workflow).filter((_, j) => j !== si))} 'Remove this step'
          }
        }
      }
      .kv-props-step-add class="kv:flex kv:gap-1" {
        if members.length {
          select.kv-props-step-who class={fieldClass} aria-label="First approver of the new step" value={newApprover} onchange={(e) => (newApprover = e.currentTarget.value)} {
            option value="" 'Choose an approver'
            each members as m (m.id) {
              option value={approverOf(m)} '{m.name || m.email || m.id}'
            }
          }
        } else {
          input.kv-props-step-who class={fieldClass} aria-label="First approver of the new step" placeholder="email or user id" value={newApprover} oninput={(e) => (newApprover = e.currentTarget.value)}
        }
        button class={buttonClass} type=button disabled={!newApprover.trim() || workflow.length >= 10} onclick={addStep} 'Add a step'
      }
      h3 class={h3Class} 'Shared choice lists'
      p.kv-props-hint class={hintClass} 'Lists of choices several questions can use (countries, a scale). Pick one on a question with "Use a shared list".'
      each Object.entries(choiceLists) as [name, list] (name) {
        .kv-props-list class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" data-list={name} {
          strong '{name}'
          ChoiceList(
            defaultLocale={dl}
            items={list}
            scores={Boolean(surveySettings.quiz)}
            onchange={(items) => setLists({ ...$state.snapshot(choiceLists), [name]: items })}
          )
          button class={buttonClass} type=button aria-label="Remove the list {name}" onclick={() => removeList(name)} 'Remove this list'
        }
      }
      .kv-props-list-add class="kv:flex kv:gap-1" {
        input class={fieldClass} aria-label="Name of the new list" placeholder="countries" value={listName} oninput={(e) => (listName = e.currentTarget.value)}
        button class={buttonClass} type=button onclick={addList} 'Add a list'
      }
      if listError {
        p.kv-props-error class={errorClass} '{listError}'
      }
      h3 class={h3Class} 'Variables'
      p.kv-props-hint class={hintClass} 'Named values worked out from answers. Use them in expressions and text as {"{name}"}.'
      each variables as v, vi (vi) {
        .kv-props-variable class="kv:grid kv:grid-cols-[6rem_1fr_auto] kv:gap-1 kv:items-center kv:mb-[0.3rem]" {
          input class={fieldClass} aria-label="Variable name" value={v.name} oninput={(e) => editVariable(vi, { name: e.currentTarget.value })}
          input.kv-props-expr class={fieldClass} aria-label="Variable expression" spellcheck=false value={v.expr} oninput={(e) => editVariable(vi, { expr: e.currentTarget.value })}
          button class={buttonClass} type=button aria-label="Remove variable {v.name}" onclick={() => setVariables(variables.filter((_, j) => j !== vi))} '×'
          if expressionError(v.expr) {
            p.kv-props-error class="{errorClass} kv:col-span-full" '{expressionError(v.expr)}'
          }
        }
      }
      button class={buttonClass} type=button onclick={addVariable} 'Add a variable'
      h3 class={h3Class} 'Triggers'
      p.kv-props-hint class={hintClass} 'Actions that run when a condition becomes true.'
      TriggerList(
        survey={view.survey}
        triggers={((view.survey as Loose).triggers ?? []) as Trigger[]}
        actions={actions}
        onchange={(next, typing) => doc.updateSurvey({ triggers: next } as Loose, typing ? { mergeKey: "survey.triggers" } : {})}
      )
      p.kv-props-hint class={hintClass} 'Select a question or panel in the outline or the preview to edit it.'
    } else {
      h3 class={h3Class} '{el.type === "panel" ? (el.repeat ? "Repeating panel" : "Panel") : el.type === "content" ? "Content" : el.type === "image" ? "Image" : `Question · ${el.type}`}'
      if commentCount !== undefined {
        button.kv-props-comments(
          type=button
          class="kv:justify-self-start kv:font-inherit kv:text-[0.8rem] kv:cursor-pointer"
          onclick={() => oncomments?.()}
        ) '{commentCount === 0 ? "Comment" : commentCount === 1 ? "1 open comment" : `${commentCount} open comments`}'
      }
      label class={labelClass} {
        span 'Id'
        input.kv-props-id class={fieldClass} value={idDraft} oninput={(e) => (idDraft = e.currentTarget.value)} onchange={rename}
      }
      if idError {
        p.kv-props-error class={errorClass} '{idError}'
      }
      if el.type === "content" || el.type === "image" {
        if el.type === "content" {
          label class={labelClass} {
            span 'Text'
            textarea.kv-props-markdown class={fieldClass} rows=6 value={tx(el.markdown)} oninput={(e) => set("markdown", e.currentTarget.value)}
          }
          p.kv-props-hint class={hintClass} 'Markdown: **bold**, *italic*, [link](https://…), - lists, 1. lists. Answers: {"{questionId}"}.'
        } else {
          label class={labelClass} {
            span 'Image URL'
            input class={fieldClass} value={el.src ?? ""} oninput={(e) => set("src", e.currentTarget.value)}
          }
          label class={labelClass} {
            span 'Alt text'
            input class={fieldClass} value={tx(el.alt)} placeholder="Describe the image" oninput={(e) => doc.updateElement(el.id, { alt: textValue(el.alt, e.currentTarget.value) }, { mergeKey: `${el.id}.alt` })}
          }
          label class={labelClass} {
            span 'Width'
            input class={fieldClass} type=number min=1 value={el.width ?? ""} oninput={(e) => set("width", num(e.currentTarget.value))}
          }
        }
        h4 class={h4Class} 'Logic'
        ConditionBuilder(
          survey={view.survey}
          owner={{ element: el.id }}
          condition={el.visibleIf}
          prefix="Shown when"
          addLabel="Show only when…"
          onchange={(c, typing) => setCondition("visibleIf", c, typing)}
        )
      } else {
      label class={labelClass} {
        span 'Title'
        input class={fieldClass} value={tx(el.title)} oninput={(e) => (el.type === "panel" ? set("title", e.currentTarget.value) : setTitle(e.currentTarget.value))}
      }
      if pipeSources.length {
        select.kv-props-pipe class={fieldClass} aria-label="Insert an earlier answer into the title" onchange={(e) => insertAnswer(e.currentTarget)} {
          option value="" 'Insert an answer…'
          each pipeSources as s (s.id) {
            option value={s.id} '{s.label}{s.scope === "parent" ? " (item around)" : s.scope ? " (same item)" : ""}'
          }
        }
      }
      label class={labelClass} {
        span 'Description'
        textarea class={fieldClass} rows=2 value={tx(el.description)} oninput={(e) => set("description", e.currentTarget.value)}
      }
      h4 class={h4Class} 'Logic'
      ConditionBuilder(
        survey={view.survey}
        owner={{ element: el.id }}
        condition={el.visibleIf}
        prefix="Shown when"
        addLabel="Show only when…"
        onchange={(c, typing) => setCondition("visibleIf", c, typing)}
      )
      if el.type !== "panel" {
        ConditionBuilder(
          survey={view.survey}
          owner={{ element: el.id }}
          condition={el.requiredIf}
          prefix="Required when"
          addLabel="Require only when…"
          onchange={(c, typing) => setCondition("requiredIf", c, typing)}
        )
      }
      if el.type !== "panel" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.required)} onchange={(e) => set("required", e.currentTarget.checked || undefined)}
          span 'Required'
        }
      }
      if el.type !== "panel" && el.type !== "computed" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.readOnly)} onchange={(e) => set("readOnly", e.currentTarget.checked || undefined)}
          span 'Read-only'
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.pii)} onchange={(e) => set("pii", e.currentTarget.checked || undefined)}
          span 'Personal data (masked for people without access)'
        }
        ConditionBuilder(
          survey={view.survey}
          owner={{ element: el.id }}
          condition={el.enableIf}
          prefix="Editable when"
          addLabel="Editable only when…"
          onchange={(c, typing) => setCondition("enableIf", c, typing)}
        )
        ConditionBuilder(
          survey={view.survey}
          owner={{ element: el.id }}
          condition={el.resetIf}
          prefix="Answer cleared when"
          addLabel="Clear the answer when…"
          onchange={(c, typing) => setCondition("resetIf", c, typing)}
        )
        label class={labelClass} {
          span 'Default (expression)'
          input.kv-props-expr class={fieldClass} spellcheck=false value={el.defaultExpr ?? ""} placeholder={"e.g. {price} * 2"} oninput={(e) => set("defaultExpr", e.currentTarget.value)}
        }
        if el.defaultExpr && expressionError(el.defaultExpr) {
          p.kv-props-error class={errorClass} '{expressionError(el.defaultExpr)}'
        }
      }
      if el.type === "computed" {
        label class={labelClass} {
          span 'Expression'
          input.kv-props-expr class={fieldClass} spellcheck=false value={el.expr ?? ""} oninput={(e) => set("expr", e.currentTarget.value)}
        }
        if expressionError(el.expr ?? "") {
          p.kv-props-error class={errorClass} '{expressionError(el.expr ?? "")}'
        }
        label class={labelClass} {
          span 'Decimals'
          input class={fieldClass} type=number min=0 max=10 value={el.decimals ?? ""} oninput={(e) => set("decimals", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Prefix'
          input class={fieldClass} value={tx(el.prefix)} oninput={(e) => set("prefix", e.currentTarget.value)}
        }
        label class={labelClass} {
          span 'Suffix'
          input class={fieldClass} value={tx(el.suffix)} oninput={(e) => set("suffix", e.currentTarget.value)}
        }
      }

      if el.type === "text" {
        label class={labelClass} {
          span 'Input type'
          select class={fieldClass} value={el.inputType ?? "text"} onchange={(e) => set("inputType", e.currentTarget.value === "text" ? undefined : e.currentTarget.value)} {
            each inputTypes as t (t) {
              option value={t} '{t}'
            }
          }
        }
      }
      if el.type === "text" && (el.inputType === undefined || el.inputType === "text") {
        label class={labelClass} {
          span 'Mask'
          select class={fieldClass} value={el.mask?.type ?? ""} onchange={(e) => setMask(e.currentTarget.value)} {
            option value="" 'None'
            option value=pattern 'Pattern (99-999)'
            option value=number 'Number'
            option value=currency 'Amount'
          }
        }
        if el.mask?.type === "pattern" {
          label class={labelClass} {
            span 'Pattern'
            input class={fieldClass} value={el.mask.pattern} placeholder="99-999" oninput={(e) => setMask("pattern", { pattern: e.currentTarget.value })}
          }
          p.kv-props-hint class={hintClass} '9 is a digit, a a letter, * a letter or digit. The answer is stored without the other characters.'
        }
        if el.mask?.type === "currency" {
          label class={labelClass} {
            span 'Currency'
            input class={fieldClass} value={el.mask.currency} placeholder="EUR" oninput={(e) => setMask("currency", { currency: e.currentTarget.value.toUpperCase() })}
          }
        }
        if el.mask?.type === "number" || el.mask?.type === "currency" {
          label class={labelClass} {
            span 'Decimals'
            input class={fieldClass} type=number min=0 max=6 value={el.mask.decimals ?? ""} placeholder={el.mask.type === "currency" ? "2" : "0"} oninput={(e) => setMask(el.mask.type, { decimals: num(e.currentTarget.value) })}
          }
        }
      }
      if el.type === "text" && el.inputType === "phone" {
        label class={labelClass} {
          span 'Countries'
          input class={fieldClass} value={(el.phone?.countries ?? []).join(", ")} placeholder="BG, DE, GB (empty: type the +)" onchange={(e) => setPhone(e.currentTarget.value)}
        }
      }
      if el.type === "text" || el.type === "comment" {
        label class={labelClass} {
          span 'Placeholder'
          input class={fieldClass} value={tx(el.placeholder)} oninput={(e) => set("placeholder", e.currentTarget.value)}
        }
      }
      if el.type === "comment" {
        label class={labelClass} {
          span 'Rows'
          input class={fieldClass} type=number min=1 value={el.rows ?? ""} oninput={(e) => set("rows", num(e.currentTarget.value))}
        }
      }
      if el.type === "rating" {
        label class={labelClass} {
          span 'Min'
          input class={fieldClass} type=number value={el.min ?? 1} oninput={(e) => set("min", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Max'
          input class={fieldClass} type=number value={el.max ?? 5} oninput={(e) => set("max", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Score'
          select class={fieldClass} value={el.metric ?? ""} onchange={(e) => set("metric", e.currentTarget.value || undefined)} {
            option value="" 'None'
            option value=nps 'NPS (0 to 10)'
            option value=csat 'CSAT (1 to 5)'
            option value=ces 'CES (1 to 7)'
            option value=likert 'Likert (agreement)'
          }
        }
        label class={labelClass} {
          span 'Low end'
          input class={fieldClass} value={tx(el.lowLabel)} oninput={(e) => set("lowLabel", e.currentTarget.value || undefined)}
        }
        label class={labelClass} {
          span 'High end'
          input class={fieldClass} value={tx(el.highLabel)} oninput={(e) => set("highLabel", e.currentTarget.value || undefined)}
        }
      }
      if el.type === "boolean" {
        label class={labelClass} {
          span 'Yes label'
          input class={fieldClass} value={tx(el.labelTrue)} placeholder="Yes" oninput={(e) => set("labelTrue", e.currentTarget.value)}
        }
        label class={labelClass} {
          span 'No label'
          input class={fieldClass} value={tx(el.labelFalse)} placeholder="No" oninput={(e) => set("labelFalse", e.currentTarget.value)}
        }
      }
      if "choices" in el && el.type !== "grid" {
        h4 class={h4Class} 'Choices'
        if choiceTypes.includes(el.type) && el.choicesFrom && el.choicesFrom.source !== undefined {
          label class={labelClass} {
            span 'Source name'
            input class={fieldClass} value={el.choicesFrom.source} onchange={(e) => setCarry({ source: e.currentTarget.value })}
          }
          label class={labelClass} {
            span 'Depends on (ids)'
            input class={fieldClass} value={(el.choicesFrom.dependsOn ?? []).join(', ')} placeholder="country" onchange={(e) => setCarry({ dependsOn: e.currentTarget.value.split(',').map((x) => x.trim()).filter(Boolean) })}
          }
          button type=button class={fieldClass} onclick={() => setCarry(undefined)} 'Write the choices here instead'
        } else if choiceTypes.includes(el.type) && el.choicesFrom {
          label class={labelClass} {
            span 'Carry from'
            select class={fieldClass} value={el.choicesFrom.question} onchange={(e) => setCarry({ question: e.currentTarget.value })} {
              each carrySources as s (s.id) {
                option value={s.id} '{s.label}'
              }
            }
          }
          label class={labelClass} {
            span 'Offer'
            select class={fieldClass} value={el.choicesFrom.filter ?? "selected"} onchange={(e) => setCarry({ filter: e.currentTarget.value })} {
              option value=selected 'What was selected'
              option value=unselected 'What was not selected'
              option value=all 'Everything'
            }
          }
          button type=button class={fieldClass} onclick={() => setCarry(undefined)} 'Write the choices here instead'
        } else if !Array.isArray(el.choices) {
          label class={labelClass} {
            span 'Shared list'
            select class={fieldClass} value={el.choices?.list ?? ""} onchange={(e) => set("choices", { list: e.currentTarget.value })} {
              each listNames as name (name) {
                option value={name} '{name}'
              }
            }
          }
          button type=button class={fieldClass} onclick={() => set("choices", sharedChoices(el.choices?.list))} 'Write the choices here instead'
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
            button type=button class={fieldClass} onclick={() => doc.updateElement(el.id, { choicesFrom: { question: carrySources.at(-1)!.id, filter: "selected" }, choices: [] })} 'Take the choices from an earlier question'
          }
          if choiceTypes.includes(el.type) {
            button type=button class={fieldClass} onclick={() => doc.updateElement(el.id, { choicesFrom: { source: 'choices' }, choices: [] })} 'Ask the host for the choices'
          }
          if listNames.length && choiceTypes.includes(el.type) {
            button type=button class={fieldClass} onclick={() => set("choices", { list: listNames[0] })} 'Use a shared list'
          }
        }
      }
      if choiceTypes.includes(el.type) {
        label class={labelClass} {
          span 'Order'
          select class={fieldClass} value={el.choicesOrder ?? ""} onchange={(e) => set("choicesOrder", e.currentTarget.value || undefined)} {
            option value="" 'As written'
            option value=random 'Random for each respondent'
            option value=asc 'A to Z'
            option value=desc 'Z to A'
          }
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.other)} onchange={(e) => set("other", e.currentTarget.checked ? {} : undefined)}
          span 'Offer "Other" with a text box'
        }
        if el.other {
          label class={labelClass} {
            span 'Other label'
            input class={fieldClass} value={tx(el.other.label)} placeholder="Other" oninput={(e) => setOther("label", e.currentTarget.value)}
          }
          label.kv-props-check class={checkClass} {
            input type=checkbox checked={Boolean(el.other.required)} onchange={(e) => setOther("required", e.currentTarget.checked || undefined)}
            span 'The text is required'
          }
        }
      }
      if el.type === "multiple-choice" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.selectAll)} onchange={(e) => set("selectAll", e.currentTarget.checked || undefined)}
          span 'Offer "Select all"'
        }
      }
      if el.type === "single-choice" || el.type === "multiple-choice" {
        label class={labelClass} {
          span 'Columns'
          input class={fieldClass} type=number min=1 max=6 value={el.columns ?? ""} oninput={(e) => set("columns", num(e.currentTarget.value))}
        }
      }
      if el.type === "dropdown" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.searchable)} onchange={(e) => set("searchable", e.currentTarget.checked || undefined)}
          span 'Searchable'
        }
      }
      if el.type === "image-choice" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.multiple)} onchange={(e) => set("multiple", e.currentTarget.checked || undefined)}
          span 'Several pictures'
        }
      }
      if el.type === "tags" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.allowCustom)} onchange={(e) => set("allowCustom", e.currentTarget.checked || undefined)}
          span 'Allow own entries'
        }
        label class={labelClass} {
          span 'Most entries'
          input class={fieldClass} type=number min=1 value={el.maxTags ?? ""} oninput={(e) => set("maxTags", num(e.currentTarget.value))}
        }
      }
      if el.type === "multi-text" {
        h4 class={h4Class} 'Fields'
        ChoiceList defaultLocale={dl} items={el.items as Choice[]} noun="field" onchange={(items) => set("items", items)}
      }
      if el.type === "constant-sum" {
        label class={labelClass} {
          span 'Total to share'
          input.kv-props-total class={fieldClass} type=number min=1 value={el.total ?? 100} oninput={(e) => set("total", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Unit'
          input class={fieldClass} value={tx(el.unit)} placeholder="%" oninput={(e) => set("unit", e.currentTarget.value)}
        }
      }
      if el.type === "maxdiff" {
        label class={labelClass} {
          span 'Sets'
          input.kv-props-sets class={fieldClass} type=number min=1 max=30 value={el.sets ?? 8} oninput={(e) => set("sets", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Options in each set'
          input.kv-props-per-set class={fieldClass} type=number min=3 max=7 value={el.perSet ?? 4} oninput={(e) => set("perSet", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Best label'
          input class={fieldClass} value={tx(el.bestLabel)} placeholder="Best" oninput={(e) => set("bestLabel", e.currentTarget.value || undefined)}
        }
        label class={labelClass} {
          span 'Worst label'
          input class={fieldClass} value={tx(el.worstLabel)} placeholder="Worst" oninput={(e) => set("worstLabel", e.currentTarget.value || undefined)}
        }
      }
      if el.type === "card-sort" {
        h4 class={h4Class} 'Cards'
        ChoiceList defaultLocale={dl} items={el.cards as Choice[]} min={2} noun="card" onchange={(items) => set("cards", items)}
        h4 class={h4Class} 'Groups'
        ChoiceList defaultLocale={dl} items={el.groups as Choice[]} min={2} noun="group" onchange={(items) => set("groups", items)}
      }
      if el.type === "hotspot" {
        label class={labelClass} {
          span 'Image address'
          input.kv-props-image class={fieldClass} value={el.image ?? ""} oninput={(e) => set("image", e.currentTarget.value)}
        }
        label class={labelClass} {
          span 'Describe the image'
          input class={fieldClass} value={tx(el.alt)} oninput={(e) => set("alt", e.currentTarget.value)}
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.multiple)} onchange={(e) => set("multiple", e.currentTarget.checked || undefined)}
          span 'Several areas'
        }
        h4 class={h4Class} 'Areas (in percent of the image)'
        each el.regions as region, ri (ri) {
          .kv-props-region class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
            label class={labelClass} {
              span 'Label'
              input class={fieldClass} value={tx(region.label)} oninput={(e) => editRegion(ri, { label: e.currentTarget.value })}
            }
            label class={labelClass} {
              span 'Value'
              input class={fieldClass} value={region.value} oninput={(e) => editRegion(ri, { value: e.currentTarget.value })}
            }
            label class={labelClass} {
              span 'Shape'
              select.kv-props-shape class={fieldClass} value={region.shape} onchange={(e) => setShape(ri, e.currentTarget.value)} {
                option value=rect 'Rectangle'
                option value=circle 'Circle'
              }
            }
            label class={labelClass} {
              span 'Left (or centre)'
              input class={fieldClass} type=number min=0 max=100 value={region.x} oninput={(e) => editRegion(ri, { x: num(e.currentTarget.value) })}
            }
            label class={labelClass} {
              span 'Top (or centre)'
              input class={fieldClass} type=number min=0 max=100 value={region.y} oninput={(e) => editRegion(ri, { y: num(e.currentTarget.value) })}
            }
            if region.shape === "circle" {
              label class={labelClass} {
                span 'Radius'
                input class={fieldClass} type=number min=1 max=100 value={region.radius} oninput={(e) => editRegion(ri, { radius: num(e.currentTarget.value) })}
              }
            } else {
              label class={labelClass} {
                span 'Width'
                input class={fieldClass} type=number min=1 max=100 value={region.width} oninput={(e) => editRegion(ri, { width: num(e.currentTarget.value) })}
              }
              label class={labelClass} {
                span 'Height'
                input class={fieldClass} type=number min=1 max=100 value={region.height} oninput={(e) => editRegion(ri, { height: num(e.currentTarget.value) })}
              }
            }
            button class={buttonClass} type=button disabled={el.regions.length <= 1} onclick={() => set("regions", (el!.regions as Loose[]).filter((_, j) => j !== ri))} 'Remove area'
          }
        }
        button.kv-props-add-region class={buttonClass} type=button onclick={addRegion} 'Add area'
      }
      if el.type === "slider" {
        label class={labelClass} {
          span 'Min'
          input class={fieldClass} type=number value={el.min ?? 0} oninput={(e) => set("min", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Max'
          input class={fieldClass} type=number value={el.max ?? 100} oninput={(e) => set("max", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Step'
          input class={fieldClass} type=number min=0 value={el.step ?? 1} oninput={(e) => set("step", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Unit'
          input class={fieldClass} value={tx(el.unit)} placeholder="%" oninput={(e) => set("unit", e.currentTarget.value)}
        }
      }
      if el.type === "matrix" || el.type === "grid" {
        h4 class={h4Class} 'Rows'
        ChoiceList defaultLocale={dl} items={(el.rows ?? []) as Choice[]} noun="row" survey={el.type === "matrix" ? view.survey : undefined} owner={el.type === "matrix" ? { element: el.id } : undefined} onchange={(items) => set("rows", items.length ? items : undefined)}
      }
      if el.type === "grid" {
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.addRows)} onchange={(e) => set("addRows", e.currentTarget.checked || undefined)}
          span 'Respondents add rows'
        }
        if el.addRows {
          label class={labelClass} {
            span 'Min rows'
            input class={fieldClass} type=number min=0 value={el.minRows ?? ""} oninput={(e) => set("minRows", num(e.currentTarget.value))}
          }
          label class={labelClass} {
            span 'Max rows'
            input class={fieldClass} type=number min=1 value={el.maxRows ?? ""} oninput={(e) => set("maxRows", num(e.currentTarget.value))}
          }
        }
      }
      if el.type === "matrix" {
        h4 class={h4Class} 'Columns'
        ChoiceList defaultLocale={dl} items={el.columns as Choice[]} noun="column" survey={view.survey} owner={{ element: el.id }} onchange={(items) => set("columns", items)}
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.multiple)} onchange={(e) => set("multiple", e.currentTarget.checked || undefined)}
          span 'Several answers per row'
        }
      }
      if el.type === "grid" {
        h4 class={h4Class} 'Columns'
        each el.columns as col, ci (ci) {
          .kv-props-column class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.4rem] kv:grid kv:gap-[0.3rem]" {
            label class={labelClass} {
              span 'Label'
              input class={fieldClass} value={tx(col.label)} oninput={(e) => editColumn(ci, { label: textValue(col.label, e.currentTarget.value) })}
            }
            label class={labelClass} {
              span 'Value'
              input class={fieldClass} value={col.value} oninput={(e) => editColumn(ci, { value: e.currentTarget.value })}
            }
            label class={labelClass} {
              span 'Cell'
              select class={fieldClass} value={col.cellType} onchange={(e) => editColumn(ci, { cellType: e.currentTarget.value })} {
                each cellTypes as t (t) {
                  option value={t} '{t}'
                }
              }
            }
            label.kv-props-check class={checkClass} {
              input type=checkbox checked={Boolean(col.required)} onchange={(e) => editColumn(ci, { required: e.currentTarget.checked })}
              span 'Required in each row'
            }
            if col.cellType === "dropdown" {
              ChoiceList defaultLocale={dl} items={col.choices ?? []} onchange={(items) => editColumn(ci, { choices: items })}
            }
            if col.cellType === "text" || col.cellType === "number" {
              ValidatorList(
                defaultLocale={dl}
                question={gridCellQuestion(el as Question, col as GridColumn)}
                items={(col.validators ?? []) as Validator[]}
                onchange={(items) => editColumn(ci, { validators: items })}
              )
            }
            button(
              class={buttonClass}
              type=button
              disabled={el.columns.length <= 1}
              onclick={() => set("columns", (el!.columns as Loose[]).filter((_, j) => j !== ci))}
            ) 'Remove column'
          }
        }
        button class={buttonClass} type=button onclick={addColumn} 'Add column'
      }
      if el.type === "file" {
        label class={labelClass} {
          span 'Accept'
          input(
            class={fieldClass}
            value={(el.accept ?? []).join(", ")}
            placeholder="image/*, .pdf"
            oninput={(e) => set("accept", e.currentTarget.value.split(",").map((s) => s.trim()).filter(Boolean))}
          )
        }
        label class={labelClass} {
          span 'Max size (bytes)'
          input class={fieldClass} type=number min=1 value={el.maxSize ?? ""} oninput={(e) => set("maxSize", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Max files'
          input class={fieldClass} type=number min=1 value={el.maxFiles ?? 1} oninput={(e) => set("maxFiles", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Camera (on phones)'
          select.kv-props-capture class={fieldClass} value={el.capture ?? ""} onchange={(e) => set("capture", e.currentTarget.value || undefined)} {
            option value="" 'Choose a file'
            option value=environment 'Back camera'
            option value=user 'Front camera'
          }
        }
        label class={labelClass} {
          span 'Shrink photos wider than (pixels)'
          input class={fieldClass} type=number min=100 max=8000 value={el.maxImageWidth ?? ""} oninput={(e) => set("maxImageWidth", num(e.currentTarget.value))}
        }
      }
      if el.type === "location" {
        label class={labelClass} {
          span 'Kind of place'
          select.kv-props-mode class={fieldClass} value={el.mode ?? "point"} onchange={(e) => set("mode", e.currentTarget.value)} {
            option value=point 'A point'
            option value=path 'A path'
            option value=area 'An area'
          }
        }
        if (el.mode ?? "point") === "point" {
          label class={labelClass} {
            span 'Least accurate position accepted (metres)'
            input class={fieldClass} type=number min=1 value={el.minAccuracy ?? ""} oninput={(e) => set("minAccuracy", num(e.currentTarget.value))}
          }
        }
      }
      if el.type === "recording" {
        label class={labelClass} {
          span 'Record'
          select.kv-props-media class={fieldClass} value={el.media ?? "audio"} onchange={(e) => set("media", e.currentTarget.value === 'audio' ? undefined : e.currentTarget.value)} {
            option value=audio 'Audio'
            option value=video 'Video'
          }
        }
        label class={labelClass} {
          span 'Longest recording (seconds)'
          input.kv-props-max-duration class={fieldClass} type=number min=1 max=3600 value={el.maxDuration ?? 120} oninput={(e) => set("maxDuration", num(e.currentTarget.value))}
        }
        label class={labelClass} {
          span 'Max size (bytes, empty for the default)'
          input class={fieldClass} type=number min=1 value={el.maxSize ?? ""} oninput={(e) => set("maxSize", num(e.currentTarget.value))}
        }
      }
      if el.type === "barcode" {
        label class={labelClass} {
          span 'Accepted formats (comma separated, empty for all)'
          input(
            class={fieldClass}
            value={(el.formats ?? []).join(", ")}
            placeholder="qr_code, ean_13"
            oninput={(e) => set("formats", e.currentTarget.value.split(",").map((s) => s.trim()).filter(Boolean))}
          )
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={el.allowTyped !== false} onchange={(e) => set("allowTyped", e.currentTarget.checked ? undefined : false)}
          span 'Allow typing the code'
        }
      }
      if el.type === "panel" {
        label.kv-props-check class={checkClass} {
          input(
            type=checkbox
            checked={Boolean(el.repeat)}
            disabled={repeatDepth >= 2 && !el.repeat}
            onchange={(e) => set("repeat", e.currentTarget.checked ? { min: 1 } : undefined)}
          )
          span 'Repeat (respondents add items)'
        }
        label.kv-props-check class={checkClass} {
          input type=checkbox checked={Boolean(el.randomize)} onchange={(e) => set("randomize", e.currentTarget.checked || undefined)}
          span 'Shuffle its questions'
        }
        label class={labelClass} {
          span 'A/B group'
          input class={fieldClass} value={el.randomGroup ?? ""} placeholder="Panels with this name: one is shown" oninput={(e) => set("randomGroup", e.currentTarget.value.trim() || undefined)}
        }
        if el.repeat {
          label class={labelClass} {
            span 'Min items'
            input class={fieldClass} type=number min=0 value={el.repeat.min ?? ""} oninput={(e) => setRepeat("min", num(e.currentTarget.value))}
          }
          label class={labelClass} {
            span 'Max items'
            input class={fieldClass} type=number min=1 value={el.repeat.max ?? ""} oninput={(e) => setRepeat("max", num(e.currentTarget.value))}
          }
          label class={labelClass} {
            span 'Count'
            input class={fieldClass} value={el.repeat.count ?? ""} placeholder={"{n}: follows an answer"} oninput={(e) => setRepeat("count", e.currentTarget.value)}
          }
          label class={labelClass} {
            span 'Repeat from'
            input class={fieldClass} value={el.repeat.from ?? ""} placeholder={"question id: one item per picked choice"} oninput={(e) => setRepeat("from", e.currentTarget.value)}
          }
          label class={labelClass} {
            span 'Layout'
            select class={fieldClass} value={el.repeat.layout ?? "list"} onchange={(e) => setRepeat("layout", e.currentTarget.value === "table" ? "table" : undefined)} {
              option value="list" 'List'
              option value="table" 'Table (one row per item)'
            }
          }
          label class={labelClass} {
            span 'Item title'
            input class={fieldClass} value={tx(el.repeat.itemTitle)} placeholder={"Item {n}"} oninput={(e) => setRepeat("itemTitle", e.currentTarget.value)}
          }
          label class={labelClass} {
            span 'Add button'
            input class={fieldClass} value={tx(el.repeat.addLabel)} placeholder="Add" oninput={(e) => setRepeat("addLabel", e.currentTarget.value)}
          }
        }
      }
      if quiz && el.type !== "panel" && el.type !== "computed" {
        h4 class={h4Class} 'Quiz'
        label class={labelClass} {
          span 'Correct answer'
          input.kv-props-correct class={fieldClass} placeholder={listTypes.includes(el.type) ? "a, b" : "value"} value={answerText(el.correctAnswer)} onchange={(e) => setCorrect(e.currentTarget.value)}
        }
        label class={labelClass} {
          span 'Points'
          input class={fieldClass} type=number min=0 value={el.points ?? ""} placeholder="1" oninput={(e) => set("points", num(e.currentTarget.value))}
        }
        if listTypes.includes(el.type) || el.type === "matrix" || el.type === "image-choice" {
          label.kv-props-check class={checkClass} {
            input type=checkbox checked={Boolean(el.partialCredit)} onchange={(e) => set("partialCredit", e.currentTarget.checked || undefined)}
            span 'Partial credit'
          }
        }
        label class={labelClass} {
          span 'If right'
          input class={fieldClass} value={el.feedback?.correct ?? ""} oninput={(e) => setFeedback("correct", e.currentTarget.value)}
        }
        label class={labelClass} {
          span 'If wrong'
          input class={fieldClass} value={el.feedback?.wrong ?? ""} oninput={(e) => setFeedback("wrong", e.currentTarget.value)}
        }
      }
      if el.type !== "panel" {
        h4 class={h4Class} 'Rules'
        ValidatorList defaultLocale={dl} question={el as Question} items={(el.validators ?? []) as Validator[]} onchange={(items) => set("validators", items)}
      }
      }
    }
  }
</template>
