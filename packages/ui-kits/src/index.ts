/**
 * UI kits for the survey form (M70): class maps for the renderer's `classes` option that style Kvesto's markup with
 * Tailwind CSS utilities, or with shadcn/ui's design tokens (`bg-primary`, `text-muted-foreground`, …). Use one
 * instead of `@kvesto/core/styles.css`:
 *
 *     mountSurvey(el, { survey, classes: tailwindKit })
 *
 * Tailwind builds only the classes it finds in your sources, so point it at this package (Tailwind v4):
 *
 *     @source "../node_modules/@kvesto/ui-kits/dist";
 */
import type { ClassMap } from "@kvesto/core";

/** A form control that is not a checkbox, radio, range or file input. */
const TEXT_INPUT = ".kv-survey input:not([type=radio]):not([type=checkbox]):not([type=range]):not([type=file]):not([name=website])";
const CONTROLS = `${TEXT_INPUT}, .kv-survey textarea, .kv-survey select`;
const PICKERS = ".kv-survey input[type=radio], .kv-survey input[type=checkbox]";
const BUTTONS = ".kv-survey button:not(.kv-next):not(.kv-start-button):not(.kv-tag-remove):not(.kv-hotspot-region)";
const PRIMARY = ".kv-survey .kv-next, .kv-survey .kv-start-button";

