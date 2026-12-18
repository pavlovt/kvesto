/**
 * Built-in texts in several languages: the runner's buttons and messages
 * (`labels`) and the validation messages (`messages`). A locale falls back to
 * its language (`pt` for `pt-BR`), then to English, one text at a time, so a
 * pack may be partial. Add or override a pack with `addLocalePack`.
 */

/** The runner's own texts. `{n}` and `{total}` are filled in where noted. */
export const ENGLISH_LABELS = {
  next: "Next",
  prev: "Back",
  complete: "Submit",
  completed: "Thank you! Your response has been recorded.",
  /** The country list in front of a phone number, for screen readers. */
  phoneCountry: "Country code",
  /** The review page before submitting: its heading, the button that opens it, the link back to a page, and an empty answer. */
  reviewTitle: "Check your answers",
  review: "Review",
  reviewChange: "Change",
  reviewNoAnswer: "No answer",
  /** The unsubscribe screen of the hosted page: the button, and what follows (done, link no longer valid, failed). */
  unsubscribe: "Stop invitations and reminders for this survey",
  unsubscribed: "You won't get these messages any more.",
  unsubscribeInvalid: "This link doesn't work any more.",
  unsubscribeFailed: "Something went wrong. Please try again.",
  /** The hosted page when the survey can't be loaded, and its button. */
  loadFailed: "This survey could not be loaded.",
  retry: "Try again",
  /** The button on a start screen. */
  start: "Start",
  /** The time estimate on a start screen; `{n}` is the number of minutes. */
  estimateOne: "About 1 minute",
  estimateMany: "About {n} minutes",
  /** A link to the redirect address on an end screen, while the respondent waits for it. */
  redirecting: "Taking you on… Continue now",
  yes: "Yes",
  no: "No",
  moveUp: "Move up",
  moveDown: "Move down",
  keepOrder: "Keep this order",
  rankingHint: "Drag the items, or use the arrow buttons, to put them in order.",
  removeFile: "Remove",
  addItem: "Add",
  removeItem: "Remove",
  /** Title of each item of a repeating panel; `{n}` is the item number. */
  itemTitle: "Item {n}",
  uploading: "Uploading…",
  /** A slider nobody has moved yet. */
  notSet: "Not set",
  /** The list of picked tags, for screen readers. */
  selected: "Selected",
  clearSignature: "Clear",
  signed: "Signed.",
  /** Progress text; `{n}` is the current step or page, `{total}` how many there are. */
  progress: "{n} of {total}",
  progressLabel: "Progress",
  score: "Your score: {score} of {max}.",
  passed: "You passed.",
  failed: "You did not pass this time.",
  correctAnswer: "Correct answer: {answer}",
  yourAnswer: "Your answer: {answer}",
  timeLeft: "Time left: {time}",
  scoreLater: "Your score will be shared with you later.",
  errorSummary: "Please check these answers:",
  typeToSign: "Type your full name to sign",
  /** Announced after a ranking item moves. */
  rankPosition: "{item}: position {n} of {total}",
  /** Shown instead of the survey when it takes no responses, unless the survey sets `closedMessage`. */
  closedNotOpen: "This survey isn't open yet.",
  closedClosed: "This survey is closed.",
  closedFull: "This survey has all the responses it needs. Thank you!",
  closedAnswered: "You have already answered this survey. Thank you!",
  closedSignIn: "Please sign in to answer this survey.",
  /** Kiosk mode: shown shortly before an idle form starts over, and the button that keeps it. */
  kioskWarning: "This form will start over soon because it hasn't been used.",
  kioskContinue: "Keep going",
  /** Location and barcode questions. */
  locateMe: "Use my location",
  locating: "Finding your position…",
  locationDenied: "Access to your location was refused.",
  locationInaccurate: "The position isn't accurate enough. Move to an open area and try again.",
  locationUnavailable: "Your position isn't available.",
  locationNeedsMap: "This question needs a map, and none is set up.",
  scanCode: "Scan a code",
  codeNotFound: "No code was found. Type it instead.",
  typeCode: "Or type the code",
  /** A recording question (`{time}` and `{max}` are minutes and seconds, such as 0:42). */
  recordAudio: "Record",
  recordVideo: "Record video",
  recordAgain: "Record again",
  stopRecording: "Stop",
  deleteRecording: "Delete recording",
  recordingNow: "Recording… {time} of {max}",
  recorded: "Recorded.",
  recordingFailed: "Recording isn't possible: {error}",
  recordingUnsupported: "This browser can't record here. Choose a file instead.",
  chooseRecording: "Or choose a file",
  /** The consent checkbox's label. */
  agree: "I agree",
  /** The label of the "Other" choice, and the hint on its text box. */
  other: "Other",
  otherText: "Please specify",
  selectAll: "Select all",
  /** Rows a respondent adds to a grid: the row's name (`{n}` is its number) and the buttons. */
  gridRow: "Row {n}",
  addRow: "Add row",
  removeRow: "Remove row",
  /** A constant-sum question: how much is left to share (`{n}`), and that it is all shared. */
  sumLeft: "Left to share: {n}",
  sumDone: "All shared",
  sumOver: "Over by {n}",
  /** A card sort: the cards not in a group yet, the control that moves a card, and its first option. */
  cardsToSort: "Cards to sort",
  cardMoveTo: "Group for {card}",
  cardNoGroup: "Not sorted yet",
  /** A MaxDiff question: the heading of a set (`{n}` of `{total}`) and the two picks' default names. */
  maxdiffSet: "Set {n} of {total}",
  maxdiffBest: "Best",
  maxdiffWorst: "Worst",
  /** A hotspot question: tells the respondent what to do. */
  hotspotHint: "Click the areas that apply.",
};
export type Labels = typeof ENGLISH_LABELS;

