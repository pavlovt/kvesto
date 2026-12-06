import type { BarcodeQuestion, LocationAnswer, LocationQuestion } from "@kvesto/schema";

/** The most positions one location answer may hold. */
export const MAX_POSITIONS = 1000;

const GEOMETRY = { point: "Point", path: "LineString", area: "Polygon" } as const;

const isPosition = (p: unknown): p is number[] =>
  Array.isArray(p) && p.length >= 2 && p.length <= 3 && p.every((n) => typeof n === "number" && Number.isFinite(n)) && Math.abs(p[0]!) <= 180 && Math.abs(p[1]!) <= 90;

/** The error for an answer that isn't a valid GeoJSON geometry of the question's mode, or null. */
export function validateLocation(question: LocationQuestion, value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "Expected a location.";
  const v = value as Partial<LocationAnswer>;
  if (Object.keys(v).some((k) => k !== "type" && k !== "coordinates" && k !== "accuracy")) return "Expected a location.";
  if (v.type !== GEOMETRY[question.mode]) return `Expected a ${GEOMETRY[question.mode]} location.`;
  const c = v.coordinates;
  if (v.type === "Point") {
    if (!isPosition(c)) return "The point is not a valid longitude and latitude.";
  } else if (v.type === "LineString") {
    if (!Array.isArray(c) || c.length < 2 || c.length > MAX_POSITIONS || !c.every(isPosition)) return "The path needs 2 or more valid positions.";
  } else {
    const ring = Array.isArray(c) && c.length === 1 ? (c[0] as unknown) : null;
    if (!Array.isArray(ring) || ring.length < 4 || ring.length > MAX_POSITIONS || !ring.every(isPosition)) return "The area needs a ring of 4 or more valid positions.";
    const first = ring[0] as number[];
    const last = ring[ring.length - 1] as number[];
    if (first[0] !== last[0] || first[1] !== last[1]) return "The area's ring must end where it starts.";
  }
  if (v.accuracy !== undefined && (typeof v.accuracy !== "number" || !Number.isFinite(v.accuracy) || v.accuracy < 0)) return "The accuracy is not valid.";
  if (question.minAccuracy !== undefined && v.type === "Point" && v.accuracy !== undefined && v.accuracy > question.minAccuracy) {
    return `The position is not accurate enough (within ${question.minAccuracy} m is needed).`;
  }
  return null;
}

/** The error for an answer that isn't `{ text, format? }` with a format the question allows, or null. */
export function validateBarcode(question: BarcodeQuestion, value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "Expected a code.";
  const v = value as { text?: unknown; format?: unknown };
  if (Object.keys(v).some((k) => k !== "text" && k !== "format")) return "Expected a code.";
  if (typeof v.text !== "string" || v.text.trim() === "" || v.text.length > 500) return "The code must be 1 to 500 characters.";
  if (v.format !== undefined && (typeof v.format !== "string" || v.format.length > 40)) return "Expected a code.";
  if (v.format === undefined && question.allowTyped === false) return "This code must be scanned.";
  if (question.formats?.length && v.format !== undefined && !question.formats.includes(v.format as string)) return "This type of code isn't accepted.";
  return null;
}

/** A GeoJSON `Feature` for a location answer, or null when it isn't one. */
export function locationFeature(value: unknown, properties: Record<string, unknown> = {}): { type: "Feature"; geometry: { type: string; coordinates: unknown }; properties: Record<string, unknown> } | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Partial<LocationAnswer>;
  if (!v.type || !v.coordinates) return null;
  return { type: "Feature", geometry: { type: v.type, coordinates: v.coordinates }, properties: { ...properties, ...(v.accuracy !== undefined ? { accuracy: v.accuracy } : {}) } };
}

/** A short text for a location answer: "lat, lng (±n m)", or the shape and its number of points. */
export function formatLocation(value: unknown): string {
  const v = value as Partial<LocationAnswer> | undefined;
  if (!v || !v.type || !v.coordinates) return "";
  if (v.type === "Point") {
    const [lng, lat] = v.coordinates as number[];
    return `${lat!.toFixed(5)}, ${lng!.toFixed(5)}${v.accuracy !== undefined ? ` (±${Math.round(v.accuracy)} m)` : ""}`;
  }
  const n = v.type === "Polygon" ? ((v.coordinates as number[][][])[0]?.length ?? 0) : (v.coordinates as number[][]).length;
  return `${v.type}, ${n} points`;
}

/**
 * A map the host provides (the core bundles none and calls no tile server). `mount` draws it into `el`:
 * "point", "path" and "area" let the respondent place the answer and call `onChange`; "view" shows `features`
 * (the dashboard's map of many answers). Return `update` to be told when the answer changes from outside.
 */
export interface MapAdapter {
  mount(
    el: HTMLElement,
    options: {
      mode: "point" | "path" | "area" | "view";
      value?: LocationAnswer;
      features?: ReturnType<typeof locationFeature>[];
      onChange?(value: LocationAnswer | undefined): void;
    },
  ): { update?(value: LocationAnswer | undefined): void; destroy(): void };
}

/** What a barcode scan returns. */
export type ScanResult = { text: string; format?: string } | null;
