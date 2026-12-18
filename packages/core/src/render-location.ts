import type { AnswerValue, BarcodeQuestion, LocationAnswer, LocationQuestion } from "@kvesto/schema";
import type { Labels } from "./i18n.js";
import { formatLocation, type MapAdapter, type ScanResult } from "./location.js";
import type { SurveyState } from "./model.js";

/** What the location and barcode questions need from the renderer. */
export interface CaptureContext {
  doc: Document;
  labels: Labels;
  mapAdapter?: MapAdapter;
  scanBarcode?: () => Promise<ScanResult>;
  geolocation?: Pick<Geolocation, "getCurrentPosition">;
  /** Registers something to run when the question's page is replaced or the survey is destroyed. */
  onDestroy?: (fn: () => void) => void;
}

interface Bound {
  get(state: SurveyState): AnswerValue | undefined;
  set(value: AnswerValue | undefined): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string> = {}, text?: string) => {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
};

/**
 * A location question. A point comes from the device's position (asked for only when the respondent presses the
 * button, so only while the question is shown) or from a pin on the host's map; a path or an area needs the map.
 */
export function renderLocation(ctx: CaptureContext, q: LocationQuestion, qid: string, wrap: HTMLElement, b: Bound): (state: SurveyState) => void {
  const { doc, labels } = ctx;
  const box = el(doc, "div", { class: "kv-location" });
  const status = el(doc, "p", { class: "kv-location-status", role: "status" });
  const clear = el(doc, "button", { type: "button", class: "kv-location-clear" }, labels.removeItem);
  clear.hidden = true;
  clear.addEventListener("click", () => {
    status.textContent = "";
    b.set(undefined);
  });
  let map: ReturnType<MapAdapter["mount"]> | undefined;

  if (q.mode === "point") {
    const geo = ctx.geolocation ?? (typeof navigator !== "undefined" ? navigator.geolocation : undefined);
    const locate = el(doc, "button", { type: "button", id: qid, class: "kv-location-locate" }, labels.locateMe);
    locate.disabled = !geo && !ctx.mapAdapter;
    locate.addEventListener("click", () => {
      if (!geo) return void (status.textContent = labels.locationUnavailable);
      status.textContent = labels.locating;
      locate.disabled = true;
      geo.getCurrentPosition(
        (pos) => {
          locate.disabled = false;
          const { latitude, longitude, accuracy } = pos.coords;
          if (q.minAccuracy !== undefined && accuracy > q.minAccuracy) {
            status.textContent = labels.locationInaccurate;
            return;
          }
          b.set({ type: "Point", coordinates: [longitude, latitude], accuracy });
        },
        (err) => {
          locate.disabled = false;
          status.textContent = err.code === 1 ? labels.locationDenied : labels.locationUnavailable;
        },
        { enableHighAccuracy: true, timeout: 20_000 },
      );
    });
    box.append(locate);
  } else if (!ctx.mapAdapter) {
    box.append(el(doc, "p", { class: "kv-location-needs-map" }, labels.locationNeedsMap));
  }
  if (ctx.mapAdapter) {
    const mapEl = el(doc, "div", { class: "kv-location-map" });
    box.append(mapEl);
    const mounted = ctx.mapAdapter.mount(mapEl, { mode: q.mode, onChange: (v) => b.set(v as AnswerValue | undefined) });
    map = mounted;
    ctx.onDestroy?.(() => mounted.destroy());
  }
  box.append(status, clear);
  wrap.append(box);

  let shown: unknown = Symbol();
  return (state) => {
    const v = b.get(state);
    if (v === shown) return;
    shown = v;
    const set = v !== undefined && v !== null;
    // A message about a refused or inaccurate position stays until there is an answer to show instead.
    if (set) status.textContent = formatLocation(v);
    clear.hidden = !set;
    map?.update?.(set ? (v as LocationAnswer) : undefined);
  };
}

/** The part of the BarcodeDetector API the scan uses. */
type Detector = new (options?: { formats?: string[] }) => { detect(image: ImageBitmap): Promise<{ rawValue: string; format: string }[]> };

/**
 * A barcode question: the host's `scanBarcode` hook first, then the browser's BarcodeDetector on a photo from the
 * camera, then typed entry.
 */
export function renderBarcode(ctx: CaptureContext, q: BarcodeQuestion, qid: string, wrap: HTMLElement, b: Bound): (state: SurveyState) => void {
  const { doc, labels } = ctx;
  const Detector = (globalThis as { BarcodeDetector?: Detector }).BarcodeDetector;
  const box = el(doc, "div", { class: "kv-barcode" });
  const status = el(doc, "p", { class: "kv-barcode-status", role: "status" });
  const found = (r: ScanResult) => {
    if (!r || !r.text) return void (status.textContent = labels.codeNotFound);
    status.textContent = "";
    b.set({ text: r.text, ...(r.format ? { format: r.format } : {}) });
  };
  const typed = el(doc, "input", { id: qid, type: "text", class: "kv-barcode-input", placeholder: labels.typeCode, "aria-labelledby": `${qid}-title`, autocomplete: "off" });
  typed.addEventListener("input", () => b.set(typed.value.trim() ? { text: typed.value.trim() } : undefined));

  if (ctx.scanBarcode || Detector) {
    const scan = el(doc, "button", { type: "button", class: "kv-barcode-scan" }, labels.scanCode);
    const photo = el(doc, "input", { type: "file", accept: "image/*", capture: "environment", hidden: "" });
    photo.addEventListener("change", async () => {
      const file = photo.files?.[0];
      photo.value = "";
      if (!file || !Detector) return;
      try {
        const bitmap = await createImageBitmap(file);
        const [hit] = await new Detector(q.formats?.length ? { formats: q.formats } : undefined).detect(bitmap);
        found(hit ? { text: hit.rawValue, format: hit.format } : null);
      } catch {
        found(null);
      }
    });
    scan.addEventListener("click", async () => {
      if (!ctx.scanBarcode) return photo.click();
      try {
        found(await ctx.scanBarcode());
      } catch {
        found(null);
      }
    });
    box.append(scan, photo);
  }
  // A code that must be scanned has no typed entry.
  if (q.allowTyped !== false || !(ctx.scanBarcode || Detector)) box.append(typed);
  box.append(status);
  wrap.append(box);

  return (state) => {
    const v = b.get(state) as { text?: string } | undefined;
    const text = v && typeof v === "object" && typeof v.text === "string" ? v.text : "";
    if (typed.value !== text && doc.activeElement !== typed) typed.value = text;
  };
}
