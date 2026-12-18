<script lang="ts">
  import { useLabels } from "../../labels.js";
  import { labelClass, checkClass, fieldClass, num, type Loose } from "./shared.js";

  let {
    el,
    set,
  }: {
    el: Loose;
    set: (key: string, value: unknown) => void;
  } = $props();
  const t = useLabels();
</script>

<template lang="braceml">
  if el.type === "file" {
    label class={labelClass} {
      span '{t("props.accept")}'
      input(
        class={fieldClass}
        value={(el.accept ?? []).join(", ")}
        placeholder="image/*, .pdf"
        oninput={(e) => set("accept", e.currentTarget.value.split(",").map((s) => s.trim()).filter(Boolean))}
      )
    }
    label class={labelClass} {
      span '{t("props.maxSizeBytes")}'
      input class={fieldClass} type=number min=1 value={el.maxSize ?? ""} oninput={(e) => set("maxSize", num(e.currentTarget.value))}
    }
    label class={labelClass} {
      span '{t("props.maxFiles")}'
      input class={fieldClass} type=number min=1 value={el.maxFiles ?? 1} oninput={(e) => set("maxFiles", num(e.currentTarget.value))}
    }
    label class={labelClass} {
      span '{t("props.cameraOnPhones")}'
      select.kv-props-capture class={fieldClass} value={el.capture ?? ""} onchange={(e) => set("capture", e.currentTarget.value || undefined)} {
        option value="" '{t("props.chooseAFile")}'
        option value=environment '{t("props.backCamera")}'
        option value=user '{t("props.frontCamera")}'
      }
    }
    label class={labelClass} {
      span '{t("props.shrinkPhotosWiderThan")}'
      input class={fieldClass} type=number min=100 max=8000 value={el.maxImageWidth ?? ""} oninput={(e) => set("maxImageWidth", num(e.currentTarget.value))}
    }
  }
  if el.type === "location" {
    label class={labelClass} {
      span '{t("props.kindOfPlace")}'
      select.kv-props-mode class={fieldClass} value={el.mode ?? "point"} onchange={(e) => set("mode", e.currentTarget.value)} {
        option value=point '{t("props.aPoint")}'
        option value=path '{t("props.aPath")}'
        option value=area '{t("props.anArea")}'
      }
    }
    if (el.mode ?? "point") === "point" {
      label class={labelClass} {
        span '{t("props.leastAccuratePositionAccepted")}'
        input class={fieldClass} type=number min=1 value={el.minAccuracy ?? ""} oninput={(e) => set("minAccuracy", num(e.currentTarget.value))}
      }
    }
  }
  if el.type === "recording" {
    label class={labelClass} {
      span '{t("props.record")}'
      select.kv-props-media class={fieldClass} value={el.media ?? "audio"} onchange={(e) => set("media", e.currentTarget.value === 'audio' ? undefined : e.currentTarget.value)} {
        option value=audio '{t("props.audio")}'
        option value=video '{t("props.video")}'
      }
    }
    label class={labelClass} {
      span '{t("props.longestRecordingSeconds")}'
      input.kv-props-max-duration class={fieldClass} type=number min=1 max=3600 value={el.maxDuration ?? 120} oninput={(e) => set("maxDuration", num(e.currentTarget.value))}
    }
    label class={labelClass} {
      span '{t("props.maxSizeBytesEmpty")}'
      input class={fieldClass} type=number min=1 value={el.maxSize ?? ""} oninput={(e) => set("maxSize", num(e.currentTarget.value))}
    }
  }
  if el.type === "barcode" {
    label class={labelClass} {
      span '{t("props.acceptedFormatsCommaSeparated")}'
      input(
        class={fieldClass}
        value={(el.formats ?? []).join(", ")}
        placeholder="qr_code, ean_13"
        oninput={(e) => set("formats", e.currentTarget.value.split(",").map((s) => s.trim()).filter(Boolean))}
      )
    }
    label.kv-props-check class={checkClass} {
      input type=checkbox checked={el.allowTyped !== false} onchange={(e) => set("allowTyped", e.currentTarget.checked ? undefined : false)}
      span '{t("props.allowTypingTheCode")}'
    }
  }
</template>
