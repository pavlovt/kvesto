import { isCustomQuestion, questionType, registeredQuestionTypes, type ElementInput, type QuestionType, type SurveyInput } from "@kvesto/core";
import { usedIds } from "./document.js";

/** What the palette can add: every question type, panels and repeating panels, and content blocks and images. */
export type PaletteKind = QuestionType | "panel" | "repeat" | "content" | "image" | "consent" | "phone" | "address" | "nps" | "csat" | "ces" | "likert";

export const QUESTION_TYPES: readonly QuestionType[] = [
  "text",
  "comment",
  "single-choice",
  "multiple-choice",
  "dropdown",
  "rating",
  "boolean",
  "matrix",
  "grid",
  "ranking",
  "file",
  "computed",
  "multi-text",
  "slider",
  "tags",
  "image-choice",
  "signature",
  "location",
  "barcode",
  "recording",
  "constant-sum",
  "hotspot",
  "card-sort",
  "maxdiff",
];

export const PALETTE: readonly { kind: PaletteKind; label: string }[] = [
  ...QUESTION_TYPES.map((kind) => ({ kind, label: kind })),
  { kind: "panel", label: "panel" },
  { kind: "repeat", label: "repeating panel" },
  { kind: "content", label: "text block" },
  { kind: "image", label: "image" },
  { kind: "consent", label: "consent" },
  { kind: "phone", label: "phone number" },
  { kind: "address", label: "address" },
  { kind: "nps", label: "NPS" },
  { kind: "csat", label: "CSAT" },
  { kind: "ces", label: "CES" },
  { kind: "likert", label: "Likert scale" },
];

/** The built-in palette plus every custom question type registered so far. */
export function palette(): { kind: PaletteKind; label: string }[] {
  const custom = registeredQuestionTypes().map((t) => ({ kind: t.type as PaletteKind, label: t.label ?? t.type }));
  return [...PALETTE.slice(0, QUESTION_TYPES.length), ...custom, ...PALETTE.slice(QUESTION_TYPES.length)];
}

const firstFree = (survey: SurveyInput, prefix: string, start: number) => {
  const ids = usedIds(survey);
  let n = start;
  while (ids.has(`${prefix}${n}`)) n++;
  return n;
};

const twoChoices = () => [
  { value: "a", label: "Option A" },
  { value: "b", label: "Option B" },
];