/** Validation messages. `{name}` placeholders are filled in by `message()`. */
export const ENGLISH_MESSAGES = {
  required: "This question is required.",
  chooseOne: "Choose one of the options.",
  chooseMany: "Choose from the options.",
  rating: "Choose a rating from {min} to {max}.",
  yesNo: "Choose yes or no.",
  consent: "Please agree to continue.",
  matrixOne: "Choose one column in each row.",
  matrixMany: "Choose from the columns in each row.",
  matrixMissing: "Answer every row (missing: {rows}).",
  rank: "Rank every item exactly once.",
  pictureOne: "Choose one of the pictures.",
  pictureMany: "Choose from the pictures.",
  fileOne: "Attach only one file.",
  fileMax: "Attach at most {max} files.",
  fileType: '"{name}" is not an accepted file type.',
  fileSize: '"{name}" is larger than {size}.',
  uploadFailed: "Upload failed: {error}",
  readOnly: "This answer can't be changed.",
  invalid: "This answer is not valid.",
  format: "Enter a value in the expected format.",
  email: "Enter a valid email address.",
  url: "Enter a valid web address (http or https).",
  number: "Enter a number.",
  date: "Enter a date.",
  time: "Enter a time.",
  timeBetween: "Enter a time between {min} and {max}.",
  timeMin: "Enter a time at or after {min}.",
  timeMax: "Enter a time at or before {max}.",
  phone: "Enter a phone number with its country code, like +359 888 123 456.",
  maskPattern: "Enter a value like {pattern}.",
  maskDecimals: "Enter a number with at most {decimals} decimals.",
  numberRange: "Enter a number {bounds}.",
  dateBetween: "Enter a date between {min} and {max}.",
  dateMin: "Enter a date on or after {min}.",
  dateMax: "Enter a date on or before {max}.",
  length: "Enter {bounds} characters.",
  count: "{verb} {bounds} {unit}.",
  verbChoose: "Choose",
  verbAttach: "Attach",
  verbAnswer: "Answer",
  unitOption: "option",
  unitOptions: "options",
  unitFile: "file",
  unitFiles: "files",
  unitRow: "row",
  unitRows: "rows",
  boundsBetween: "between {min} and {max}",
  boundsExactly: "exactly {min}",
  boundsMin: "at least {min}",
  boundsMax: "at most {max}",
  slider: "Choose a value from {min} to {max}.",
  sliderStep: "Choose a value from {min} to {max} in steps of {step}.",
  tagsList: "Choose from the list.",
  tagsOnce: "Each entry can be added once.",
  tagsMax: "Add at most {max} entries.",
  fieldRequired: "{label} is required.",
  fieldNumber: "{label}: enter a number.",
  fieldEmail: "{label}: enter a valid email address.",
  repeatMin: "Add at least {n} {unit}.",
  repeatMax: "Add at most {n} {unit}.",
  gridMinRows: "Add at least {n} rows.",
  gridMaxRows: "Add at most {n} rows.",
  repeatExact: "Fill in exactly {n} {unit}.",
  unitItem: "item",
  unitItems: "items",
  cellText: "{row}, {column}: expected text.",
  cellNumber: "{row}, {column}: enter a number.",
  cellDropdown: "{row}, {column}: choose one of the options.",
  cellBoolean: "{row}, {column}: choose yes or no.",
  cellRequired: "{row}: {column} is required.",
  otherRequired: "Type your answer for “Other”.",
  exclusiveOnly: "“{choice}” can't be combined with other options.",
  choiceUnavailable: "“{choice}” isn't available.",
  sumShare: "{label}: enter a number of 0 or more.",
  sumTotal: "The shares must add up to {total} (they add up to {sum}).",
  hotspotOne: "Click one of the areas.",
  hotspotMany: "Click the areas that apply.",
  cardSort: "Put each card in one of the groups.",
  cardsMissing: "Put every card in a group (missing: {cards}).",
  maxdiffSets: "Pick the best and the worst in each set.",
  maxdiffMissing: "Answer every set.",
};
export type Messages = typeof ENGLISH_MESSAGES;
export type MessageKey = keyof Messages;