/** Each entry: what to match, the Tailwind classes, the shadcn/ui classes. */
const ENTRIES: [match: string, tailwind: string, shadcn: string][] = [
  ["kv-survey", "grid max-w-2xl gap-6 text-gray-900 dark:text-gray-100", "grid max-w-2xl gap-6 text-foreground"],
  ["kv-title", "text-2xl font-semibold tracking-tight", "text-2xl font-semibold tracking-tight"],
  ["kv-description", "text-gray-600 dark:text-gray-400", "text-muted-foreground"],
  ["kv-page-title", "text-xl font-semibold", "text-xl font-semibold"],
  ["kv-question", "[&:not([hidden])]:grid gap-2", "[&:not([hidden])]:grid gap-2"],
  ["kv-question-title", "font-medium leading-snug", "text-sm font-medium leading-snug"],
  ["kv-question-description", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-required", "ms-0.5 text-red-600 dark:text-red-400", "ms-0.5 text-destructive"],
  ["kv-error", "text-sm text-red-600 dark:text-red-400", "text-sm font-medium text-destructive"],
  ["kv-submit-error", "text-sm text-red-600 dark:text-red-400", "text-sm font-medium text-destructive"],
  ["kv-error-summary", "rounded-md border border-red-300 bg-red-50 p-4 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200", "rounded-md border border-destructive/50 p-4 text-destructive"],
  ["kv-error-summary-title", "font-semibold", "font-semibold"],
  ["kv-panel", "[&:not([hidden])]:grid gap-4 rounded-lg border border-gray-200 p-4 dark:border-gray-800", "[&:not([hidden])]:grid gap-4 rounded-lg border bg-card p-4 text-card-foreground"],
  ["kv-panel-title", "text-lg font-semibold", "text-lg font-semibold"],
  ["kv-panel-description", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-panel-body", "grid gap-4", "grid gap-4"],
  ["kv-block", "[&:not([hidden])]:grid gap-2", "[&:not([hidden])]:grid gap-2"],
  ["kv-choices", "grid gap-2", "grid gap-2"],
  ["kv-choice", "flex items-center gap-2 text-sm", "flex items-center gap-2 text-sm"],
  ["kv-other-text", "ms-6", "ms-6"],
  ["kv-select-all", "text-sm font-medium", "text-sm font-medium"],
  ["kv-image-choices", "grid grid-cols-2 gap-3 sm:grid-cols-3", "grid grid-cols-2 gap-3 sm:grid-cols-3"],
  ["kv-image-choice", "grid cursor-pointer gap-1 rounded-md border border-gray-200 p-2 dark:border-gray-800", "grid cursor-pointer gap-1 rounded-md border p-2"],
  ["kv-rating", "flex flex-wrap items-center gap-2", "flex flex-wrap items-center gap-2"],
  ["kv-rating-item", "flex min-w-10 flex-col items-center gap-1 rounded-md border border-gray-300 px-2 py-1 text-sm dark:border-gray-700", "flex min-w-10 flex-col items-center gap-1 rounded-md border border-input px-2 py-1 text-sm"],
  ["kv-rating-ends", "flex w-full justify-between text-sm text-gray-600 dark:text-gray-400", "flex w-full justify-between text-sm text-muted-foreground"],
  ["kv-slider", "grid gap-1", "grid gap-1"],
  ["kv-slider-value", "text-sm tabular-nums text-gray-600 dark:text-gray-400", "text-sm tabular-nums text-muted-foreground"],
  ["kv-matrix-scroll", "overflow-x-auto", "overflow-x-auto"],
  ["kv-matrix", "w-full border-collapse text-sm", "w-full border-collapse text-sm"],
  ["kv-grid", "w-full border-collapse text-sm", "w-full border-collapse text-sm"],
  [".kv-matrix th, .kv-matrix td, .kv-grid th, .kv-grid td", "border-b border-gray-200 px-2 py-2 dark:border-gray-800", "border-b px-2 py-2"],
  ["kv-multi-text", "grid gap-3", "grid gap-3"],
  ["kv-multi-text-item", "grid gap-1 text-sm", "grid gap-1 text-sm font-medium"],
  ["kv-tags", "flex flex-wrap gap-2", "flex flex-wrap gap-2"],
  ["kv-tag", "inline-flex items-center gap-1 rounded-full bg-gray-100 px-3 py-1 text-sm dark:bg-gray-800", "inline-flex items-center gap-1 rounded-full bg-secondary px-3 py-1 text-sm text-secondary-foreground"],
  ["kv-ranking", "grid gap-2", "grid gap-2"],
  ["kv-ranking-item", "flex items-center gap-2 rounded-md border border-gray-200 px-3 py-2 dark:border-gray-800", "flex items-center gap-2 rounded-md border px-3 py-2"],
  ["kv-ranking-hint", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-ranking-pos", "w-6 text-sm tabular-nums text-gray-600 dark:text-gray-400", "w-6 text-sm tabular-nums text-muted-foreground"],
  ["kv-repeat", "[&:not([hidden])]:grid gap-4", "[&:not([hidden])]:grid gap-4"],
  ["kv-repeat-items", "grid gap-4", "grid gap-4"],
  ["kv-repeat-item", "grid gap-3 rounded-lg border border-gray-200 p-4 dark:border-gray-800", "grid gap-3 rounded-lg border bg-card p-4"],
  ["kv-repeat-item-head", "flex items-center justify-between gap-2", "flex items-center justify-between gap-2"],
  ["kv-repeat-item-title", "font-medium", "font-medium"],
  ["kv-files", "grid gap-1 text-sm", "grid gap-1 text-sm"],
  ["kv-file", "flex items-center gap-2", "flex items-center gap-2"],
  ["kv-file-size", "text-gray-600 dark:text-gray-400", "text-muted-foreground"],
  ["kv-file-status", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-signature-pad", "rounded-md border border-gray-300 bg-white dark:border-gray-700", "rounded-md border border-input bg-background"],
  ["kv-signature-status", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-location-map", "h-72 w-full rounded-md border border-gray-300 dark:border-gray-700", "h-72 w-full rounded-md border border-input"],
  ["kv-location-status", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-barcode-status", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-recording-status", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-recording-actions", "flex flex-wrap gap-2", "flex flex-wrap gap-2"],
  ["kv-progress", "grid gap-1", "grid gap-1"],
  ["kv-progress-bar", "h-2 rounded-full bg-blue-600", "h-2 rounded-full bg-primary"],
  ["kv-progress-text", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-timer", "text-sm tabular-nums text-gray-600 dark:text-gray-400", "text-sm tabular-nums text-muted-foreground"],
  ["kv-nav", "flex items-center justify-between gap-2", "flex items-center justify-between gap-2"],
  ["kv-start", "grid gap-4", "grid gap-4"],
  ["kv-start-title", "text-2xl font-semibold", "text-2xl font-semibold"],
  ["kv-start-description", "text-gray-600 dark:text-gray-400", "text-muted-foreground"],
  ["kv-start-estimate", "text-sm text-gray-600 dark:text-gray-400", "text-sm text-muted-foreground"],
  ["kv-end", "grid gap-3 rounded-lg border border-gray-200 p-6 dark:border-gray-800", "grid gap-3 rounded-lg border bg-card p-6 text-card-foreground"],
  ["kv-end-title", "text-xl font-semibold", "text-xl font-semibold"],
  ["kv-completed", "grid gap-3", "grid gap-3"],
  ["kv-closed", "rounded-md border border-gray-200 p-4 text-gray-700 dark:border-gray-800 dark:text-gray-300", "rounded-md border p-4 text-muted-foreground"],
  ["kv-quiz-score", "text-lg font-semibold", "text-lg font-semibold"],
  ["kv-quiz-passed", "text-green-700 dark:text-green-400", "font-medium text-foreground"],
  ["kv-quiz-failed", "text-red-700 dark:text-red-400", "font-medium text-destructive"],
  ["kv-quiz-right", "text-green-700 dark:text-green-400", "text-foreground"],
  ["kv-quiz-wrong", "text-red-700 dark:text-red-400", "text-destructive"],
  ["kv-review", "grid gap-4", "grid gap-4"],
  ["kv-review-list", "grid gap-3", "grid gap-3"],
  ["kv-review-item", "grid gap-1 border-b border-gray-200 pb-3 dark:border-gray-800", "grid gap-1 border-b pb-3"],
  ["kv-review-question", "font-medium", "font-medium"],
  ["kv-review-empty", "text-gray-500", "text-muted-foreground"],
  ["kv-kiosk-warning", "fixed inset-x-4 bottom-4 flex items-center justify-between gap-4 rounded-md border border-amber-300 bg-amber-50 p-4 text-amber-900", "fixed inset-x-4 bottom-4 flex items-center justify-between gap-4 rounded-md border bg-popover p-4 text-popover-foreground shadow-md"],
  ["kv-loading", "text-gray-500", "text-muted-foreground"],
  ["kv-hp", "absolute -start-[10000px] h-px w-px overflow-hidden", "absolute -start-[10000px] h-px w-px overflow-hidden"],
  ["kv-hotspot", "relative inline-block max-w-full", "relative inline-block max-w-full"],
  ["kv-hotspot-region", "cursor-pointer rounded border-2 border-blue-600 [&:not(.kv-hotspot-picked)]:bg-blue-600/15 p-0", "cursor-pointer rounded border-2 border-primary [&:not(.kv-hotspot-picked)]:bg-primary/15 p-0"],
  ["kv-hotspot-picked", "bg-blue-600/45", "bg-primary/45"],
  ["kv-sr-only", "sr-only", "sr-only"],
  // Form controls have no classes of their own, so they are matched by selector.
  [
    CONTROLS,
    "w-full rounded-md border bg-white px-3 py-2 text-sm text-gray-900 shadow-sm placeholder:text-gray-400 [&:not([aria-invalid=true])]:border-gray-300 [&:not([aria-invalid=true])]:focus:border-blue-500 focus:outline-none focus:ring-2 [&:not([aria-invalid=true])]:focus:ring-blue-500/30 disabled:cursor-not-allowed disabled:opacity-50 dark:[&:not([aria-invalid=true])]:border-gray-700 dark:bg-gray-900 dark:text-gray-100",
    "flex h-9 w-full rounded-md border [&:not([aria-invalid=true])]:border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 [&:not([aria-invalid=true])]:focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
  ],
  [".kv-survey textarea", "min-h-24", "h-auto min-h-24 py-2"],
  [PICKERS, "size-4 accent-blue-600", "size-4 shrink-0 accent-primary"],
  [".kv-survey input[type=range]", "w-full accent-blue-600", "w-full accent-primary"],
  [".kv-survey input[type=file]", "block w-full text-sm file:me-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-2 file:text-sm file:font-medium hover:file:bg-gray-200 dark:file:bg-gray-800", "block w-full text-sm file:me-3 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-2 file:text-sm file:font-medium file:text-secondary-foreground hover:file:bg-secondary/80"],
  [".kv-survey input[aria-invalid=true], .kv-survey select[aria-invalid=true], .kv-survey textarea[aria-invalid=true]", "border-red-500 focus:border-red-500 focus:ring-red-500/30", "border-destructive focus-visible:ring-destructive"],
  [
    BUTTONS,
    "[&:not([hidden])]:inline-flex cursor-pointer items-center justify-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 shadow-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:pointer-events-none disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800",
    "[&:not([hidden])]:inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-md border border-input bg-background px-4 py-2 text-sm font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
  ],
  [
    PRIMARY,
    "[&:not([hidden])]:inline-flex cursor-pointer items-center justify-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:pointer-events-none disabled:opacity-50",
    "[&:not([hidden])]:inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
  ],
  [".kv-survey .kv-tag-remove", "cursor-pointer rounded-full px-1 text-gray-600 hover:text-gray-900 dark:text-gray-400", "cursor-pointer rounded-full px-1 text-muted-foreground hover:text-foreground"],
];

const kit = (index: 1 | 2): ClassMap => Object.fromEntries(ENTRIES.map((e) => [e[0], e[index]]));

/** Tailwind CSS utilities in plain colours (gray, blue, red), with `dark:` variants. */
export const tailwindKit: ClassMap = kit(1);

/** shadcn/ui's tokens (`background`, `primary`, `muted-foreground`, `destructive`, `ring`, …), so it follows your theme. */
export const shadcnKit: ClassMap = kit(2);

/** Every `kv-` class and selector the kits style, for checking a kit of your own against them. */
export const KIT_KEYS: readonly string[] = ENTRIES.map((e) => e[0]);

/** A kit with some entries changed: `extendKit(tailwindKit, { "kv-title": "text-4xl" })`. */
export function extendKit(base: ClassMap, changes: ClassMap): ClassMap {
  return { ...base, ...changes };
}