/** A new element of a kind, with sensible defaults and an id not yet used in `survey`. */
export function newElement(kind: PaletteKind, survey: SurveyInput): ElementInput {
  if (kind === "panel" || kind === "repeat") {
    const n = firstFree(survey, "panel", 1);
    const id = `panel${n}`;
    return kind === "panel"
      ? { id, type: "panel", title: `Group ${n}`, elements: [] }
      : { id, type: "panel", title: `Group ${n}`, repeat: { min: 1 }, elements: [{ id: `${id}-q1`, type: "text", title: "Name" }] };
  }
  if (kind === "content" || kind === "image") {
    const n = firstFree(survey, kind, 1);
    return kind === "content"
      ? { id: `content${n}`, type: "content", markdown: "Some **text** for respondents." }
      : { id: `image${n}`, type: "image", src: "https://example.com/image.png", alt: "Describe the image" };
  }
  const count = usedIds(survey).size - survey.pages.length;
  const n = firstFree(survey, "q", count + 1);
  const base = { id: `q${n}`, title: `Question ${n}` };
  // A consent checkbox: a yes/no question that has to be ticked; its title is what people agree to.
  if (kind === "consent") return { ...base, type: "boolean", title: "I agree to the processing of my answers as described in the privacy policy.", consent: true };
  // A phone number is a text question that stores the international form; an address is a multi-text with the usual parts.
  // Score presets: a rating on the standard scale, with the standard question and the `metric` that scores it.
  if (kind === "nps") return { ...base, title: "How likely are you to recommend us to a friend or colleague?", type: "rating", min: 0, max: 10, metric: "nps", lowLabel: "Not at all likely", highLabel: "Extremely likely" };
  if (kind === "csat") return { ...base, title: "How satisfied are you with our service?", type: "rating", min: 1, max: 5, metric: "csat", lowLabel: "Very dissatisfied", highLabel: "Very satisfied" };
  if (kind === "ces") return { ...base, title: "The company made it easy for me to handle my issue.", type: "rating", min: 1, max: 7, metric: "ces", lowLabel: "Strongly disagree", highLabel: "Strongly agree" };
  if (kind === "likert") return { ...base, title: "Statement to rate", type: "rating", min: 1, max: 5, metric: "likert", lowLabel: "Strongly disagree", highLabel: "Strongly agree" };
  if (kind === "phone") return { ...base, title: "Phone number", type: "text", inputType: "phone" };
  if (kind === "address") {
    const part = (value: string, label: string, autocomplete: string) => ({ value, label, autocomplete });
    return {
      ...base,
      title: "Address",
      type: "multi-text",
      items: [
        part("street", "Street and number", "street-address"),
        part("city", "City", "address-level2"),
        part("region", "Region", "address-level1"),
        part("postalCode", "Postal code", "postal-code"),
        part("country", "Country", "country-name"),
      ],
    };
  }
  if (isCustomQuestion({ type: kind })) {
    return { ...base, ...questionType(kind)?.editorDefaults, type: kind } as ElementInput;
  }
  switch (kind) {
    case "single-choice":
    case "multiple-choice":
    case "dropdown":
    case "ranking":
      return { ...base, type: kind, choices: twoChoices() };
    case "rating":
      return { ...base, type: kind, min: 1, max: 5 };
    case "matrix":
      return {
        ...base,
        type: kind,
        rows: [
          { value: "row1", label: "Statement 1" },
          { value: "row2", label: "Statement 2" },
        ],
        columns: [
          { value: "disagree", label: "Disagree" },
          { value: "neutral", label: "Neutral" },
          { value: "agree", label: "Agree" },
        ],
      };
    case "grid":
      return {
        ...base,
        type: kind,
        rows: [
          { value: "row1", label: "Item 1" },
          { value: "row2", label: "Item 2" },
        ],
        columns: [
          { value: "name", label: "Name", cellType: "text" },
          { value: "amount", label: "Amount", cellType: "number" },
        ],
      };
    case "file":
      return { ...base, type: kind, maxFiles: 1, maxSize: 5 * 1024 * 1024 };
    case "computed":
      return { ...base, title: `Result ${n}`, type: kind, expr: "0" };
    case "multi-text":
      return {
        ...base,
        type: kind,
        items: [
          { value: "first", label: "First name" },
          { value: "last", label: "Last name" },
        ],
      };
    case "location":
      return { ...base, type: kind, mode: "point" };
    case "constant-sum":
      return { ...base, type: kind, choices: twoChoices(), total: 100, unit: "%" };
    case "hotspot":
      return {
        ...base,
        type: kind,
        image: "https://example.com/image.png",
        alt: "Describe the image",
        regions: [{ shape: "rect", value: "area1", label: "Area 1", x: 10, y: 10, width: 30, height: 30 }],
      };
    case "card-sort":
      return {
        ...base,
        type: kind,
        cards: [
          { value: "card1", label: "Card 1" },
          { value: "card2", label: "Card 2" },
          { value: "card3", label: "Card 3" },
        ],
        groups: [
          { value: "group1", label: "Group 1" },
          { value: "group2", label: "Group 2" },
        ],
      };
    case "maxdiff":
      return {
        ...base,
        type: kind,
        choices: [
          { value: "a", label: "Option A" },
          { value: "b", label: "Option B" },
          { value: "c", label: "Option C" },
          { value: "d", label: "Option D" },
        ],
        sets: 5,
        perSet: 3,
      };
    case "slider":
      return { ...base, type: kind, min: 0, max: 100, step: 1 };
    case "tags":
      return { ...base, type: kind, choices: twoChoices(), allowCustom: true };
    case "image-choice":
      return {
        ...base,
        type: kind,
        choices: [
          { value: "a", label: "Option A", imageUrl: "https://example.com/a.png" },
          { value: "b", label: "Option B", imageUrl: "https://example.com/b.png" },
        ],
      };
    default:
      return { ...base, type: kind };
  }
}
