// The hand-written part of docs/guide/format.md: one minimal valid element per type, the condition shapes and the
// mistakes models make. The tests check every example against `SurveySchema` (and every wrong form against the
// error or warning it is meant to cause), so this file can't drift from the format. The rest of the page is
// generated from the schema by write-format-doc.mjs.

const choices = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
];

/** What each question type is for, in a sentence. */
export const typeNotes = {
  text: "A one-line input. `inputType` makes it an email, number, date, time, url or phone field.",
  comment: "A multi-line text area.",
  "single-choice": "Pick one of the choices (radio buttons). The answer is the choice's `value`.",
  "multiple-choice": "Pick any number of the choices (checkboxes). The answer is a list of values.",
  dropdown: "Pick one of the choices from a list, which can be searched.",
  rating: "A scale of whole numbers, 1 to 5 by default. `min` 0 and `max` 10 with `metric: \"nps\"` is an NPS question.",
  boolean: "Yes or no. The answer is `true` or `false`.",
  matrix: "Rows of statements, each answered with one of the shared columns.",
  ranking: "Put the choices in order. The answer is every value, most preferred first.",
  file: "Upload files.",
  grid: "Rows of statements and columns that are inputs of their own type (text, number, dropdown, yes/no).",
  computed: "A read-only value worked out from earlier answers, such as a total.",
  "multi-text": "Several labelled text inputs in one question.",
  slider: "A number picked on a slider.",
  tags: "Pick several entries from a searchable list.",
  "image-choice": "Pick one or several pictures.",
  signature: "A signature drawn with a mouse, pen or finger.",
  location: "A point, a path or an area on a map.",
  recording: "An audio or video answer recorded in the browser.",
  barcode: "A barcode or QR code, scanned with the camera or typed.",
  "constant-sum": "Share a fixed number of points between options; the shares add up to `total`.",
  hotspot: "Click the parts of an image that apply, such as a body diagram.",
  "card-sort": "Sort cards into groups.",
  maxdiff: "In several sets of a few options, pick the best and the worst.",
};

/** One minimal valid question per built-in type, keyed by type. */
export const questionExamples = {
  text: { id: "name", type: "text", title: "Your name" },
  comment: { id: "feedback", type: "comment", title: "Any comments?" },
  "single-choice": { id: "favourite", type: "single-choice", title: "Favourite colour?", choices },
  "multiple-choice": { id: "colors", type: "multiple-choice", title: "Which colours do you like?", choices },
  dropdown: { id: "country", type: "dropdown", title: "Country", choices },
  rating: { id: "satisfaction", type: "rating", title: "How satisfied are you?", min: 1, max: 5 },
  boolean: { id: "subscribe", type: "boolean", title: "Send me updates?" },
  matrix: {
    id: "service",
    type: "matrix",
    title: "Rate our service",
    rows: [{ value: "speed", label: "Speed" }, { value: "tone", label: "Friendliness" }],
    columns: [{ value: "good", label: "Good" }, { value: "bad", label: "Bad" }],
  },
  ranking: { id: "priority", type: "ranking", title: "Put these in order", choices },
  file: { id: "cv", type: "file", title: "Upload your CV" },
  grid: {
    id: "order",
    type: "grid",
    title: "Your order",
    rows: [{ value: "r1", label: "Item 1" }],
    columns: [{ value: "qty", label: "Quantity", cellType: "number" }],
  },
  computed: { id: "total", type: "computed", title: "Total", expr: "{age} * 2" },
  "multi-text": {
    id: "contact",
    type: "multi-text",
    title: "Contact",
    items: [{ value: "first", label: "First name" }, { value: "last", label: "Last name" }],
  },
  slider: { id: "budget", type: "slider", title: "Budget", min: 0, max: 100, step: 5 },
  tags: { id: "skills", type: "tags", title: "Your skills", choices },
  "image-choice": {
    id: "pet",
    type: "image-choice",
    title: "Pick a pet",
    choices: [{ value: "cat", label: "Cat", imageUrl: "https://example.com/cat.png" }],
  },
  signature: { id: "sign", type: "signature", title: "Sign here" },
  location: { id: "where", type: "location", title: "Where are you?" },
  recording: { id: "voice", type: "recording", title: "Tell us in your own words" },
  barcode: { id: "code", type: "barcode", title: "Scan the code" },
  "constant-sum": { id: "split", type: "constant-sum", title: "Split 100 points", choices, total: 100 },
  hotspot: {
    id: "pain",
    type: "hotspot",
    title: "Where does it hurt?",
    image: "https://example.com/body.png",
    alt: "A body diagram",
    regions: [{ shape: "rect", value: "head", label: "Head", x: 10, y: 5, width: 20, height: 20 }],
  },
  "card-sort": {
    id: "sort",
    type: "card-sort",
    title: "Sort the cards",
    cards: choices,
    groups: [{ value: "g1", label: "Group 1" }, { value: "g2", label: "Group 2" }],
  },
  maxdiff: {
    id: "best-worst",
    type: "maxdiff",
    title: "Best and worst",
    choices: [...choices, { value: "c", label: "C" }, { value: "d", label: "D" }],
  },
};