export interface LocalePack {
  labels?: Partial<Labels>;
  messages?: Partial<Messages>;
}

const packs: Record<string, LocalePack> = {
  en: { labels: ENGLISH_LABELS, messages: ENGLISH_MESSAGES },
};

/**
 * The locales with a built-in pack: they ship with the package, the root entry
 * registers them and each one can be imported from `@kvesto/core/locales/<l>`.
 * The runner entry only loads `en`.
 */
export const BUILTIN_LOCALES: readonly string[] = ["en", "bg", "de", "fr", "es", "it", "pt", "nl", "pl", "ru", "zh", "ja"];

/** Add or extend the texts of a locale. Later calls override earlier ones, key by key. */
export function addLocalePack(locale: string, pack: LocalePack): void {
  const current = packs[locale] ?? {};
  packs[locale] = {
    labels: { ...current.labels, ...pack.labels },
    messages: { ...current.messages, ...pack.messages },
  };
}

/** Locales to try, most specific first: `pt-BR`, `pt`, then English. */
function chain(locale: string | undefined): string[] {
  const out: string[] = [];
  if (locale) {
    out.push(locale);
    const lang = locale.split("-")[0]!;
    if (lang !== locale) out.push(lang);
  }
  out.push("en");
  return out;
}

/** The runner's texts for a locale, falling back key by key. */
export function labelsFor(locale?: string): Labels {
  const out = { ...ENGLISH_LABELS };
  for (const l of chain(locale).reverse()) Object.assign(out, packs[l]?.labels);
  return out;
}

const fill = (template: string, params: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));

/** A validation message in a locale, with its `{name}` placeholders filled in. */
export function message(locale: string | undefined, key: MessageKey, params: Record<string, string | number> = {}): string {
  for (const l of chain(locale)) {
    const t = packs[l]?.messages?.[key];
    if (t) return fill(t, params);
  }
  return fill(ENGLISH_MESSAGES[key], params);
}

/** "between 2 and 5", "at least 2", … in a locale. */
export function bounds(locale: string | undefined, min: number | string | undefined, max: number | string | undefined): string {
  if (min !== undefined && max !== undefined) {
    return min === max ? message(locale, "boundsExactly", { min }) : message(locale, "boundsBetween", { min, max });
  }
  if (min !== undefined) return message(locale, "boundsMin", { min });
  return message(locale, "boundsMax", { max: max! });
}

/**
 * Pick the locale to show a survey in: an opt-in `?lang=` URL parameter
 * first, then the browser's languages, then the survey's default. Only
 * locales the survey lists (in `locales`) are picked.
 */
export function detectLocale(
  survey: { defaultLocale?: string; locales?: string[] },
  { url, param = "lang", languages }: { url?: string | URL; param?: string; languages?: readonly string[] } = {},
): string {
  const fallback = survey.defaultLocale ?? "en";
  const offered = new Set([fallback, ...(survey.locales ?? [])]);
  const match = (tag: string | null | undefined) => {
    if (!tag) return undefined;
    if (offered.has(tag)) return tag;
    const lang = tag.split("-")[0]!;
    return offered.has(lang) ? lang : undefined;
  };
  if (url !== undefined) {
    const fromUrl = match(new URL(String(url), "http://x").searchParams.get(param));
    if (fromUrl) return fromUrl;
  }
  const browser = languages ?? (typeof navigator !== "undefined" ? navigator.languages : []);
  for (const tag of browser ?? []) {
    const m = match(tag);
    if (m) return m;
  }
  return fallback;
}

/** Languages written right to left, by their language subtag. */
const RTL_LANGUAGES = new Set(["ar", "he", "iw", "fa", "ur", "ps", "sd", "ug", "yi", "dv", "ckb", "ku-arab"]);

/** Is this locale (`ar`, `he-IL`, `fa_IR`) written right to left? Also true for a script subtag such as `ku-Arab`. */
export function isRtlLocale(locale: string | undefined): boolean {
  const [language = "", ...rest] = (locale ?? "").toLowerCase().replace(/_/g, "-").split("-");
  if (rest.some((part) => part === "arab" || part === "hebr" || part === "thaa" || part === "adlm")) return true;
  return RTL_LANGUAGES.has(language);
}
