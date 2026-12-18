<script lang="ts">
  import { useLabels } from "../../labels.js";
  import type { DocumentState } from "../../doc/document.js";
  import { labelClass, checkClass, fieldClass, h3Class, num, nameList, type Loose } from "./shared.js";

  let {
    docState: view,
    tx,
    textValue,
    setSetting,
    capabilities,
  }: {
    capabilities?: { challenge?: boolean; mail?: boolean };
    docState: DocumentState;
    tx: (v: unknown) => string;
    textValue: (old: unknown, value: unknown) => unknown;
    setSetting: (key: string, value: unknown) => void;
  } = $props();
  const t = useLabels();
  const surveySettings = $derived(((view.survey as Loose).settings ?? {}) as Loose);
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
  /** Set (or with undefined, remove) one anti-spam setting; no settings left removes `antiSpam`. */
  function setAntiSpam(key: string, value: unknown) {
    const next: Loose = { ...(surveySettings.antiSpam ?? {}) };
    if (value === undefined) delete next[key];
    else next[key] = value;
    setSetting("antiSpam", Object.keys(next).length ? next : undefined);
  }
  const antiSpam = $derived((surveySettings.antiSpam ?? {}) as Loose);
  /** An ISO time as a datetime-local value, in this computer's time zone. */
  function localTime(iso: string | undefined): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }
  const isoTime = (local: string) => (local ? new Date(local).toISOString() : undefined);
</script>

