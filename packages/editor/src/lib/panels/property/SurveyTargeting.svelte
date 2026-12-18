<script lang="ts">
  import { useLabels } from "../../labels.js";
  import type { DocumentState } from "../../doc/document.js";
  import { labelClass, checkClass, fieldClass, h3Class, num, type Loose } from "./shared.js";

  let {
    docState: view,
    setSetting,
  }: {
    docState: DocumentState;
    setSetting: (key: string, value: unknown) => void;
  } = $props();
  const t = useLabels();
  const surveySettings = $derived(((view.survey as Loose).settings ?? {}) as Loose);
  /** The in-app targeting rules (M57): one trigger per line as `event:name`, `url:/pricing*` or `segment:name`. */
  const targeting = $derived((surveySettings.targeting ?? {}) as Loose);
  const triggerLines = $derived(
    ((targeting.triggers ?? []) as Loose[]).map((trg) => (trg.type === "url" ? `url:${trg.match}` : `${trg.type}:${trg.name}`)).join("\n"),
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
</script>

<template lang="braceml">
  h3 class={h3Class} '{t("props.targeting")}'
  label class={labelClass} {
    span '{t("props.showInTheApp")}'
    textarea class={fieldClass} rows=3 value={triggerLines} onchange={(e) => setTriggers(e.currentTarget.value)}
  }
  if targeting.triggers {
    label class={labelClass} {
      span '{t("props.shareOfUsers0")}'
      input class={fieldClass} type=number min=0 max=1 step=0.05 value={targeting.sample ?? ""} oninput={(e) => setTargeting({ sample: num(e.currentTarget.value) })}
    }
    label class={labelClass} {
      span '{t("props.showAtMostThis")}'
      input class={fieldClass} type=number min=1 value={targeting.maxShows ?? ""} oninput={(e) => setTargeting({ maxShows: num(e.currentTarget.value) })}
    }
    label class={labelClass} {
      span '{t("props.daysBetweenShows")}'
      input class={fieldClass} type=number min=0 value={targeting.everyDays ?? ""} oninput={(e) => setTargeting({ everyDays: num(e.currentTarget.value) })}
    }
    label class={labelClass} {
      span '{t("props.daysToWaitAfter")}'
      input class={fieldClass} type=number min=0 value={targeting.waitDays ?? ""} oninput={(e) => setTargeting({ waitDays: num(e.currentTarget.value) })}
    }
    label class={labelClass} {
      span '{t("props.secondsOfDelay")}'
      input class={fieldClass} type=number min=0 value={targeting.delaySeconds ?? ""} oninput={(e) => setTargeting({ delaySeconds: num(e.currentTarget.value) })}
    }
    label.kv-props-check class={checkClass} {
      input type=checkbox checked={Boolean(targeting.allowNeverAgain)} onchange={(e) => setTargeting({ allowNeverAgain: e.currentTarget.checked })}
      span '{t("props.offerADoNot")}'
    }
    label.kv-props-check class={checkClass} {
      input type=checkbox checked={Boolean(targeting.overrideGlobalWait)} onchange={(e) => setTargeting({ overrideGlobalWait: e.currentTarget.checked })}
      span '{t("props.ignoreTheWaitingPeriod")}'
    }
  }
</template>