/** The elements that are not questions, keyed by what they are called in the page. */
export const otherExamples = {
  panel: { id: "address", type: "panel", title: "Address", elements: [{ id: "street", type: "text", title: "Street" }] },
  content: { id: "intro", type: "content", markdown: "Thanks for **taking part**." },
  image: { id: "logo", type: "image", src: "https://example.com/logo.png", alt: "Our logo" },
};

/** A whole survey: the smallest one, and one with the usual extras. */
export const surveyExamples = {
  minimal: {
    schemaVersion: 1,
    id: "feedback",
    title: "Feedback",
    pages: [{ id: "p1", elements: [{ id: "name", type: "text", title: "Your name" }] }],
  },
};

/**
 * Conditions, which go in `visibleIf`, `requiredIf`, `enableIf`, `resetIf`, a choice's `visibleIf`, end screens and
 * triggers. They can only refer to earlier questions: the examples refer to a single-choice `color` and a number `age`.
 */
export const conditionExamples = [
  { title: "Compare an answer", example: { question: "color", op: "eq", value: "a" } },
  { title: "Is it answered", example: { question: "color", op: "notEmpty" } },
  { title: "One of several values", example: { question: "color", op: "in", value: ["a", "b"] } },
  { title: "An expression", example: { expr: "{color} = 'a' and {age} >= 18" } },
  { title: "Both", example: { all: [{ question: "color", op: "eq", value: "a" }, { question: "color", op: "notEmpty" }] } },
  { title: "Either", example: { any: [{ question: "color", op: "eq", value: "a" }, { question: "color", op: "eq", value: "b" }] } },
  { title: "Not", example: { not: { question: "color", op: "eq", value: "a" } } },
];

/**
 * The mistakes models make. `wrong` and `right` are elements that go in a page after a question `color` (a
 * single-choice with the values `a` and `b`). `outcome` is what the wrong form causes: `error` is a validation
 * error with a message that names the fix, `warning` is a property the format ignores (`kvesto validate` warns).
 */
export const mistakes = [
  {
    title: "Question types and field names from SurveyJS",
    why: "Kvesto's question types are `single-choice`, `multiple-choice`, `dropdown`, `text`, `comment`, `rating`, `boolean`… (not SurveyJS's `radiogroup`, `checkbox` or `tagbox`), and a question is named by its `id`, not `name`. The error suggests the real type.",
    outcome: "error",
    wrong: { type: "radiogroup", name: "pick", title: "Pick one", choices: [{ value: "a", label: "A" }] },
    right: { id: "pick", type: "single-choice", title: "Pick one", choices: [{ value: "a", label: "A" }] },
  },
  {
    title: "`isRequired` instead of `required`",
    why: "A property the format doesn't have is dropped without an error, so the question is not required. `kvesto validate`, `validate_survey` and the editor warn about it.",
    outcome: "warning",
    wrong: { id: "email", type: "text", title: "Email", isRequired: true },
    right: { id: "email", type: "text", title: "Email", required: true },
  },
  {
    title: "Text where a `{ \"label\" }` goes",
    why: "Choices, rows, columns and items are objects with a `value` (stored in answers) and a `label` (shown), never bare strings.",
    outcome: "error",
    wrong: { id: "size", type: "single-choice", title: "Size", choices: ["Small", "Large"] },
    right: {
      id: "size",
      type: "single-choice",
      title: "Size",
      choices: [{ value: "small", label: "Small" }, { value: "large", label: "Large" }],
    },
  },
  {
    title: "A condition written as a string",
    why: "A condition is an object. For an expression use `{ \"expr\": \"…\" }`, in which a question is written `{id}` and equality is `=`.",
    outcome: "error",
    wrong: { id: "why", type: "comment", title: "Why?", visibleIf: "{color} == 'a'" },
    right: { id: "why", type: "comment", title: "Why?", visibleIf: { question: "color", op: "eq", value: "a" } },
  },
  {
    title: "An id with spaces",
    why: "An id is letters, digits, `_` and `-`, up to 128 characters. Answers, conditions and expressions use it.",
    outcome: "error",
    wrong: { id: "first name", type: "text", title: "First name" },
    right: { id: "first-name", type: "text", title: "First name" },
  },
];