<template lang="braceml">
  h3 class={h3Class} '{t("props.availability")}'
  label class={labelClass} {
    span '{t("props.opensAt")}'
    input class={fieldClass} type=datetime-local value={localTime(surveySettings.opensAt)} onchange={(e) => setSetting("opensAt", isoTime(e.currentTarget.value))}
  }
  label class={labelClass} {
    span '{t("props.closesAt")}'
    input class={fieldClass} type=datetime-local value={localTime(surveySettings.closesAt)} onchange={(e) => setSetting("closesAt", isoTime(e.currentTarget.value))}
  }
  label class={labelClass} {
    span '{t("props.maximumResponses")}'
    input class={fieldClass} type=number min=1 value={surveySettings.maxResponses ?? ""} oninput={(e) => setSetting("maxResponses", num(e.currentTarget.value))}
  }
  label class={labelClass} {
    span '{t("props.oneResponsePer")}'
    select class={fieldClass} value={surveySettings.oneResponsePer ?? ""} onchange={(e) => setSetting("oneResponsePer", e.currentTarget.value || undefined)} {
      option value="" '{t("props.noLimit")}'
      option value=browser '{t("props.browser")}'
      option value=respondent '{t("props.signedInRespondent")}'
    }
  }
  label.kv-props-check class={checkClass} {
    input type=checkbox checked={Boolean(surveySettings.reviewPage)} onchange={(e) => setSetting("reviewPage", e.currentTarget.checked || undefined)}
    span '{t("props.showAReviewPage")}'
  }
  label.kv-props-check class={checkClass} {
    input type=checkbox checked={Boolean(surveySettings.allowEdit)} onchange={(e) => setSetting("allowEdit", e.currentTarget.checked || undefined)}
    span '{t("props.respondentsCanEditA")}'
  }
  label class={labelClass} {
    span '{t("props.emailNewResponsesTo")}{capabilities?.mail === false ? " " + t("props.notOnThisServer") : ""}'
    input class={fieldClass} type=text disabled={capabilities?.mail === false} value={notifyTo()} onchange={(e) => setNotify({ to: e.currentTarget.value.split(",").map((a) => a.trim()).filter(Boolean) })}
  }
  label class={labelClass} {
    span '{t("props.thankYouEmailTo")}'
    select class={fieldClass} disabled={capabilities?.mail === false} value={surveySettings.autoresponder?.question ?? ""} onchange={(e) => setAuto(e.currentTarget.value ? { question: e.currentTarget.value } : undefined)} {
      option value="" '{t("props.nobody")}'
      each emailQuestions as q (q.id) {
        option value={q.id} '{q.title}'
      }
    }
  }
  if surveySettings.autoresponder {
    label class={labelClass} {
      span '{t("props.emailSubject")}'
      input class={fieldClass} type=text value={surveySettings.autoresponder.subject ?? ""} onchange={(e) => setAuto({ subject: e.currentTarget.value })}
    }
    label class={labelClass} {
      span '{t("props.emailMessage")}'
      textarea class={fieldClass} rows=3 value={surveySettings.autoresponder.message ?? ""} onchange={(e) => setAuto({ message: e.currentTarget.value })}
    }
    label.kv-props-check class={checkClass} {
      input type=checkbox checked={Boolean(surveySettings.autoresponder.includeAnswers)} onchange={(e) => setAuto({ includeAnswers: e.currentTarget.checked || undefined })}
      span '{t("props.includeTheirAnswers")}'
    }
  }
  label.kv-props-check class={checkClass} {
    input type=checkbox checked={Boolean(surveySettings.randomizePages)} onchange={(e) => setSetting("randomizePages", e.currentTarget.checked || undefined)}
    span '{t("props.shuffleThePagesThe")}'
  }
  label.kv-props-check class={checkClass} {
    input type=checkbox checked={Boolean(surveySettings.requireRespondent)} onchange={(e) => setSetting("requireRespondent", e.currentTarget.checked || undefined)}
    span '{t("props.onlySignedInRespondents")}'
  }
  label.kv-props-check class={checkClass} {
    input type=checkbox checked={Boolean(surveySettings.anonymous)} onchange={(e) => setSetting("anonymous", e.currentTarget.checked || undefined)}
    span '{t("props.anonymousKeepNoRespondent")}'
  }
  if surveySettings.anonymous {
    label class={labelClass} {
      span '{t("props.hiddenFieldsKeptWhen")}'
      input(
        class={fieldClass}
        placeholder="source, campaign"
        value={(surveySettings.anonymousHidden ?? []).join(", ")}
        onchange={(e) => setSetting("anonymousHidden", nameList(e.currentTarget.value))}
      )
    }
  }
  label class={labelClass} {
    span '{t("props.closedMessage")}'
    textarea class={fieldClass} rows=2 value={tx(surveySettings.closedMessage)} placeholder={t('props.thisSurveyIsClosed')} oninput={(e) => setSetting("closedMessage", e.currentTarget.value ? textValue(surveySettings.closedMessage, e.currentTarget.value) : undefined)}
  }
  h3 class={h3Class} '{t("props.privacyAndSpam")}'
  label class={labelClass} {
    span '{t("props.deleteResponsesAfterDays")}'
    input class={fieldClass} type=number min=1 max=36500 value={surveySettings.retentionDays ?? ""} oninput={(e) => setSetting("retentionDays", num(e.currentTarget.value))}
  }
  label.kv-props-check class={checkClass} {
    input type=checkbox checked={Boolean(antiSpam.honeypot)} onchange={(e) => setAntiSpam("honeypot", e.currentTarget.checked || undefined)}
    span '{t("props.honeypotRefuseResponsesThat")}'
  }
  label.kv-props-check class={checkClass} {
    input type=checkbox disabled={capabilities?.challenge === false} checked={Boolean(antiSpam.challenge)} onchange={(e) => setAntiSpam("challenge", e.currentTarget.checked || undefined)}
    span '{t("props.requireACaptchaChecked")}{capabilities?.challenge === false ? " " + t("props.notOnThisServer") : ""}'
  }
  label class={labelClass} {
    span '{t("props.minimumSecondsToAnswer")}'
    input class={fieldClass} type=number min=1 max=3600 value={antiSpam.minSeconds ?? ""} oninput={(e) => setAntiSpam("minSeconds", num(e.currentTarget.value))}
  }
  label class={labelClass} {
    span '{t("props.refuseDuplicateAnswersWithin")}'
    input class={fieldClass} type=number min=1 max=86400 value={antiSpam.duplicateWindow ?? ""} oninput={(e) => setAntiSpam("duplicateWindow", num(e.currentTarget.value))}
  }
</template>
