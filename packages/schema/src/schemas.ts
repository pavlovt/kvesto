/**
 * The Kvesto survey JSON format.
 *
 * Every survey document carries a `schemaVersion`. Bump `SURVEY_SCHEMA_VERSION`
 * when the format changes in a breaking way and add a migration in `migrate.ts`.
 */
import { COUNTRY_DIAL } from "./phone.js";
import {
  REDIRECT_HOST_PATTERN,
  redirectHostAllowed,
  redirectHostOf,
} from "./redirect.js";
import { regexRisk } from "./regex.js";
import { ANSWER_LIMITS, answerLimitIssues, jsonDepthIssue, SURVEY_LIMITS, surveyLimitIssues } from "./limits.js";
import * as z from "zod";
import { isQuestion, walkElements } from "./elements.js";
import { textPlaceholders } from "./placeholders.js";
import { resolvedChoices } from "./choices.js";
import { LOCALE_PATTERN, type LocalizedText } from "./i18n.js";
import { ExpressionError, MAX_EXPRESSION_LENGTH, expressionRefs, parseExpression, type ExpressionRef } from "./expression.js";
import { explainChoice, explainChoices, explainCondition, explainElement, explainQuestion, explainText } from "./explain.js";

// In a browser Zod would test whether it may build its parsers with `new Function`. A page with a Content Security
// Policy (the hosted page, `/app`) refuses that, and the browser reports it as a violation on every load. So in a
// browser the parsers are never compiled; elsewhere (the server) they still are.
if (typeof document !== "undefined") z.config({ jitless: true });

export const SURVEY_SCHEMA_VERSION = 1 as const;

/** Text per locale: `{ "en": "Your name", "bg": "Вашето име" }`. */
export const LocalizedTextSchema = z
  .record(z.string().regex(LOCALE_PATTERN, "Use a locale code such as en or pt-BR"), z.string())
  .meta({ id: "LocalizedText" });

/**
 * Human-readable text shown to respondents (titles, descriptions, labels,
 * placeholders): a plain string in the survey's default locale, or an object
 * of strings per locale.
 */
export const DisplayTextSchema = z.union([z.string(), LocalizedTextSchema], { error: (iss) => explainText(iss.input) }).meta({ id: "DisplayText" });
/** Display text that must not be empty (in the default locale, or in some locale). */
export const RequiredDisplayTextSchema = z.union(
  [
    z.string().min(1),
    LocalizedTextSchema.refine((t) => Object.values(t).some((v) => v !== ""), "Text must not be empty"),
  ],
  { error: (iss) => (typeof iss.input === "string" ? "Text must not be empty" : explainText(iss.input)) },
).meta({ id: "RequiredDisplayText" });
/** Display text of at most `max` characters in each locale. */
const boundedText = (max: number) =>
  DisplayTextSchema.refine((t) => (typeof t === "string" ? [t] : Object.values(t)).every((v) => v.length <= max), {
    message: `Text is limited to ${max} characters`,
  });
export type DisplayText = z.infer<typeof DisplayTextSchema>;

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, '-' or '_'")
  .meta({ id: "Identifier" });

/** A literal a condition compares an answer with. */
export const ConditionValueSchema = z.union([z.string(), z.number(), z.boolean()]);

export const ConditionOperatorSchema = z.enum([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "notContains",
  "in",
  "notIn",
  "empty",
  "notEmpty",
]);

/** Compares the answer to one question (or one matrix row) with a value. */
export const ComparisonSchema = z.object({
  question: id.meta({ description: "The id of the question whose answer is compared." }),
  /** For matrix questions: the row whose answer is compared. */
  row: z.string().min(1).optional().meta({ description: "For matrix questions: the row whose answer is compared." }),
  /**
   * Inside a repeating panel: `"item"` compares the answer in the same item
   * (an earlier question of that panel), and `"parent"` the answer in the
   * item around it (when the panel is inside another repeating panel).
   * Without a scope, the question must be outside every repeating panel.
   */
  scope: z.enum(["item", "parent"]).optional().meta({ description: "Inside a repeating panel: `\"item\"` compares the answer in the same item (an earlier question of that panel), and `\"parent\"` the answer in the item around it (when the panel is inside another repeating panel)." }),
  op: ConditionOperatorSchema.meta({ description: "How to compare the answer with `value`." }),
  /** Omitted for `empty` / `notEmpty`; an array for `in` / `notIn`. */
  value: z.union([ConditionValueSchema, z.array(ConditionValueSchema)]).optional().meta({ description: "Omitted for `empty` / `notEmpty`; an array for `in` / `notIn`." }),
});

export type ConditionValue = z.infer<typeof ConditionValueSchema>;
export type ConditionOperator = z.infer<typeof ConditionOperatorSchema>;
export type Comparison = z.infer<typeof ComparisonSchema>;
/** A condition written in the expression language, e.g. `{ "expr": "{age} >= 18 and {role} = 'dev'" }`. */
export interface ExpressionCondition {
  expr: string;
}
export type Condition = Comparison | ExpressionCondition | { all: Condition[] } | { any: Condition[] } | { not: Condition };

/** Expression text that must parse. */
export const ExpressionTextSchema = z
  .string()
  .min(1)
  .max(MAX_EXPRESSION_LENGTH)
  .superRefine((text, ctx) => {
    try {
      parseExpression(text);
    } catch (e) {
      if (!(e instanceof ExpressionError)) throw e;
      ctx.addIssue({ code: "custom", message: `${e.message} (at character ${e.position + 1})` });
    }
  });

export const ExpressionConditionSchema = z.object({ expr: ExpressionTextSchema }).strict();

/**
 * Conditional logic as plain JSON data (never evaluated as code).
 *
 * - `{ "question": "role", "op": "eq", "value": "dev" }`
 * - `{ "all": [ ... ] }`, `{ "any": [ ... ] }`, `{ "not": { ... } }`
 *
 * A condition may only refer to questions that come earlier in the survey.
 */
export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union(
    [
      ComparisonSchema.strict(),
      ExpressionConditionSchema,
      z.object({ all: z.array(ConditionSchema).min(1) }).strict(),
      z.object({ any: z.array(ConditionSchema).min(1) }).strict(),
      z.object({ not: ConditionSchema }).strict(),
    ],
    { error: (iss) => explainCondition(iss.input, iss.errors) },
  ),
).meta({
  id: "Condition",
  description:
    "Conditional logic, only about earlier questions: { \"question\": \"role\", \"op\": \"eq\", \"value\": \"dev\" }, an expression { \"expr\": \"{age} >= 18\" }, or { \"all\": [...] }, { \"any\": [...] } or { \"not\": {...} } of conditions.",
});

/** An optional error message shown instead of the validator's default one. */
const validatorMessage = { message: DisplayTextSchema.optional() };
const bound = z.number().int().nonnegative();
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date");
const isoTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use an HH:mm time");

/** Longest regular expression accepted in a `pattern` validator. */
export const MAX_PATTERN_LENGTH = 500;

/** Text must match a regular expression (the whole answer, so `^`/`$` are implied). For text and comment. */
export const PatternValidatorSchema = z
  .object({
    type: z.literal("pattern"),
    pattern: z.string().min(1).max(MAX_PATTERN_LENGTH).meta({ description: "A regular expression the whole answer must match, such as \"^[A-Z]{3}$\"." }),
    /** Regular expression flags: any of `i`, `m`, `s`, `u`. */
    flags: z.string().regex(/^[imsu]*$/, "Use only the flags i, m, s and u").optional().meta({ description: "Regular expression flags: any of `i`, `m`, `s`, `u`." }),
    ...validatorMessage,
  })
  // With its flags: they change what the pattern matches, and so which patterns are slow (`a*A*x` with `i`).
  .superRefine((v, ctx) => {
    const risk = regexRisk(v.pattern, v.flags);
    if (risk) ctx.addIssue({ code: "custom", path: ["pattern"], message: risk });
  });

/** Number of characters. For text and comment. */
export const LengthValidatorSchema = z.object({
  type: z.literal("length"),
  min: bound.optional().meta({ description: "Fewest characters." }),
  max: bound.optional().meta({ description: "Most characters." }),
  ...validatorMessage,
});

/**
 * Allowed values. Numbers for ratings and `inputType: "number"` text,
 * YYYY-MM-DD dates for `inputType: "date"` text.
 */
export const RangeValidatorSchema = z.object({
  type: z.literal("range"),
  min: z.union([z.number(), isoDate, isoTime]).optional().meta({ description: "Lowest allowed number (or date, or time)." }),
  max: z.union([z.number(), isoDate, isoTime]).optional().meta({ description: "Highest allowed number (or date, or time)." }),
  ...validatorMessage,
});

/** How many options are picked (multiple choice), files attached, or matrix rows answered. */
export const CountValidatorSchema = z.object({
  type: z.literal("count"),
  min: bound.optional().meta({ description: "Fewest items picked." }),
  max: bound.optional().meta({ description: "Most items picked." }),
  ...validatorMessage,
});

/** A well-formed email address. For text. */
export const EmailValidatorSchema = z.object({ type: z.literal("email"), ...validatorMessage });

/** An absolute http(s) URL. For text. */
export const UrlValidatorSchema = z.object({ type: z.literal("url"), ...validatorMessage });

/**
 * An expression that must hold for the answer, e.g. `{end} > {start}` on the
 * `end` question. May use the question itself and earlier questions.
 */
export const ExpressionValidatorSchema = z.object({ type: z.literal("expression"), expr: ExpressionTextSchema, ...validatorMessage });

/**
 * A rule implemented by the host application: a function registered under
 * `name` with `createSurvey({ validators })` and the server's `createApp({ validators })`.
 */
export const CustomValidatorSchema = z.object({
  type: z.literal("custom"),
  name: id.meta({ description: "The name of a function registered with `createSurvey({ validators })`." }),
  /** Passed to the registered function as-is. */
  options: z.record(z.string(), z.unknown()).optional().meta({ description: "Passed to the registered function as-is." }),
  ...validatorMessage,
});

export const ValidatorSchema = z
  .discriminatedUnion("type", [
    PatternValidatorSchema,
    LengthValidatorSchema,
    RangeValidatorSchema,
    CountValidatorSchema,
    EmailValidatorSchema,
    UrlValidatorSchema,
    ExpressionValidatorSchema,
    CustomValidatorSchema,
  ])
  .meta({ id: "Validator", description: "A rule an answer must follow, checked by the runner and the server." });

export type Validator = z.infer<typeof ValidatorSchema>;
export type ValidatorType = Validator["type"];
export type PatternValidator = z.infer<typeof PatternValidatorSchema>;
export type RangeValidator = z.infer<typeof RangeValidatorSchema>;
export type CustomValidator = z.infer<typeof CustomValidatorSchema>;
export type ExpressionValidator = z.infer<typeof ExpressionValidatorSchema>;

const questionBase = {
  id: id.meta({ description: "Unique id of the question: letters, digits, '_' or '-' (at most 128), no spaces. Answers are keyed by it." }),
  title: RequiredDisplayTextSchema.meta({ description: "The question text shown to the respondent: a string, or one string per language such as { \"en\": \"Name\", \"de\": \"Name\" }." }),
  description: DisplayTextSchema.optional().meta({ description: "Optional help text under the title (a string or one string per language)." }),
  required: z.boolean().optional().meta({ description: "The respondent must answer this question. Default false." }),
  /** Show the question only while this condition holds. Hidden questions are not validated or submitted. */
  visibleIf: ConditionSchema.optional().meta({ description: "Show the question only while this condition holds. Hidden questions are not validated or submitted." }),
  /** Make the question required while this condition holds (in addition to `required`). */
  requiredIf: ConditionSchema.optional().meta({ description: "Make the question required while this condition holds (in addition to `required`)." }),
  /** Extra rules for a non-empty answer. Empty answers are only checked by `required`. */
  validators: z.array(ValidatorSchema).optional().meta({ description: "Extra rules for a non-empty answer. Empty answers are only checked by `required`." }),
  /** The starting answer. */
  // Lazy: the answer schemas are defined further down.
  defaultValue: z.lazy(() => ItemAnswerValueSchema).optional().meta({ description: "The starting answer." }),
  /** A starting answer worked out when the question is first shown, e.g. `"{price} * {quantity}"`. */
  defaultExpr: ExpressionTextSchema.optional().meta({ description: "A starting answer worked out when the question is first shown, e.g. `\"{price} * {quantity}\"`." }),
  /** Shown but not editable. The server refuses an answer that differs from the default. */
  readOnly: z.boolean().optional().meta({ description: "Shown but not editable. The server refuses an answer that differs from the default." }),
  /**
   * Personal data. The server masks the answer in response lists, exports and webhooks unless the caller may
   * `response:read-pii`.
   */
  pii: z.boolean().optional().meta({ description: "Personal data. The server masks the answer in response lists, exports and webhooks unless the caller may `response:read-pii`." }),
  /** An attention check (M79): a response that answers this otherwise is flagged `attentionFailed`. Never blocks a submission. */
  attentionCheck: z.object({ expected: z.lazy(() => ItemAnswerValueSchema) }).optional().meta({ description: "An attention check (M79): a response that answers this otherwise is flagged `attentionFailed`." }),
  /** Editable only while this condition holds; otherwise shown read-only. */
  enableIf: ConditionSchema.optional().meta({ description: "Editable only while this condition holds; otherwise shown read-only." }),
  /** Clear the answer whenever this condition becomes true (for example when an earlier choice changes). */
  resetIf: ConditionSchema.optional().meta({ description: "Clear the answer whenever this condition becomes true (for example when an earlier choice changes)." }),
  /** Quizzes: the right answer (a list for several choices, an object of row → column for a matrix). */
  correctAnswer: z.lazy(() => ItemAnswerValueSchema).optional().meta({ description: "Quizzes: the right answer (a list for several choices, an object of row → column for a matrix)." }),
  /** What a right answer is worth. Default 1. */
  points: z.number().nonnegative().optional().meta({ description: "What a right answer is worth. Default 1." }),
  /** Lists and matrices: points for each right part instead of all or nothing. */
  partialCredit: z.boolean().optional().meta({ description: "Lists and matrices: points for each right part instead of all or nothing." }),
  /** With partial credit: points taken off for each wrong choice (never below zero). */
  penalty: z.number().nonnegative().optional().meta({ description: "With partial credit: points taken off for each wrong choice (never below zero)." }),
  /** Shown after submitting, when the quiz shows correct answers. */
  feedback: z.object({ correct: DisplayTextSchema.optional(), wrong: DisplayTextSchema.optional() }).optional().meta({ description: "Shown after submitting, when the quiz shows correct answers." }),
};

export const ChoiceSchema = z.object({
  value: z.string({ error: (iss) => (iss.input === undefined ? 'Required: what answers store when this choice is picked, a short id such as "a"' : undefined) }).min(1).meta({ description: "What answers store when this choice is picked: a short id such as \"a\"." }),
  label: RequiredDisplayTextSchema.meta({ description: "The text shown to the respondent (a string or one string per language)." }),
  /** Assessments: what picking this choice scores. */
  score: z.number().optional().meta({ description: "Assessments: what picking this choice scores." }),
  /**
   * "None of the above": on a multiple-choice question, picking this choice clears the others and picking
   * another clears this one, and an answer that combines it with another choice is refused.
   */
  exclusive: z.boolean().optional().meta({ description: "\"None of the above\": on a multiple-choice question, picking this choice clears the others and picking another clears this one, and an answer that combines it with another choice is refused." }),
  /** Offer this choice (or matrix row or column) only while this condition holds. A hidden pick is dropped from the answer. */
  visibleIf: ConditionSchema.optional().meta({ description: "Offer this choice (or matrix row or column) only while this condition holds. A hidden pick is dropped from the answer." }),
  /** Show this choice, but not selectable, until this condition holds. */
  enableIf: ConditionSchema.optional().meta({ description: "Show this choice, but not selectable, until this condition holds." }),
  /** Keep this choice in its place when the question's choices are shuffled or sorted (`choicesOrder`). */
  pinned: z.boolean().optional().meta({ description: "Keep this choice in its place when the question's choices are shuffled or sorted (`choicesOrder`)." }),
}, { error: (iss) => (iss.code === "invalid_type" ? explainChoice(iss.input) : undefined) }).meta({ id: "Choice" });

/** The value an answer holds when the respondent picks the "Other" choice (see `other` on choice questions). */
export const OTHER_CHOICE = "_other" as const;
/** The answer key of the text typed into "Other": the question id plus this suffix. Ids cannot contain dots. */
export const OTHER_SUFFIX = ".other" as const;
/** Where the typed "Other" text of a question is kept in the answers. */
export const otherKey = (questionId: string): string =>
  `${questionId}${OTHER_SUFFIX}`;

/** An "Other" choice with a text box. */
export const OtherOptionSchema = z.object({
  /** The label of the choice. Default "Other". */
  label: DisplayTextSchema.optional().meta({ description: "The label of the choice. Default \"Other\"." }),
  /** The text must be filled in when "Other" is picked. */
  required: z.boolean().optional().meta({ description: "The text must be filled in when \"Other\" is picked." }),
});

/** Use one of the survey's shared `choiceLists` instead of listing the choices here. */
export const ChoiceListRefSchema = z.object({
  list: z.string().min(1).max(128).meta({ description: "The name of a list in the survey's `choiceLists`." }),
});
export type ChoiceListRef = z.infer<typeof ChoiceListRefSchema>;

/**
 * The choices of a question: written out, or a reference to a shared list (`{ "list": "countries" }`).
 * Typed as plain choices: references are replaced by the list's choices wherever a survey is run or checked
 * (`resolveChoiceLists`), so code that works on a resolved survey never sees one.
 */
const ChoicesSchema = z.union([z.array(ChoiceSchema), ChoiceListRefSchema], {
  error: (iss) => (Array.isArray(iss.input) || (typeof iss.input === "object" && iss.input !== null) ? (Array.isArray(iss.input) ? explainChoices(iss.input, iss.errors) : undefined) : explainChoices(iss.input)),
}) as unknown as z.ZodType<
  z.infer<typeof ChoiceSchema>[],
  z.input<typeof ChoiceSchema>[] | ChoiceListRef
>;

/**
 * Build a question's choices from an earlier choice, ranking or matrix question (a matrix gives its rows).
 * `selected` offers what was picked (for a matrix, the rows that were answered), `unselected` what was not,
 * `all` everything. A question whose source is hidden or unanswered has no picks: it offers nothing for
 * `selected`, and everything for `unselected`.
 */
export const ChoicesFromQuestionSchema = z.object({
  question: id.meta({ description: "The id of an earlier choice, ranking or matrix question." }),
  filter: z.enum(["selected", "unselected", "all"]).default("selected").meta({ description: "Which of its choices to offer: \"selected\" (default), \"unselected\" or \"all\"." }),
});

/**
 * Ask the host for the choices: a named source registered with `createSurvey({ choiceSources })` (a list of
 * countries, the cities of a region). `dependsOn` names earlier questions whose answers go to the source as
 * parameters; the choices are fetched again, and the picks that no longer apply cleared, when one of them changes.
 * The questions that depend on each other and the one that uses them are outside repeating panels.
 */
export const ChoicesFromSourceSchema = z.object({
  source: z
    .string()
    .regex(/^[A-Za-z][\w.-]{0,63}$/, "Use letters, digits, '.', '_' or '-'").meta({ description: "The name of a source registered with `createSurvey({ choiceSources })`." }),
  dependsOn: z.array(id).max(5).optional().meta({ description: "Earlier questions whose answers are passed to the source as parameters (at most 5)." }),
});

export const ChoicesFromSchema = z.union([
  ChoicesFromQuestionSchema,
  ChoicesFromSourceSchema,
]);
export type ChoicesFrom = z.infer<typeof ChoicesFromSchema>;

/** Options the single-choice, multiple-choice and dropdown questions share. */
const choiceOptions = {
  /** Take the choices from an earlier question instead of writing them (leave `choices` out). */
  choicesFrom: ChoicesFromSchema.optional().meta({ description: "Take the choices from an earlier question instead of writing them (leave `choices` out)." }),
  /** Add an "Other" choice with a text box. The typed text is kept under the answer key `<question id>.other`. */
  other: OtherOptionSchema.optional().meta({ description: "Add an \"Other\" choice with a text box. The typed text is kept under the answer key `<question id>.other`." }),
  /** How many columns to lay a long list of choices out in. */
  columns: z.number().int().min(1).max(6).optional().meta({ description: "How many columns to lay a long list of choices out in." }),
  /**
   * The order the choices are shown in: shuffled for each respondent (`random`), or sorted by label. Choices with
   * `pinned`, the "Other" choice and exclusive choices ("None of the above") keep their place.
   */
  choicesOrder: z.enum(["random", "asc", "desc"]).optional().meta({ description: "The order the choices are shown in: shuffled for each respondent (`random`), or sorted by label." }),
};

/** An image source: an http(s) URL, a relative path, or a `data:image/…` URL. Never `javascript:` and the like. */
export const ImageSourceSchema = z
  .string()
  .min(1)
  .max(2_000_000)
  .refine((src) => /^(https?:\/\/|data:image\/[a-z+.-]+[;,]|\/|\.{1,2}\/|[A-Za-z0-9_-][^:]*$)/i.test(src), {
    message: "Use an http(s) URL, a relative path or a data:image URL",
  });

/** A choice shown as a picture. The label is the picture's text alternative too. */
export const ImageChoiceSchema = ChoiceSchema.extend({ imageUrl: ImageSourceSchema });

/**
 * A mask shapes what the respondent types, and the stored answer is what they meant: for `pattern` the typed
 * characters without the literals (`"12345"` for `"99-999"`), for `number` and `currency` a number.
 * In a pattern, `9` is a digit, `a` a letter and `*` a letter or digit; anything else is shown as it is.
 */
export const MaskSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("pattern"),
    pattern: z
      .string()
      .min(1)
      .max(64)
      .regex(/[9a*]/, "A pattern needs at least one 9, a or *"),
  }),
  z.object({
    type: z.literal("number"),
    decimals: z.number().int().min(0).max(6).optional(),
    thousands: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("currency"),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, "Use an ISO 4217 code such as EUR"),
    decimals: z.number().int().min(0).max(6).optional(),
  }),
]);
export type Mask = z.infer<typeof MaskSchema>;

/** Phone numbers are stored in international form (`+359888123456`). */
export const PhoneOptionsSchema = z.object({
  /** Offer a list of countries (ISO 3166 codes) to pick the dial code from. Without it the number is typed with its `+`. */
  countries: z
    .array(z.string().regex(/^[A-Z]{2}$/))
    .min(1)
    .max(250)
    .optional(),
  /** The country selected first. */
  defaultCountry: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .optional(),
});
export type PhoneOptions = z.infer<typeof PhoneOptionsSchema>;

export const TextQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("text"),
  placeholder: DisplayTextSchema.optional().meta({ description: "Hint text shown in the empty input." }),
  inputType: z
    .enum(["text", "email", "number", "date", "time", "url", "tel", "phone"])
    .optional().meta({ description: "The kind of input: \"text\" (default), \"email\", \"number\", \"date\", \"time\", \"url\", \"tel\" or \"phone\"." }),
  /** Shape typing as it goes (a pattern, a number or an amount). The stored answer has no separators. */
  mask: MaskSchema.optional().meta({ description: "Shape typing as it goes (a pattern, a number or an amount). The stored answer has no separators." }),
  /** For `inputType: "phone"`: the countries to pick the dial code from, and the one to start with. */
  phone: PhoneOptionsSchema.optional().meta({ description: "For `inputType: \"phone\"`: the countries to pick the dial code from, and the one to start with." }),
  /**
   * The HTML `autocomplete` token, so browsers can fill personal data (WCAG 1.3.5), e.g. "name", "email",
   * "postal-code". Email, phone and URL inputs get one by default.
   */
  autocomplete: z.string().max(100).regex(/^[a-z0-9 -]+$/).optional().meta({ description: "The HTML `autocomplete` token, so browsers can fill personal data (WCAG 1.3.5), e.g. \"name\", \"email\", \"postal-code\"." }),
});

export const CommentQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("comment"),
  placeholder: DisplayTextSchema.optional().meta({ description: "Hint text shown in the empty input." }),
  rows: z.number().int().positive().optional().meta({ description: "Visible lines of the text area." }),
});

export const SingleChoiceQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("single-choice"),
  choices: ChoicesSchema.default([]).meta({ description: "The options: a list of { \"value\": \"a\", \"label\": \"A\" } (the value is what answers store), or { \"list\": \"name\" } for a shared choice list." }),
  ...choiceOptions,
});

export const MultipleChoiceQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("multiple-choice"),
  choices: ChoicesSchema.default([]).meta({ description: "The options: a list of { \"value\": \"a\", \"label\": \"A\" } (the value is what answers store), or { \"list\": \"name\" } for a shared choice list." }),
  ...choiceOptions,
  /** Add a "Select all" control. It is not stored as a value. */
  selectAll: z.boolean().optional().meta({ description: "Add a \"Select all\" control. It is not stored as a value." }),
});

export const DropdownQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("dropdown"),
  choices: ChoicesSchema.default([]).meta({ description: "The options: a list of { \"value\": \"a\", \"label\": \"A\" } (the value is what answers store), or { \"list\": \"name\" } for a shared choice list." }),
  other: choiceOptions.other,
  choicesFrom: choiceOptions.choicesFrom,
  choicesOrder: choiceOptions.choicesOrder,
  /** Type to filter the choices, for long lists. */
  searchable: z.boolean().optional().meta({ description: "Type to filter the choices, for long lists." }),
});

/** One input of a multi-text question. */
export const MultiTextItemSchema = z.object({
  value: z.string().min(1).meta({ description: "The key of this input in the answer." }),
  label: RequiredDisplayTextSchema.meta({ description: "The text shown next to the input (a string or one string per language)." }),
  inputType: z.enum(["text", "number", "email", "tel", "url", "date"]).optional().meta({ description: "The kind of input: \"text\" (default), \"number\", \"email\", \"tel\", \"url\" or \"date\"." }),
  /** This input must be filled in whenever the question is answered (or required). */
  required: z.boolean().optional().meta({ description: "This input must be filled in whenever the question is answered (or required)." }),
  /**
   * The HTML `autocomplete` token, so browsers can fill personal data (WCAG 1.3.5), e.g. "name", "email",
   * "postal-code". Email, phone and URL inputs get one by default.
   */
  autocomplete: z.string().max(100).regex(/^[a-z0-9 -]+$/).optional().meta({ description: "The HTML `autocomplete` token, so browsers can fill personal data (WCAG 1.3.5), e.g. \"name\", \"email\", \"postal-code\"." }),
});

/** Several labelled inputs in one question. Answer: `{ [itemValue]: string }`. */
export const MultiTextQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("multi-text"),
  items: z.array(MultiTextItemSchema).min(1).meta({ description: "The inputs, at least one: [{ \"value\": \"first\", \"label\": \"First name\" }]. The answer is keyed by value." }),
});

/** A number picked on a slider. Answer: a number. */
export const SliderQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("slider"),
  min: z.number().default(0).meta({ description: "Lowest value. Default 0." }),
  max: z.number().default(100).meta({ description: "Highest value. Default 100." }),
  step: z.number().positive().default(1).meta({ description: "Size of one step. Default 1." }),
  /** Shown after the value, such as "%" or "km". */
  unit: DisplayTextSchema.optional().meta({ description: "Shown after the value, such as \"%\" or \"km\"." }),
});

/** Pick several from a searchable list, optionally adding your own. Answer: choice values (and typed entries). */
export const TagsQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("tags"),
  choices: z.array(ChoiceSchema).min(1).meta({ description: "The entries to pick from, at least one: [{ \"value\": \"a\", \"label\": \"A\" }]." }),
  /** Let respondents add entries that aren't in the list. */
  allowCustom: z.boolean().optional().meta({ description: "Let respondents add entries that aren't in the list." }),
  /** Most entries. */
  maxTags: z.number().int().positive().optional().meta({ description: "Most entries." }),
});

/** Choose pictures. Answer: a choice value, or several with `multiple`. */
export const ImageChoiceQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("image-choice"),
  choices: z.array(ImageChoiceSchema).min(1).meta({ description: "The pictures, at least one: [{ \"value\": \"a\", \"label\": \"Cat\", \"imageUrl\": \"https://example.com/cat.png\" }]. The label is the text alternative." }),
  multiple: z.boolean().optional().meta({ description: "Let the respondent pick several pictures." }),
});

/**
 * A standard score the dashboard works out for a rating question: `nps` (0 to 10: % promoters minus % detractors),
 * `csat` (% of the top two points), `ces` (the average, on 1 to 7) and `likert` (% agreeing in the top two points
 * and % disagreeing in the bottom two). The scale has to be the usual one for nps, csat and ces.
 */
export const RatingMetricSchema = z.enum(["nps", "csat", "ces", "likert"]);
export type RatingMetric = z.infer<typeof RatingMetricSchema>;
/** The scale each metric is defined on (a Likert scale may have any length of 3 or more). */
export const RATING_METRIC_SCALES: Record<"nps" | "csat" | "ces", [number, number]> = { nps: [0, 10], csat: [1, 5], ces: [1, 7] };

export const RatingQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("rating"),
  min: z.number().int().default(1).meta({ description: "Lowest point of the scale. Default 1." }),
  max: z.number().int().default(5).meta({ description: "Highest point of the scale. Default 5." }),
  /** Report a standard score for this question (see `RatingMetricSchema`). */
  metric: RatingMetricSchema.optional().meta({ description: "Report a standard score for this question: \"nps\" (0 to 10), \"csat\", \"ces\" or \"likert\"." }),
  /** What the lowest and highest points mean ("Not at all likely", "Extremely likely"). */
  lowLabel: DisplayTextSchema.optional().meta({ description: "What the lowest point means, such as \"Not at all likely\"." }),
  highLabel: DisplayTextSchema.optional().meta({ description: "What the highest point means, such as \"Extremely likely\"." }),
});

export const BooleanQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("boolean"),
  labelTrue: DisplayTextSchema.optional().meta({ description: "Text of the yes option (a string or one per language)." }),
  labelFalse: DisplayTextSchema.optional().meta({ description: "Text of the no option (a string or one per language)." }),
  /**
   * A consent checkbox: the title is what the respondent agrees to. It must be ticked before the survey can be
   * submitted, and the server records the text and the time with the response (`meta.consent`).
   */
  consent: z.boolean().optional().meta({ description: "A consent checkbox: the title is what the respondent agrees to. It must be ticked before the survey can be submitted, and the server records the text and the time with the response (`meta.consent`)." }),
});

/**
 * A grid: each row is a statement, each column is one of a shared set of answers.
 * Answer: `{ [rowValue]: columnValue }`, or `{ [rowValue]: columnValue[] }` with `multiple`.
 * `required` means every row must be answered.
 */
export const MatrixQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("matrix"),
  rows: z.array(ChoiceSchema).min(1).meta({ description: "The statements, one per row, at least one: [{ \"value\": \"service\", \"label\": \"Service\" }]." }),
  columns: z.array(ChoiceSchema).min(1).meta({ description: "The answers every row chooses from, at least one: [{ \"value\": \"good\", \"label\": \"Good\" }]." }),
  /** Allow several columns per row (checkboxes instead of radio buttons). */
  multiple: z.boolean().optional().meta({ description: "Allow several columns per row (checkboxes instead of radio buttons)." }),
});

/** One column of a grid question: what kind of input each cell of the column has. */
export const GridColumnSchema = z.object({
  value: z.string().min(1).meta({ description: "The key of this column in the answer." }),
  label: RequiredDisplayTextSchema.meta({ description: "The column heading (a string or one string per language)." }),
  /** The input in each cell. */
  cellType: z.enum(["text", "number", "dropdown", "boolean"]).meta({ description: "The input in each cell." }),
  /** The options of a `dropdown` column. */
  choices: z.array(ChoiceSchema).min(1).optional().meta({ description: "The options of a `dropdown` column." }),
  /** Every row the respondent fills in must have this column too. */
  required: z.boolean().optional().meta({ description: "Every row the respondent fills in must have this column too." }),
  /** Rules for each non-empty cell (pattern and length for text, range for number). */
  validators: z.array(ValidatorSchema).optional().meta({ description: "Rules for each non-empty cell (pattern and length for text, range for number)." }),
});

/**
 * A grid of inputs: each row is a statement, each column an input of its own type.
 * Answer: `{ [rowValue]: { [columnValue]: string | number | boolean } }`.
 * `required` means at least one row filled in; a `required` column must be filled in every row that is.
 */
export const GridQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("grid"),
  /** The fixed rows. May be empty when respondents add their own with `addRows`. */
  rows: z.array(ChoiceSchema).default([]).meta({ description: "The fixed rows. May be empty when respondents add their own with `addRows`." }),
  columns: z.array(GridColumnSchema).min(1).meta({ description: "The columns, each with the kind of input in its cells: [{ \"value\": \"qty\", \"label\": \"Quantity\", \"cellType\": \"number\" }]." }),
  /** Let respondents add rows of their own. Their rows are keyed by generated ids (`r1`, `r2`, …). */
  addRows: z.boolean().optional().meta({ description: "Let respondents add rows of their own. Their rows are keyed by generated ids (`r1`, `r2`, …)." }),
  /** With `addRows`: the runner starts with this many added rows, and answers need at least this many. */
  minRows: z.number().int().nonnegative().optional().meta({ description: "With `addRows`: the runner starts with this many added rows, and answers need at least this many." }),
  /** With `addRows`: most rows a respondent can add. */
  maxRows: z.number().int().positive().optional().meta({ description: "With `addRows`: most rows a respondent can add." }),
  /** Text of the add button. */
  addRowLabel: DisplayTextSchema.optional().meta({ description: "Text of the add button." }),
});

/** Order a list of choices. Answer: every choice value, most preferred first. */
export const RankingQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("ranking"),
  choices: z.array(ChoiceSchema).min(2).meta({ description: "The items to put in order, at least two: [{ \"value\": \"a\", \"label\": \"A\" }]." }),
});

/**
 * Share a fixed number of points between options (a constant sum): the shares must add up to `total`.
 * Answer: `{ [choiceValue]: share }`, the shares as numbers in text form, like a number input of a multi-text question.
 */
export const ConstantSumQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("constant-sum"),
  choices: z.array(ChoiceSchema).min(2).meta({ description: "The options that share the total, at least two: [{ \"value\": \"a\", \"label\": \"A\" }]." }),
  /** What the shares add up to. Default 100. */
  total: z.number().positive().default(100).meta({ description: "What the shares add up to. Default 100." }),
  /** Shown after each share, such as "%" or "points". */
  unit: DisplayTextSchema.optional().meta({ description: "Shown after each share, such as \"%\" or \"points\"." }),
});

const percent = z.number().min(0).max(100);

/** A clickable area of a hotspot image, in percent of the image's width and height. */
export const HotspotRegionSchema = z.discriminatedUnion("shape", [
  z.object({
    shape: z.literal("rect"),
    value: z.string().min(1),
    label: RequiredDisplayTextSchema,
    /** The top-left corner. */
    x: percent,
    y: percent,
    width: percent.refine((n) => n > 0, "width must be above 0"),
    height: percent.refine((n) => n > 0, "height must be above 0"),
  }),
  z.object({
    shape: z.literal("circle"),
    value: z.string().min(1),
    label: RequiredDisplayTextSchema,
    /** The centre, and the radius in percent of the image's width. */
    x: percent,
    y: percent,
    radius: percent.refine((n) => n > 0, "radius must be above 0"),
  }),
]);
export type HotspotRegion = z.infer<typeof HotspotRegionSchema>;

/**
 * Click the parts of an image that apply (a hotspot): a body diagram, a floor plan, a screenshot. Each region has a
 * label, which is also its text alternative, so the question works with a keyboard and a screen reader.
 * Answer: a region value, or a list of them with `multiple`.
 */
export const HotspotQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("hotspot"),
  image: ImageSourceSchema.meta({ description: "The picture: an http(s) URL, a relative path or a data:image URL." }),
  /** Describes the image for screen readers. */
  alt: DisplayTextSchema.meta({ description: "Describes the image for screen readers." }),
  regions: z.array(HotspotRegionSchema).min(1).meta({ description: "The clickable areas, in percent of the image: [{ \"shape\": \"rect\", \"value\": \"head\", \"label\": \"Head\", \"x\": 10, \"y\": 5, \"width\": 20, \"height\": 20 }]." }),
  multiple: z.boolean().optional().meta({ description: "Let the respondent pick several regions." }),
});

/**
 * Sort cards into groups (a closed card sort). Answer: `{ [cardValue]: groupValue }`. With `required`, every card has
 * to be in a group.
 */
export const CardSortQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("card-sort"),
  cards: z.array(ChoiceSchema).min(2).meta({ description: "The cards to sort, at least two: [{ \"value\": \"a\", \"label\": \"A\" }]." }),
  groups: z.array(ChoiceSchema).min(2).meta({ description: "The groups to sort the cards into, at least two: [{ \"value\": \"g1\", \"label\": \"Group 1\" }]." }),
});

/**
 * MaxDiff: in each of several sets of a few options, pick the best and the worst. The runner makes the sets (each option
 * appears about equally often, never twice in a set). Answer: `{ [setNumber]: [best, worst, ...the others shown] }`, with
 * the sets numbered from 1, so what each person saw is kept with what they chose.
 */
export const MaxDiffQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("maxdiff"),
  choices: z.array(ChoiceSchema).min(3).meta({ description: "The options to compare, at least three: [{ \"value\": \"a\", \"label\": \"A\" }]." }),
  /** How many sets a respondent answers. Default 8. */
  sets: z.number().int().min(1).max(30).default(8).meta({ description: "How many sets a respondent answers. Default 8." }),
  /** How many options each set shows. Default 4. */
  perSet: z.number().int().min(3).max(7).default(4).meta({ description: "How many options each set shows. Default 4." }),
  /** Labels for the two picks. Default "Best" and "Worst". */
  bestLabel: DisplayTextSchema.optional().meta({ description: "Label of the best pick. Default \"Best\"." }),
  worstLabel: DisplayTextSchema.optional().meta({ description: "Label of the worst pick. Default \"Worst\"." }),
});

/**
 * File upload. Files go through the storage adapter's `uploadFile`; without one
 * they are embedded in the answer as data URLs.
 */
export const FileQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("file"),
  /** Accepted MIME types or extensions, e.g. ["image/*", "application/pdf", ".csv"]. Default: anything. */
  accept: z.array(z.string().min(1)).optional().meta({ description: "Accepted MIME types or extensions, e.g. [\"image/*\", \"application/pdf\", \".csv\"]. Default: anything." }),
  /** Maximum size per file in bytes. */
  maxSize: z.number().int().positive().optional().meta({ description: "Maximum size per file in bytes." }),
  /** How many files a respondent may attach. Default 1. */
  maxFiles: z.number().int().positive().default(1).meta({ description: "How many files a respondent may attach. Default 1." }),
  /** Open the camera on a phone: `"environment"` (the back camera) or `"user"` (the front one). */
  capture: z.enum(["environment", "user"]).optional().meta({ description: "Open the camera on a phone: `\"environment\"` (the back camera) or `\"user\"` (the front one)." }),
  /** Photos wider than this (pixels) are shrunk in the browser before upload, and the server refuses a wider PNG, JPEG, GIF, WebP or BMP. */
  maxImageWidth: z.number().int().min(100).max(8000).optional().meta({ description: "Photos wider than this (pixels) are shrunk in the browser before upload, and the server refuses a wider PNG, JPEG, GIF, WebP or BMP." }),
});

/**
 * A place: a point (from the device's position or a pin on a map), a path or an area drawn on a map. The map comes
 * from the host's `mapAdapter`. Location answers are personal data, so `pii` is on unless the survey turns it off.
 */
export const LocationQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("location"),
  /** Personal data by default: masked unless the caller may read PII. */
  pii: z.boolean().default(true).meta({ description: "Personal data by default: masked unless the caller may read PII." }),
  mode: z.enum(["point", "path", "area"]).default("point").meta({ description: "What is picked: \"point\" (default), \"path\" or \"area\"." }),
  /** For a point from the device's position: the largest accuracy radius accepted, in metres. */
  minAccuracy: z.number().positive().optional().meta({ description: "For a point from the device's position: the largest accuracy radius accepted, in metres." }),
});

/** A barcode or QR code, scanned with the camera where the browser can, or typed. */
export const BarcodeQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("barcode"),
  /** BarcodeDetector format names to look for (`"qr_code"`, `"ean_13"`, …). Default: all the browser knows. */
  formats: z.array(z.string().min(1).max(40)).max(30).optional().meta({ description: "BarcodeDetector format names to look for (`\"qr_code\"`, `\"ean_13\"`, …). Default: all the browser knows." }),
  /** Whether the respondent may type the code when scanning isn't possible. Default true. */
  allowTyped: z.boolean().default(true).meta({ description: "Whether the respondent may type the code when scanning isn't possible. Default true." }),
});

/**
 * A read-only value worked out from an expression, such as a total. It is
 * shown to the respondent and stored with the response under its id; the
 * server recalculates it rather than trusting the client.
 */
export const ComputedQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("computed"),
  expr: ExpressionTextSchema.meta({ description: "The expression to calculate, with answers as {id}: \"{price} * {quantity}\"." }),
  /** Round numbers to this many decimals for display. */
  decimals: z.number().int().min(0).max(10).optional().meta({ description: "Round numbers to this many decimals for display." }),
  /** Text before and after the value, such as a currency sign or a unit. */
  prefix: DisplayTextSchema.optional().meta({ description: "Text shown before the value, such as a currency sign." }),
  suffix: DisplayTextSchema.optional().meta({ description: "Text shown after the value." }),
});

/** A named value worked out from answers, usable in expressions and piping as `{name}`. */
export const VariableSchema = z.object({ name: id, expr: ExpressionTextSchema });
export type Variable = z.infer<typeof VariableSchema>;

/** What a trigger does when its condition becomes true. */
export const TriggerActionSchema = z.discriminatedUnion("type", [
  /** Set a question's answer. */
  z.object({ type: z.literal("setValue"), question: id, value: z.lazy(() => ItemAnswerValueSchema) }),
  /** Copy one question's answer to another. */
  z.object({ type: z.literal("copyValue"), from: id, to: id }),
  /** Go to a page. */
  z.object({ type: z.literal("skipToPage"), page: id }),
  /** Submit the survey. */
  z.object({ type: z.literal("complete") }),
  /**
   * Call a function the host registered with `createSurvey({ actions })` (look something up, check a code). With
   * `wait`, Next and Submit stay disabled until it has finished.
   */
  z.object({ type: z.literal("call"), name: id, wait: z.boolean().optional() }),
]);

/**
 * Runs an action when its condition becomes true (not on every change while
 * it stays true). Evaluated by the runner on every answer change.
 */
export const TriggerSchema = z.object({ when: ConditionSchema, action: TriggerActionSchema });
export type Trigger = z.infer<typeof TriggerSchema>;
export type TriggerAction = z.infer<typeof TriggerActionSchema>;

/**
 * A signature drawn with a mouse, pen or finger. Saved as a PNG through the
 * storage adapter's `uploadFile`, like a file question, so the answer is a
 * one-item list of files.
 */
export const SignatureQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("signature"),
  /** Drawing area in CSS pixels. */
  width: z.number().int().min(100).max(2000).default(400).meta({ description: "Drawing area in CSS pixels." }),
  height: z.number().int().min(50).max(1000).default(160).meta({ description: "Height of the drawing area in CSS pixels. Default 160." }),
  /** Pen colour, a CSS colour. Default black. */
  penColor: z.string().regex(/^#[0-9a-fA-F]{3,8}$/).optional().meta({ description: "Pen colour, a CSS colour. Default black." }),
  /** Largest PNG in bytes. Default 512 KB. */
  maxSize: z.number().int().positive().optional().meta({ description: "Largest PNG in bytes. Default 512 KB." }),
});

/**
 * An audio or video answer recorded in the browser (`MediaRecorder`). The recording is uploaded through the storage
 * adapter's `uploadFile`, like a file question, so the answer is a one-item list of files and every upload check
 * applies. Recording stops on its own at `maxDuration`; the server checks the size (`maxSize`), the type and, where the
 * recording's container states how long it is (WebM, Ogg, MP4, WAV), that it is no longer than `maxDuration`.
 */
export const RecordingQuestionSchema = z.object({
  ...questionBase,
  type: z.literal("recording"),
  media: z.enum(["audio", "video"]).default("audio").meta({ description: "What is recorded: \"audio\" (default) or \"video\"." }),
  /** Longest recording in seconds. Default 120. */
  maxDuration: z.number().int().min(1).max(3600).default(120).meta({ description: "Longest recording in seconds. Default 120." }),
  /** Largest recording in bytes. Default 10 MB for audio, 50 MB for video. */
  maxSize: z.number().int().positive().optional().meta({ description: "Largest recording in bytes. Default 10 MB for audio, 50 MB for video." }),
});

/** The type name of a custom question type: `x-` and then lower-case letters, digits and dashes. */
export const CustomQuestionTypeSchema = z.templateLiteral(["x-", z.string().regex(/^[a-z0-9][a-z0-9-]*$/)]);
export type CustomQuestionType = z.infer<typeof CustomQuestionTypeSchema>;

/**
 * A question of a type registered by the host with `registerQuestionType`
 * (`"type": "x-signature"`). Its own fields are checked against the
 * registered schema when the survey is loaded; here only the common fields are.
 */
export const CustomQuestionSchema = z.looseObject({ ...questionBase, type: CustomQuestionTypeSchema });
export type CustomQuestion = z.infer<typeof CustomQuestionSchema>;

/** The built-in question types. */
export const BuiltinQuestionSchema = z.discriminatedUnion("type", [
  TextQuestionSchema,
  CommentQuestionSchema,
  SingleChoiceQuestionSchema,
  MultipleChoiceQuestionSchema,
  DropdownQuestionSchema,
  RatingQuestionSchema,
  BooleanQuestionSchema,
  MatrixQuestionSchema,
  RankingQuestionSchema,
  FileQuestionSchema,
  GridQuestionSchema,
  ComputedQuestionSchema,
  MultiTextQuestionSchema,
  SliderQuestionSchema,
  TagsQuestionSchema,
  ImageChoiceQuestionSchema,
  SignatureQuestionSchema,
  LocationQuestionSchema,
  RecordingQuestionSchema,
  BarcodeQuestionSchema,
  ConstantSumQuestionSchema,
  HotspotQuestionSchema,
  CardSortQuestionSchema,
  MaxDiffQuestionSchema,
]);

/** The built-in question type names, in the order of `BuiltinQuestionSchema`. */
const builtinTypes = (): string[] => BuiltinQuestionSchema.options.map((o) => o.shape.type.value);

export const QuestionSchema = z.union([BuiltinQuestionSchema, CustomQuestionSchema], {
  error: (iss) => explainQuestion(iss.input, iss.errors, builtinTypes()),
});

/** Largest signature image accepted by default, in bytes. */
export const DEFAULT_SIGNATURE_MAX_SIZE = 512 * 1024;

/**
 * The upload rules of a signature, as a file question: one PNG, up to
 * `maxSize`. Signatures are stored and checked exactly like uploaded files.
 */
export function signatureFileRules(q: SignatureQuestion): FileQuestion {
  return { ...q, type: "file", accept: ["image/png"], maxSize: q.maxSize ?? DEFAULT_SIGNATURE_MAX_SIZE, maxFiles: 1 } as FileQuestion;
}

/** Largest recording accepted by default, in bytes. */
export const DEFAULT_RECORDING_MAX_SIZE = { audio: 10 * 1024 * 1024, video: 50 * 1024 * 1024 } as const;

/** The upload rules of a recording, as a file question: one audio (or video) file, up to `maxSize`. */
export function recordingFileRules(q: RecordingQuestion): FileQuestion {
  const media = q.media ?? "audio";
  return { ...q, type: "file", accept: [`${media}/*`], maxSize: q.maxSize ?? DEFAULT_RECORDING_MAX_SIZE[media], maxFiles: 1 } as FileQuestion;
}

/** The question types whose answer is a list of uploaded files. */
export type FileLikeQuestion = FileQuestion | SignatureQuestion | RecordingQuestion;

export function isFileLike(q: { type: string }): q is FileLikeQuestion {
  return q.type === "file" || q.type === "signature" || q.type === "recording";
}

/** A file, signature or recording question as the file rules that apply to it. */
export function fileRules(q: FileLikeQuestion): FileQuestion {
  return q.type === "signature" ? signatureFileRules(q) : q.type === "recording" ? recordingFileRules(q) : q;
}

/** Is this a question of a registered custom type (`x-…`)? */
export function isCustomQuestion(q: { type: string }): q is CustomQuestion {
  return q.type.startsWith("x-");
}

/**
 * A group of elements with an optional title, shown as one block. Panels can
 * be nested. Hiding a panel hides everything in it. Panels don't change the
 * answers: questions keep unique ids across the survey and answers stay flat,
 * keyed by question id.
 */
export interface Panel {
  type: "panel";
  id: string;
  title?: DisplayText;
  description?: DisplayText;
  /** Show the panel (and everything in it) only while this condition holds. */
  visibleIf?: Condition;
  /** Make the panel repeatable: respondents add and remove copies of its contents. */
  repeat?: Repeat;
  /** Show the questions of this panel in a different random order for each respondent. */
  randomize?: boolean;
  /** Panels next to each other with the same group name: each respondent sees only one, picked at random. */
  randomGroup?: string;
  elements: Element[];
}

/**
 * Settings of a repeating panel. Its answer is stored under the panel id as a
 * list of items, each an object of answers keyed by question id:
 * `{ "children": [{ "name": "Ana", "age": 7 }, { "name": "Ivo", "age": 4 }] }`.
 */
export interface Repeat {
  /** Fewest items. The runner starts with this many. Default 0. */
  min?: number;
  /** Most items. Default: no limit. */
  max?: number;
  /** Text of the add button. */
  addLabel?: DisplayText;
  /** Text of each item's remove button. */
  removeLabel?: DisplayText;
  /** Title of each item; `{n}` is replaced by the item number. */
  itemTitle?: DisplayText;
  /**
   * An expression (usually `{question}`) for the number of items, from an earlier answer. The runner keeps the
   * panel at that many items, between `min` and `max`, and the add and remove buttons go away.
   */
  count?: string;
  /** `"table"` shows each item as a row, with one column per question. Default `"list"`. */
  layout?: "list" | "table";
  /**
   * The id of an earlier choice question (outside any repeating panel). The panel has one item for each choice picked
   * there, in the order picked, and keeps the item of a choice (and its answers) when other choices are added or
   * removed. Each item holds its choice under `$choice`, and `{$choice}` in the panel's texts shows the choice's label.
   * Not together with `count`; the add and remove buttons go away.
   */
  from?: string;
}

/** The key of an item's choice in a panel that repeats `from` a question. */
export const ITEM_CHOICE = "$choice";

export const RepeatSchema: z.ZodType<Repeat> = z.object({
  min: z.number().int().nonnegative().optional(),
  max: z.number().int().positive().optional(),
  addLabel: DisplayTextSchema.optional(),
  removeLabel: DisplayTextSchema.optional(),
  itemTitle: DisplayTextSchema.optional(),
  count: ExpressionTextSchema.optional(),
  layout: z.enum(["list", "table"]).optional(),
  from: id.optional(),
});

/** Longest content block text accepted. */
export const MAX_CONTENT_LENGTH = 20_000;

/**
 * A block of formatted text: a small, safe Markdown subset (paragraphs,
 * `**bold**`, `*italic*`, `[links](https://…)`, and `-` or `1.` lists), with
 * answer placeholders. Raw HTML in `html` is shown only when the host passes
 * a `sanitizeHtml` function to the renderer; otherwise it is ignored.
 */
export const ContentElementSchema = z.object({
  type: z.literal("content"),
  id: id.meta({ description: "Unique id of the block: letters, digits, '_' or '-', no spaces." }),
  visibleIf: ConditionSchema.optional().meta({ description: "Show the block only while this condition holds." }),
  markdown: boundedText(MAX_CONTENT_LENGTH).optional().meta({ description: "The text, in a small Markdown subset (bold, italic, links, lists) with answer placeholders such as {name}." }),
  html: z.string().max(MAX_CONTENT_LENGTH).optional().meta({ description: "Raw HTML, shown only when the host passes a sanitizer to the renderer; otherwise ignored." }),
});

/** An image. `alt` describes it for screen readers; use `""` only for a purely decorative image. */
export const ImageElementSchema = z.object({
  type: z.literal("image"),
  id: id.meta({ description: "Unique id of the image: letters, digits, '_' or '-', no spaces." }),
  visibleIf: ConditionSchema.optional().meta({ description: "Show the image only while this condition holds." }),
  src: ImageSourceSchema.meta({ description: "The picture: an http(s) URL, a relative path or a data:image URL." }),
  alt: DisplayTextSchema.meta({ description: "What the image shows, for screen readers. Use \"\" only for a purely decorative image." }),
  /** Width in CSS pixels. Default: the image's own width, never wider than the survey. */
  width: z.number().int().positive().max(4000).optional().meta({ description: "Width in CSS pixels. Default: the image's own width, never wider than the survey." }),
});

export type ContentElement = z.infer<typeof ContentElementSchema>;
export type ImageElement = z.infer<typeof ImageElementSchema>;
/** Something shown on a page that takes no answer. */
export type DisplayElement = ContentElement | ImageElement;

/** How the survey is presented and behaves. Every field is optional. */
export const SurveySettingsSchema = z
  .looseObject({
    /** `"page"` shows a page at a time (default); `"question"` one question (or panel, or block) at a time. */
    layout: z.enum(["page", "question"]).optional().meta({ description: "`\"page\"` shows a page at a time (default); `\"question\"` one question (or panel, or block) at a time." }),
    /** Show a progress bar. Default: on in the question layout, off in the page layout. */
    progressBar: z.boolean().optional().meta({ description: "Show a progress bar. Default: on in the question layout, off in the page layout." }),
    /** In the question layout, go on by itself after a single-choice, yes/no or rating answer. Default true. */
    autoAdvance: z.boolean().optional().meta({ description: "In the question layout, go on by itself after a single-choice, yes/no or rating answer. Default true." }),
    /** Make the survey a quiz: scores, a pass mark, time limits. */
    get quiz() {
      return QuizSettingsSchema.optional().meta({ description: "Make the survey a quiz: scores, a pass mark, time limits." });
    },
    /**
     * The look: a preset ("light", "dark", "auto", "compact", "contrast"), or theme variables without their
     * `--kv-` prefix, optionally with a `preset` to start from. The renderer's `theme` option overrides it.
     */
    theme: z
      .union([
        z.enum(["light", "dark", "auto", "compact", "contrast"]),
        z.record(
          z
            .string()
            .regex(
              /^[a-z0-9-]+$/,
              "Use the variable name without --kv-, such as color-primary",
            ),
          z
            .string()
            .max(200)
            .regex(/^[^;{}<>\\]*$/, "Not a CSS value"),
        ),
      ])
      .optional().meta({ description: "The look: a preset (\"light\", \"dark\", \"auto\", \"compact\", \"contrast\"), or theme variables without their `--kv-` prefix, optionally with a `preset` to start from." }),
    /** When the survey opens (ISO date-time with a zone). Before then it shows `closedMessage` and takes no responses. */
    opensAt: z.iso.datetime({ offset: true }).optional().meta({ description: "When the survey opens (ISO date-time with a zone). Before then it shows `closedMessage` and takes no responses." }),
    /** When the survey closes (ISO date-time with a zone). */
    closesAt: z.iso.datetime({ offset: true }).optional().meta({ description: "When the survey closes (ISO date-time with a zone)." }),
    /** Stop taking responses after this many complete ones. */
    maxResponses: z.number().int().positive().max(100_000_000).optional().meta({ description: "Stop taking responses after this many complete ones." }),
    /**
     * In-app targeting (M57): when `@kvesto/intercept` shows this survey inside the host app. The survey is shown
     * when any trigger matches, then the sample, frequency and waiting rules apply.
     */
    targeting: z
      .object({
        triggers: z
          .array(
            z.discriminatedUnion("type", [
              /** The host app calls `track(name)`. */
              z.object({ type: z.literal("event"), name: z.string().min(1).max(100) }),
              /** The page's URL matches; `*` stands for any text (`/pricing*`, `https://example.com/app/*`). */
              z.object({ type: z.literal("url"), match: z.string().min(1).max(500) }),
              /** The user is in the segment the host app gave to `identify`. */
              z.object({ type: z.literal("segment"), name: z.string().min(1).max(100) }),
            ]),
          )
          .min(1)
          .max(20),
        /** The share of users who may see it, 0 to 1. The same user always gets the same answer. */
        sample: z.number().min(0).max(1).optional(),
        /** Show it to a user at most this many times. */
        maxShows: z.number().int().min(1).max(1000).optional(),
        /** Wait this many days after it was shown before showing it again. */
        everyDays: z.number().min(0).max(3650).optional(),
        /** Wait this many days after the user was first seen before the first show. */
        waitDays: z.number().min(0).max(3650).optional(),
        /** Show it this many seconds after the trigger. */
        delaySeconds: z.number().min(0).max(600).optional(),
        /** Let the user choose "don't show again". */
        allowNeverAgain: z.boolean().optional(),
        /** Ignore the global waiting period the host sets across all surveys. */
        overrideGlobalWait: z.boolean().optional(),
      })
      .optional().meta({ description: "In-app targeting (M57): when `@kvesto/intercept` shows this survey inside the host app. The survey is shown when any trigger matches, then the sample, frequency and waiting rules apply." }),
    /**
     * One response per browser (kept in the browser, so easy to get around) or per respondent (the id the server's
     * `identifyRespondent` gives, enforced by the server).
     */
    oneResponsePer: z.enum(["browser", "respondent"]).optional().meta({ description: "One response per browser (kept in the browser, so easy to get around) or per respondent (the id the server's `identifyRespondent` gives, enforced by the server)." }),
    /** Shared reports (M61) hide any breakdown, filter or cross-tab with fewer responses than this. Default 5. */
    reportMinimum: z.number().int().min(1).max(1000).optional().meta({ description: "Shared reports (M61) hide any breakdown, filter or cross-tab with fewer responses than this." }),
    /**
     * Quality flags (M79): with this set (even as `{}`), the server stores `meta.quality` on each completed response
     * with the flags it triggers. Flags never block a submission.
     */
    quality: z
      .object({
        /** `speeder`: finished in less than this fraction of the median time. Default 0.33. */
        speederFraction: z.number().gt(0).max(1).optional(),
        /** `straightline`: the same column picked in at least this many rows of a matrix or grid. Default 5. */
        straightlineRows: z.number().int().min(3).max(100).optional(),
        /** `duplicate`: the same answers as another response within this many minutes. Default 60. */
        duplicateWindowMinutes: z.number().int().min(1).max(10080).optional(),
      })
      .optional().meta({ description: "Quality flags (M79): with this set (even as `{}`), the server stores `meta.quality` on each completed response with the flags it triggers." }),
    /** Extra review statuses besides `new`, `in-review`, `approved` and `rejected` (M78). */
    reviewStatuses: z.array(z.string().min(1).max(40).regex(/^[a-z0-9][a-z0-9-]*$/)).max(20).optional().meta({ description: "Extra review statuses besides `new`, `in-review`, `approved` and `rejected` (M78)." }),
    /** Whether an administrator may correct a response's answers (every edit is kept as a revision). Off unless set (M78). */
    responseEdits: z.boolean().optional().meta({ description: "Whether an administrator may correct a response's answers (every edit is kept as a revision)." }),
    /**
     * Approval steps (M78): each response goes through them in order. A step applies when its `when` holds for the
     * response; `approvers` are user ids or email addresses (also the people mailed when it becomes the current step).
     */
    workflow: z
      .array(
        z.object({
          name: z.string().min(1).max(100),
          approvers: z.array(z.string().min(1).max(200)).min(1).max(20),
          when: ConditionSchema.optional(),
        }),
      )
      .max(10)
      .optional().meta({ description: "Approval steps (M78): each response goes through them in order." }),
    /** The sites an end screen may redirect to (`example.com`, or `*.example.com` for its subdomains). None: no redirects. */
    redirectHosts: z
      .array(z.string().max(255).regex(REDIRECT_HOST_PATTERN))
      .max(50)
      .optional().meta({ description: "The sites an end screen may redirect to (`example.com`, or `*.example.com` for its subdomains)." }),
    /** Show the pages in a different random order for each respondent (the first and last page stay in place). */
    randomizePages: z.boolean().optional().meta({ description: "Show the pages in a different random order for each respondent (the first and last page stay in place)." }),
    /** Before submitting, show every answer on one page with a way back to change it. */
    reviewPage: z.boolean().optional().meta({ description: "Before submitting, show every answer on one page with a way back to change it." }),
    /**
     * A respondent may change a submitted response with the token they got (the server accepts the edit and keeps
     * the response complete).
     */
    allowEdit: z.boolean().optional().meta({ description: "A respondent may change a submitted response with the token they got (the server accepts the edit and keeps the response complete)." }),
    /** Tell these addresses about each completed response (needs the server's `sendMail`). */
    notify: z
      .object({
        to: z.array(z.string().email().max(254)).min(1).max(10),
        /** Put the answers in the email, as far as `pii` masking allows. Default true. */
        includeAnswers: z.boolean().optional(),
      })
      .optional().meta({ description: "Tell these addresses about each completed response (needs the server's `sendMail`)." }),
    /** Email the respondent after they submit (needs the server's `sendMail`), to the address they gave. */
    autoresponder: z
      .object({
        /** The email question (a text question with `inputType: "email"`) that holds the address. */
        question: id,
        subject: DisplayTextSchema.optional(),
        /** The message. Takes answer placeholders such as `{name}`. */
        message: DisplayTextSchema,
        /** Add a copy of their answers. Default false, since the address might not be theirs. */
        includeAnswers: z.boolean().optional(),
      })
      .optional().meta({ description: "Email the respondent after they submit (needs the server's `sendMail`), to the address they gave." }),
    /** Only respondents the server identifies (signed in to the host system) may answer. */
    requireRespondent: z.boolean().optional().meta({ description: "Only respondents the server identifies (signed in to the host system) may answer." }),
    /**
     * Keep nothing that identifies the respondent: no respondent id (only a salted hash, enough to enforce
     * `oneResponsePer`), no hidden fields except those in `anonymousHidden`, and no client meta beyond progress.
     */
    anonymous: z.boolean().optional().meta({ description: "Keep nothing that identifies the respondent: no respondent id (only a salted hash, enough to enforce `oneResponsePer`), no hidden fields except those in `anonymousHidden`, and no client meta beyond progress." }),
    /** Hidden fields an anonymous survey still keeps because they don't identify anyone, such as a campaign. */
    anonymousHidden: z.array(id).optional().meta({ description: "Hidden fields an anonymous survey still keeps because they don't identify anyone, such as a campaign." }),
    /** Delete responses (and their files) this many days after they were created. */
    retentionDays: z.number().int().min(1).max(36_500).optional().meta({ description: "Delete responses (and their files) this many days after they were created." }),
    /** Shown instead of the survey when it isn't open, is full, or was already answered. */
    closedMessage: DisplayTextSchema.optional().meta({ description: "Shown instead of the survey when it isn't open, is full, or was already answered." }),
    /** Bot friction, enforced by the server. All optional. */
    antiSpam: z
      .object({
        /** A field people can't see; a response that fills it in is refused. */
        honeypot: z.boolean().optional(),
        /** Refuse responses submitted sooner than this many seconds after the survey was loaded. */
        minSeconds: z.number().int().min(1).max(3600).optional(),
        /** Require a CAPTCHA token, checked by the server's `verifyChallenge`. */
        challenge: z.boolean().optional(),
        /** Refuse the same answers from the same address and browser within this many seconds. */
        duplicateWindow: z.number().int().min(1).max(86_400).optional(),
      })
      .optional().meta({ description: "Bot friction, enforced by the server. All optional." }),
  })
  .refine(
    (s) =>
      !s.opensAt ||
      !s.closesAt ||
      Date.parse(s.opensAt) < Date.parse(s.closesAt),
    {
      message: "closesAt must be after opensAt",
      path: ["closesAt"],
    },
  );
export type SurveySettings = z.infer<typeof SurveySettingsSchema>;

/** A screen before the first page: a title, a text, a picture and a start button. */
export const StartScreenSchema = z.object({
  title: DisplayTextSchema.optional().meta({ description: "Heading of the start screen." }),
  description: DisplayTextSchema.optional().meta({ description: "Text under the heading." }),
  imageUrl: ImageSourceSchema.optional().meta({ description: "A picture on the start screen: an http(s) URL, a relative path or a data:image URL." }),
  /** The picture's text alternative. */
  imageAlt: DisplayTextSchema.optional().meta({ description: "The picture's text alternative." }),
  buttonLabel: DisplayTextSchema.optional().meta({ description: "Text of the start button." }),
  /** Show "About N minutes", worked out from the questions the respondent will see. Default true. */
  showEstimate: z.boolean().optional().meta({ description: "Show \"About N minutes\", worked out from the questions the respondent will see. Default true." }),
});
export type StartScreen = z.infer<typeof StartScreenSchema>;

/**
 * A screen after the respondent submits. The first one whose `when` holds is shown (one without `when` always
 * holds), and the survey's `completedText` when none does.
 */
export const EndScreenSchema = z.object({
  id: id.meta({ description: "Unique id of the screen: letters, digits, '_' or '-', no spaces." }),
  when: ConditionSchema.optional().meta({ description: "Show this screen when the condition holds; without it the screen always holds." }),
  title: DisplayTextSchema.optional().meta({ description: "Heading of the screen." }),
  /** Takes answer placeholders such as `{name}`. */
  text: DisplayTextSchema.optional().meta({ description: "Takes answer placeholders such as `{name}`." }),
  imageUrl: ImageSourceSchema.optional().meta({ description: "A picture on the screen: an http(s) URL, a relative path or a data:image URL." }),
  imageAlt: DisplayTextSchema.optional().meta({ description: "The picture's text alternative." }),
  /**
   * Send the respondent on to another site after `delay` seconds (default 0). The URL starts with a fixed
   * `https://host/` whose host is in `settings.redirectHosts`; after that it may hold `{question}` and
   * `{hiddenField}` placeholders, filled in with the value URL-encoded.
   */
  redirect: z
    .object({
      url: z.string().min(1).max(2000),
      delay: z.number().int().min(0).max(60).optional(),
    })
    .optional().meta({ description: "Send the respondent on to another site after `delay` seconds (default 0)." }),
});
export type EndScreen = z.infer<typeof EndScreenSchema>;

/**
 * A quota (M46): at most `limit` completed responses whose answers satisfy `when`. The server counts them and
 * refuses the response that would go over, atomically. A respondent who falls in a full quota is ended (`end`) or sent
 * on to another page (`skipToPage`) as soon as the runner has asked the server, which it does when they leave a page.
 */
export const QuotaSchema = z.object({
  id: id.meta({ description: "Unique id of the quota: letters, digits, '_' or '-', no spaces." }),
  /** Shown in the dashboard. */
  name: z.string().min(1).max(100).meta({ description: "Shown in the dashboard." }),
  /** Which responses count towards it, and which ones it keeps out once it is full. */
  when: ConditionSchema.meta({ description: "Which responses count towards it, and which ones it keeps out once it is full." }),
  /** The most completed responses that satisfy `when`. */
  limit: z.number().int().min(1).max(1_000_000).meta({ description: "The most completed responses that satisfy `when`." }),
  action: z.enum(["end", "skipToPage"]).meta({ description: "What a respondent in a full quota gets: \"end\" (ended) or \"skipToPage\" (sent to the page in `page`)." }),
  /** For `skipToPage`: the id of the page to go to. */
  page: id.optional().meta({ description: "For `skipToPage`: the id of the page to go to." }),
  /** Shown to a respondent who is ended because the quota is full. Default: the survey's closed message. */
  message: DisplayTextSchema.optional().meta({ description: "Shown to a respondent who is ended because the quota is full. Default: the survey's closed message." }),
});
export type Quota = z.infer<typeof QuotaSchema>;

/** Quiz settings: scoring is on when this is set. */
export const QuizSettingsSchema = z.object({
  /** Show the score after submitting. Default true. */
  showScore: z.boolean().optional().meta({ description: "Show the score after submitting. Default true." }),
  /** Show each question's correct answer and feedback after submitting. Default false. */
  showCorrect: z.boolean().optional().meta({ description: "Show each question's correct answer and feedback after submitting. Default false." }),
  /** The share of the maximum score needed to pass, from 0 to 1. */
  passMark: z.number().min(0).max(1).optional().meta({ description: "The share of the maximum score needed to pass, from 0 to 1." }),
  /** Seconds for the whole survey; then it submits what was answered. */
  timeLimit: z.number().int().positive().max(86_400).optional().meta({ description: "Seconds for the whole survey; then it submits what was answered." }),
  /** "immediately" (default), or "manual": scores are kept back until someone releases them. */
  releaseScores: z.enum(["immediately", "manual"]).optional().meta({ description: "\"immediately\" (default), or \"manual\": scores are kept back until someone releases them." }),
});

/** Survey JSON for a panel as authored, before defaults are applied. */
export interface PanelInput {
  type: "panel";
  id: string;
  title?: DisplayText;
  description?: DisplayText;
  visibleIf?: Condition;
  repeat?: Repeat;
  randomize?: boolean;
  randomGroup?: string;
  elements: ElementInput[];
}

/** Something a page or panel can hold: a question, a panel, or a display element (content, image). */
export type Element = Question | Panel | DisplayElement;
export type ElementInput =
  | z.input<typeof QuestionSchema>
  | PanelInput
  | z.input<typeof ContentElementSchema>
  | z.input<typeof ImageElementSchema>;
export type ElementType = Element["type"];

export const PanelSchema: z.ZodType<Panel, PanelInput> = z
  .object({
    type: z.literal("panel"),
    id: id.meta({ description: "Unique id of the panel: letters, digits, '_' or '-', no spaces." }),
    title: DisplayTextSchema.optional().meta({ description: "Heading of the panel (a string or one string per language)." }),
    description: DisplayTextSchema.optional().meta({ description: "Optional help text under the heading." }),
    visibleIf: ConditionSchema.optional().meta({ description: "Show the panel only while this condition holds." }),
    repeat: RepeatSchema.optional().meta({ description: "Make the panel repeat, so a respondent can add several items: { \"min\": 1, \"max\": 5 }." }),
    /** Show the questions of this panel in a different random order for each respondent. */
    randomize: z.boolean().optional().meta({ description: "Show the questions of this panel in a different random order for each respondent." }),
    /**
     * Give several panels with the same group name and each respondent sees only one of them, picked at random
     * (an A/B test). The group is the panels next to each other that share the name.
     */
    randomGroup: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional().meta({ description: "Give several panels with the same group name and each respondent sees only one of them, picked at random (an A/B test)." }),
    get elements() {
      return z.array(ElementSchema).meta({ description: "The questions, panels, content blocks and images of the panel, in order." });
    },
  })
  .meta({ id: "Panel", description: "A titled group of questions and panels." }) as unknown as z.ZodType<Panel, PanelInput>;

export const ElementSchema: z.ZodType<Element, ElementInput> = z
  .lazy(() =>
    z.union([QuestionSchema, PanelSchema, ContentElementSchema, ImageElementSchema], {
      error: (iss) => explainElement(iss.input, iss.errors),
    }),
  )
  .meta({ id: "Element", description: "A question, a panel, or a content block or image." });

export const PageSchema = z.object({
  id: id.meta({ description: "Unique id of the page: letters, digits, '_' or '-', no spaces." }),
  title: DisplayTextSchema.optional().meta({ description: "Heading of the page (a string or one string per language)." }),
  /** Show the page only while this condition holds. Hidden pages are skipped. */
  visibleIf: ConditionSchema.optional().meta({ description: "Show the page only while this condition holds. Hidden pages are skipped." }),
  /** Seconds the respondent has for this page; then the survey moves on (or submits on the last page). */
  timeLimit: z.number().int().positive().max(86_400).optional().meta({ description: "Seconds the respondent has for this page; then the survey moves on (or submits on the last page)." }),
  /** Show the questions of this page in a different random order for each respondent. */
  randomize: z.boolean().optional().meta({ description: "Show the questions of this page in a different random order for each respondent." }),
  /**
   * Give several pages with the same group name and each respondent sees only one of them, picked at random
   * (an A/B test). The group is the pages next to each other that share the name.
   */
  randomGroup: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional().meta({ description: "Give several pages with the same group name and each respondent sees only one of them, picked at random (an A/B test)." }),
  /** Questions and panels, in order. */
  elements: z.array(ElementSchema).meta({ description: "Questions and panels, in order." }),
});

/**
 * A grid cell as a stand-alone question, so cell values can be validated
 * with the same rules as questions: text and number cells become text
 * questions (`inputType: "number"`), dropdowns dropdowns, booleans booleans.
 */
export function gridCellQuestion(grid: { id: string }, column: GridColumn): Question {
  const base = { id: `${grid.id}.${column.value}`, title: column.label, ...(column.validators ? { validators: column.validators } : {}) };
  switch (column.cellType) {
    case "text":
      return { ...base, type: "text" };
    case "number":
      return { ...base, type: "text", inputType: "number" };
    case "dropdown":
      return { ...base, type: "dropdown", choices: column.choices ?? [] };
    case "boolean":
      return { ...base, type: "boolean" };
  }
}

/** Is `validator` meaningful for `question`? Returns the reason when not. */
export function validatorProblem(question: Question, validator: Validator): string | null {
  const textual = question.type === "text" || question.type === "comment";
  switch (validator.type) {
    case "pattern":
      try {
        new RegExp(validator.pattern, validator.flags);
      } catch (e) {
        return `Invalid regular expression: ${(e as Error).message}`;
      }
      return textual ? null : "pattern only applies to text and comment questions";
    case "length":
      return textual ? null : "length only applies to text and comment questions";
    case "email":
    case "url":
      return question.type === "text" ? null : `${validator.type} only applies to text questions`;
    case "count":
      return question.type === "multiple-choice" ||
        question.type === "file" ||
        question.type === "matrix" ||
        question.type === "tags" ||
        (question.type === "image-choice" && question.multiple)
        ? null
        : "count only applies to multiple-choice, tags, image-choice with multiple, file and matrix questions";
    case "range": {
      const kind =
        question.type === "rating" || question.type === "slider" || (question.type === "text" && question.inputType === "number")
          ? "number"
          : question.type === "text" &&
              (question.inputType === "date" || question.inputType === "time")
            ? "string"
            : null;
      if (!kind)
        return 'range only applies to ratings and text questions with inputType "number", "date" or "time"';
      for (const v of [validator.min, validator.max]) {
        if (v !== undefined && typeof v !== kind) {
          return kind === "number"
            ? "range bounds must be numbers here"
            : "range bounds must be YYYY-MM-DD dates (HH:mm times for time) here";
        }
        const shape =
          question.type === "text" && question.inputType === "time"
            ? /^\d{2}:\d{2}$/
            : /^\d{4}-\d{2}-\d{2}$/;
        if (kind === "string" && typeof v === "string" && !shape.test(v)) {
          return question.type === "text" && question.inputType === "time"
            ? "range bounds must be HH:mm times here"
            : "range bounds must be YYYY-MM-DD dates here";
        }
      }
      return null;
    }
    case "expression":
    case "custom":
      return null;
  }
}

/** Every comparison inside a condition tree (expression conditions are not comparisons). */
export function conditionComparisons(condition: Condition): Comparison[] {
  if ("all" in condition) return condition.all.flatMap(conditionComparisons);
  if ("any" in condition) return condition.any.flatMap(conditionComparisons);
  if ("not" in condition) return conditionComparisons(condition.not);
  if ("expr" in condition) return [];
  return [condition];
}

/** The text of every expression condition inside a condition tree. */
export function conditionExpressions(condition: Condition): string[] {
  if ("all" in condition) return condition.all.flatMap(conditionExpressions);
  if ("any" in condition) return condition.any.flatMap(conditionExpressions);
  if ("not" in condition) return conditionExpressions(condition.not);
  if ("expr" in condition) return [condition.expr];
  return [];
}

/** The references of an expression, or none when it does not parse (the schema reports that separately). */
export function safeExpressionRefs(text: string): ExpressionRef[] {
  try {
    return expressionRefs(parseExpression(text));
  } catch {
    return [];
  }
}

const uniqueValues = (items: { value: string }[]) => new Set(items.map((i) => i.value)).size === items.length;

/**
 * `schema`, but JSON nested deeper than `jsonDepth` gets an issue before `schema` sees it: its recursive
 * parts (conditions, panels, repeat items) would overflow the stack long before a `superRefine` ran.
 * Keeps the input and output types of `schema`.
 */
function depthChecked<T extends z.ZodType>(schema: T, jsonDepth: number, prepare: (value: unknown) => unknown = (v) => v) {
  return z.preprocess<unknown, T, z.input<T>>((value, ctx) => {
    const issue = jsonDepthIssue(value, jsonDepth);
    if (issue) ctx.addIssue({ code: "custom", ...issue, input: value });
    return issue ? value : prepare(value);
  }, schema);
}

const SurveyObjectSchema = z
  .object({
    /** Optional link to the published JSON Schema, so editors can autocomplete and check the file. Ignored by Kvesto. */
    $schema: z.string().optional().meta({ description: "Optional link to the published JSON Schema, so editors can autocomplete and check the file." }),
    schemaVersion: z.literal(SURVEY_SCHEMA_VERSION).meta({ description: "The format version. Always 1." }),
    id: id.meta({ description: "Unique id of the survey: letters, digits, '_' or '-', no spaces. Used in URLs." }),
    title: RequiredDisplayTextSchema.meta({ description: "The survey title: a string, or one string per language such as { \"en\": \"Feedback\" }." }),
    description: DisplayTextSchema.optional().meta({ description: "Optional text under the title (a string or one string per language)." }),
    pages: z.array(PageSchema).min(1).meta({ description: "The pages, in order, at least one: [{ \"id\": \"p1\", \"elements\": [...] }]." }),
    /** Shown after the respondent submits. Takes answer placeholders such as `{name}`. */
    completedText: DisplayTextSchema.optional().meta({ description: "Shown after the respondent submits. Takes answer placeholders such as `{name}`." }),
    /** A screen shown before the first page. */
    startScreen: StartScreenSchema.optional().meta({ description: "A screen shown before the first page." }),
    /** Screens shown after submitting, chosen by condition. */
    endScreens: z.array(EndScreenSchema).max(20).optional().meta({ description: "Screens shown after submitting, chosen by condition." }),
    /** Limits on how many completed responses of a kind the survey takes (M46). */
    quotas: z.array(QuotaSchema).max(50).optional().meta({ description: "Limits on how many completed responses of a kind the survey takes (M46)." }),
    /** Lists of choices shared by several questions, used as `choices: { "list": "name" }`. */
    choiceLists: z.record(id, z.array(ChoiceSchema).min(1)).optional().meta({ description: "Lists of choices shared by several questions, used as `choices: { \"list\": \"name\" }`." }),
    /** Named values worked out from answers, usable in expressions and piping as `{name}`. */
    variables: z.array(VariableSchema).optional().meta({ description: "Named values worked out from answers, usable in expressions and piping as `{name}`." }),
    /** Actions run when a condition becomes true: set or copy a value, skip to a page, or submit. */
    triggers: z.array(TriggerSchema).optional().meta({ description: "Actions run when a condition becomes true: set or copy a value, skip to a page, or submit." }),
    /** Presentation and behaviour settings. */
    settings: SurveySettingsSchema.optional().meta({ description: "Presentation and behaviour settings." }),
    /** The locale of plain-string texts, and the fallback for missing translations. Default "en". */
    defaultLocale: z.string().regex(LOCALE_PATTERN).optional().meta({ description: "The locale of plain-string texts, and the fallback for missing translations. Default \"en\"." }),
    /** The locales this survey is translated into (the default locale included). */
    locales: z.array(z.string().regex(LOCALE_PATTERN)).optional().meta({ description: "The locales this survey is translated into (the default locale included)." }),
    /**
     * Values the host fills in without a visible question (a campaign, a user id), from the `hidden`
     * option or, when allowed, URL parameters. Usable in conditions, expressions and piping as `{name}`;
     * stored in the response's `meta.hidden`.
     */
    hiddenFields: z.array(id).optional().meta({ description: "Values the host fills in without a visible question (a campaign, a user id), from the `hidden` option or, when allowed, URL parameters." }),
    /** Machine-translated texts that nobody has checked yet, as text keys per locale. Ignored by the runner. */
    translationsToReview: z.record(z.string().regex(LOCALE_PATTERN), z.array(z.string())).optional().meta({ description: "Machine-translated texts that nobody has checked yet, as text keys per locale. Ignored by the runner." }),
  })
  .superRefine((survey, ctx) => {
    for (const issue of surveyLimitIssues(survey))
      ctx.addIssue({ code: "custom", ...issue });
    for (const [name, list] of Object.entries(survey.choiceLists ?? {})) {
      if (!uniqueValues(list))
        ctx.addIssue({
          code: "custom",
          path: ["choiceLists", name],
          message: "Choice values must be unique",
        });
      if (list.some((c) => c.visibleIf || c.enableIf)) {
        ctx.addIssue({
          code: "custom",
          path: ["choiceLists", name],
          message:
            "Choices in a shared list cannot have conditions: they would refer to different questions",
        });
      }
    }
    // Questions seen so far, in survey order (conditions may only look back), with the repeating panel they are in.
    const seen = new Map<string, { question: Question; repeat: string | undefined }>();
    const repeats = new Set<string>();
    // The repeating panel around each repeating panel, if any.
    const parentRepeat = new Map<string, string | undefined>();
    /** The innermost repeating panel among these panels. */
    const repeatOf = (panels: string[]) =>
      [...panels].reverse().find((p) => repeats.has(p));
    const checkCondition = (
      condition: Condition | undefined,
      path: (string | number)[],
      earlierOnly: Set<string>,
      repeat: string | undefined,
    ) => {
      if (!condition) return;
      for (const c of conditionComparisons(condition)) {
        // A hidden field is known from the start.
        if (hiddenNames.has(c.question) && !c.scope && c.row === undefined) continue;
        const target = seen.get(c.question);
        const issue = (message: string) => ctx.addIssue({ code: "custom", path, message });
        if (!target || !earlierOnly.has(c.question)) {
          issue(
            `Condition refers to "${c.question}", which is not an earlier question`,
          );
        } else if (c.scope && !repeat) {
          issue(`scope "${c.scope}" can only be used inside a repeating panel`);
        } else if (c.scope === "parent" && !parentRepeat.get(repeat!)) {
          issue(
            `scope "parent" needs a repeating panel inside another repeating panel`,
          );
        } else if (c.scope === "item" && target.repeat !== repeat) {
          issue(`"${c.question}" is not in the same repeating panel`);
        } else if (
          c.scope === "parent" &&
          target.repeat !== parentRepeat.get(repeat!)
        ) {
          issue(
            `"${c.question}" is not in the repeating panel around this one`,
          );
        } else if (!c.scope && target.repeat) {
          issue(
            repeat === target.repeat
              ? `"${c.question}" is in this repeating panel: add "scope": "item" to compare the same item`
              : parentRepeat.get(repeat!) === target.repeat
                ? `"${c.question}" is in the repeating panel around this one: add "scope": "parent"`
                : `"${c.question}" is inside a repeating panel, so it has no single answer here`,
          );
        } else if (c.row !== undefined && (target.question.type !== "matrix" || !target.question.rows.some((r) => r.value === c.row))) {
          issue(`"${c.row}" is not a row of matrix question "${c.question}"`);
        }
      }
      for (const text of conditionExpressions(condition)) {
        for (const message of refProblems(safeExpressionRefs(text), earlierOnly, repeat)) {
          ctx.addIssue({ code: "custom", path, message });
        }
      }
    };

    /** What is wrong with each expression reference, given the questions allowed at this point. */
    const refProblems = (refs: ExpressionRef[], earlierOnly: Set<string>, repeat: string | undefined): string[] => {
      const out: string[] = [];
      for (const r of refs) {
        const target = seen.get(r.name);
        const shown = `{${r.scope ? `$${r.scope}.` : ""}${[r.name, ...r.path].join(".")}}`;
        const variable = variableDeps.get(r.name);
        if (hiddenNames.has(r.name) && !r.scope) {
          if (r.path.length) out.push(`${shown}: a hidden field has no parts`);
        } else if (variable && !r.scope) {
          const later = [...variable].filter((q) => !earlierOnly.has(q));
          if (r.path.length) out.push(`${shown}: a variable has no parts`);
          else if (later.length)
            out.push(
              `${shown} uses ${later.map((q) => `"${q}"`).join(", ")}, which does not come earlier`,
            );
        } else if (!target || !earlierOnly.has(r.name))
          out.push(`${shown} does not refer to an earlier question`);
        else if (r.scope && !repeat)
          out.push(
            `${shown}: $${r.scope} can only be used inside a repeating panel`,
          );
        else if (
          r.scope === "parent" &&
          (!parentRepeat.get(repeat!) ||
            target.repeat !== parentRepeat.get(repeat!))
        ) {
          out.push(
            `${shown}: "${r.name}" is not in the repeating panel around this one`,
          );
        } else if (r.scope === "item" && target.repeat !== repeat)
          out.push(`${shown}: "${r.name}" is not in the same repeating panel`);
        else if (!r.scope && target.repeat) {
          out.push(
            repeat === target.repeat
              ? `${shown}: "${r.name}" is in this repeating panel, use {$item.${r.name}} for the same item`
              : `${shown}: "${r.name}" is inside a repeating panel, so it has no single answer here`,
          );
        } else if (r.path.length) {
          const q = target.question;
          const [row, column, ...rest] = r.path;
          const rowOk = (q.type === "matrix" || q.type === "grid") && q.rows.some((x) => x.value === row);
          const columnOk = column === undefined || (q.type === "grid" && q.columns.some((x) => x.value === column));
          if (!rowOk || !columnOk || rest.length) out.push(`${shown}: "${r.path.join(".")}" is not a part of "${r.name}"`);
        }
      }
      return out;
    };

    // Every question id, so placeholders can tell a question from other text in braces.
    const questionIds = new Set<string>();
    const inRepeat = new Set<string>();
    const allIds = new Set<string>();
    walkElements(survey, (el, at) => {
      allIds.add(el.id);
      if (isQuestion(el)) questionIds.add(el.id);
      if (at.repeat) inRepeat.add(el.id);
    });

    // Variables: unique names, references to questions outside repeats or to other variables, and no cycles.
    // `variableDeps` holds the questions each variable depends on, directly or through other variables.
    const variableDeps = new Map<string, Set<string>>();
    const hiddenNames = new Set(survey.hiddenFields ?? []);
    (survey.hiddenFields ?? []).forEach((name, i) => {
      if (survey.hiddenFields!.indexOf(name) !== i) {
        ctx.addIssue({ code: "custom", path: ["hiddenFields", i], message: `Duplicate hidden field "${name}"` });
      } else if (allIds.has(name) || survey.variables?.some((v) => v.name === name)) {
        ctx.addIssue({ code: "custom", path: ["hiddenFields", i], message: `"${name}" is already an element id or a variable` });
      }
    });
    const variables = survey.variables ?? [];
    const varIndex = new Map(variables.map((v, i) => [v.name, i]));
    variables.forEach((v, i) => {
      if (varIndex.get(v.name) !== i) {
        ctx.addIssue({ code: "custom", path: ["variables", i, "name"], message: `Duplicate variable "${v.name}"` });
      } else if (allIds.has(v.name)) {
        ctx.addIssue({ code: "custom", path: ["variables", i, "name"], message: `"${v.name}" is already an element id` });
      }
    });
    const resolving = new Set<string>();
    const depsOf = (name: string, path: (string | number)[]): Set<string> => {
      const known = variableDeps.get(name);
      if (known) return known;
      const deps = new Set<string>();
      if (resolving.has(name)) {
        ctx.addIssue({ code: "custom", path, message: `Variable "${name}" depends on itself` });
        return deps;
      }
      resolving.add(name);
      const i = varIndex.get(name)!;
      for (const r of safeExpressionRefs(variables[i]!.expr)) {
        const at = ["variables", i, "expr"];
        if (r.scope) ctx.addIssue({ code: "custom", path: at, message: "Variables cannot use $item" });
        else if (varIndex.has(r.name)) for (const d of depsOf(r.name, at)) deps.add(d);
        else if (hiddenNames.has(r.name)) continue;
        else if (!questionIds.has(r.name)) ctx.addIssue({ code: "custom", path: at, message: `{${r.name}} is not a question or variable` });
        else if (inRepeat.has(r.name)) {
          ctx.addIssue({ code: "custom", path: at, message: `"${r.name}" is inside a repeating panel, so it has no single answer here` });
        } else deps.add(r.name);
      }
      resolving.delete(name);
      variableDeps.set(name, deps);
      return deps;
    };
    variables.forEach((v, i) => depsOf(v.name, ["variables", i, "expr"]));
    /** Expressions in elements: they may only refer to earlier questions (and variables built from them). */
    const checkExpression = (text: string | undefined, path: (string | number)[], earlierOnly: Set<string>, repeat: string | undefined) => {
      if (!text) return;
      for (const message of refProblems(safeExpressionRefs(text), earlierOnly, repeat)) ctx.addIssue({ code: "custom", path, message });
    };
    /** Answer placeholders in display text may only refer to earlier questions. Braces around anything else are plain text. */
    const checkText = (
      text: string | LocalizedText | undefined,
      path: (string | number)[],
      earlierOnly: Set<string>,
      repeat: string | undefined,
      { itemRefs = true } = {},
    ) => {
      if (!text) return;
      const all = typeof text === "string" ? text : Object.values(text).join(" ");
      if (!all.includes("{")) return;
      const refs = textPlaceholders(all).filter(
        (r) => (questionIds.has(r.name) || ((variableDeps.has(r.name) || hiddenNames.has(r.name)) && !r.scope)) && (itemRefs || r.scope !== "item"),
      );
      for (const message of refProblems(refs, earlierOnly, repeat)) ctx.addIssue({ code: "custom", path, message });
    };

    const elementIds = new Set<string>();
    let pageIndex = -1;
    walkElements(survey, (el, at) => {
      if (at.pageIndex !== pageIndex) {
        pageIndex = at.pageIndex;
        // A page condition can only use questions from earlier pages.
        const page = survey.pages[pageIndex]!;
        checkCondition(page.visibleIf, ["pages", pageIndex, "visibleIf"], new Set(seen.keys()), undefined);
        checkText(page.title, ["pages", pageIndex, "title"], new Set(seen.keys()), undefined);
      }
      const path = at.path;
      const earlier = new Set(seen.keys());
      const repeat = repeatOf(at.panels);
      checkCondition(el.visibleIf, [...path, "visibleIf"], earlier, repeat);
      if (elementIds.has(el.id)) {
        ctx.addIssue({ code: "custom", path: [...path, "id"], message: `Duplicate element id "${el.id}"` });
      }
      elementIds.add(el.id);
      if (el.type === "content" || el.type === "image") {
        checkText(el.type === "content" ? el.markdown : el.alt, [...path, el.type === "content" ? "markdown" : "alt"], earlier, repeat);
        return;
      }
      checkText(el.title, [...path, "title"], earlier, repeat);
      checkText(el.description, [...path, "description"], earlier, repeat);
      if (el.type === "panel") {
        if (el.repeat) {
          if (repeat && parentRepeat.get(repeat)) {
            ctx.addIssue({
              code: "custom",
              path: [...path, "repeat"],
              message: "Repeating panels can be nested two levels deep at most",
            });
          }
          repeats.add(el.id);
          parentRepeat.set(el.id, repeat);
          // `{$item.q}` in an item title may use any question of the item.
          checkText(
            el.repeat.itemTitle,
            [...path, "repeat", "itemTitle"],
            earlier,
            repeat,
            { itemRefs: false },
          );
          checkExpression(
            el.repeat.count,
            [...path, "repeat", "count"],
            earlier,
            repeat,
          );
          const { from } = el.repeat;
          if (from !== undefined) {
            const source = seen.get(from);
            if (el.repeat.count !== undefined) {
              ctx.addIssue({ code: "custom", path: [...path, "repeat", "from"], message: "A panel follows either `count` or `from`, not both" });
            } else if (!source || !earlier.has(from)) {
              ctx.addIssue({ code: "custom", path: [...path, "repeat", "from"], message: `"${from}" is not an earlier question` });
            } else if (source.repeat) {
              ctx.addIssue({ code: "custom", path: [...path, "repeat", "from"], message: `"${from}" is inside a repeating panel, so it has no single answer here` });
            } else if (isCustomQuestion(source.question) || !("choices" in source.question)) {
              ctx.addIssue({ code: "custom", path: [...path, "repeat", "from"], message: `"${from}" has no choices to repeat over` });
            }
          }
          const { min, max } = el.repeat;
          if (min !== undefined && max !== undefined && min > max) {
            ctx.addIssue({ code: "custom", path: [...path, "repeat", "max"], message: "max must be at least min" });
          }
        }
        return;
      }
      const q = el;
      checkCondition(q.requiredIf, [...path, "requiredIf"], earlier, repeat);
      checkCondition(q.enableIf, [...path, "enableIf"], earlier, repeat);
      checkCondition(q.resetIf, [...path, "resetIf"], earlier, repeat);
      checkExpression(q.defaultExpr, [...path, "defaultExpr"], earlier, repeat);
      if (q.type === "computed")
        checkExpression(q.expr, [...path, "expr"], earlier, repeat);
      if (q.type === "rating" && q.metric) {
        const scale = q.metric === "likert" ? undefined : RATING_METRIC_SCALES[q.metric];
        if (scale && (q.min !== scale[0] || q.max !== scale[1])) {
          ctx.addIssue({ code: "custom", path: [...path, "metric"], message: `${q.metric} is scored on ${scale[0]} to ${scale[1]}` });
        } else if (!scale && q.max - q.min < 2) {
          ctx.addIssue({ code: "custom", path: [...path, "metric"], message: "A Likert scale has at least three points" });
        }
      }
      if (!isCustomQuestion(q) && "choices" in q) {
        const written = q.choices as unknown;
        if (!Array.isArray(written)) {
          const name = (written as ChoiceListRef).list;
          if (!survey.choiceLists || !Object.hasOwn(survey.choiceLists, name)) {
            ctx.addIssue({
              code: "custom",
              path: [...path, "choices", "list"],
              message: `No choice list "${name}"`,
            });
          }
        } else {
          if (!uniqueValues(q.choices))
            ctx.addIssue({
              code: "custom",
              path: [...path, "choices"],
              message: "Choice values must be unique",
            });
          q.choices.forEach((c, ci) =>
            checkText(
              c.label,
              [...path, "choices", ci, "label"],
              earlier,
              repeat,
            ),
          );
        }
        const from = (q as { choicesFrom?: ChoicesFrom }).choicesFrom;
        if (from) {
          if (!Array.isArray(written) || written.length) {
            ctx.addIssue({
              code: "custom",
              path: [...path, "choices"],
              message: "Leave choices out when choicesFrom builds them",
            });
          }
          if ("source" in from) {
            if (repeat)
              ctx.addIssue({
                code: "custom",
                path: [...path, "choicesFrom", "source"],
                message:
                  "A remote source can't be used inside a repeating panel",
              });
            (from.dependsOn ?? []).forEach((dep, di) => {
              const d = seen.get(dep);
              if (!d)
                ctx.addIssue({
                  code: "custom",
                  path: [...path, "choicesFrom", "dependsOn", di],
                  message: `"${dep}" is not an earlier question`,
                });
              else if (d.repeat)
                ctx.addIssue({
                  code: "custom",
                  path: [...path, "choicesFrom", "dependsOn", di],
                  message: `"${dep}" is in a repeating panel`,
                });
            });
          } else {
            const source = seen.get(from.question);
            const carries =
              source &&
              (
                [
                  "single-choice",
                  "multiple-choice",
                  "dropdown",
                  "ranking",
                  "matrix",
                ] as string[]
              ).includes(source.question.type);
            if (!source) {
              ctx.addIssue({
                code: "custom",
                path: [...path, "choicesFrom", "question"],
                message: `"${from.question}" is not an earlier question`,
              });
            } else if (!carries) {
              ctx.addIssue({
                code: "custom",
                path: [...path, "choicesFrom", "question"],
                message: `"${from.question}" is not a choice, ranking or matrix question`,
              });
            } else if (
              source.repeat !== repeat &&
              !(repeat && parentRepeat.get(repeat) === source.repeat)
            ) {
              ctx.addIssue({
                code: "custom",
                path: [...path, "choicesFrom", "question"],
                message: `"${from.question}" is in a different repeating panel`,
              });
            }
          }
        } else if (Array.isArray(written) && written.length === 0) {
          ctx.addIssue({
            code: "custom",
            path: [...path, "choices"],
            message:
              "A choice question needs at least one choice, or choicesFrom",
          });
        }
        const choices = resolvedChoices(q.choices, survey.choiceLists);
        if (
          "other" in q &&
          q.other &&
          choices.some((c) => c.value === OTHER_CHOICE)
        ) {
          ctx.addIssue({
            code: "custom",
            path: [...path, "choices"],
            message: `"${OTHER_CHOICE}" is reserved for the "Other" choice`,
          });
        }
        choices.forEach((c, ci) => {
          if (c.exclusive && q.type !== "multiple-choice") {
            ctx.addIssue({
              code: "custom",
              path: [...path, "choices", ci, "exclusive"],
              message: "exclusive only applies to multiple-choice questions",
            });
          }
        });
        if (Array.isArray(written)) {
          q.choices.forEach((c, ci) => {
            checkCondition(
              c.visibleIf,
              [...path, "choices", ci, "visibleIf"],
              earlier,
              repeat,
            );
            checkCondition(
              c.enableIf,
              [...path, "choices", ci, "enableIf"],
              earlier,
              repeat,
            );
          });
        }
      }
      if (q.type === "text") {
        if (q.mask && q.inputType && q.inputType !== "text") {
          ctx.addIssue({
            code: "custom",
            path: [...path, "mask"],
            message: 'A mask needs inputType "text" (or none)',
          });
        }
        if (q.phone && q.inputType !== "phone") {
          ctx.addIssue({
            code: "custom",
            path: [...path, "phone"],
            message: 'phone options need inputType "phone"',
          });
        }
        for (const code of [
          ...(q.phone?.countries ?? []),
          ...(q.phone?.defaultCountry ? [q.phone.defaultCountry] : []),
        ]) {
          if (!Object.hasOwn(COUNTRY_DIAL, code))
            ctx.addIssue({
              code: "custom",
              path: [...path, "phone"],
              message: `No dial code for country "${code}"`,
            });
        }
        if (
          q.phone?.defaultCountry &&
          q.phone.countries &&
          !q.phone.countries.includes(q.phone.defaultCountry)
        ) {
          ctx.addIssue({
            code: "custom",
            path: [...path, "phone", "defaultCountry"],
            message: "defaultCountry must be one of countries",
          });
        }
      }
      if (q.type === "matrix") {
        for (const key of ["rows", "columns"] as const) {
          q[key].forEach((c, ci) => {
            checkCondition(
              c.visibleIf,
              [...path, key, ci, "visibleIf"],
              earlier,
              repeat,
            );
            checkCondition(
              c.enableIf,
              [...path, key, ci, "enableIf"],
              earlier,
              repeat,
            );
          });
        }
        if (!uniqueValues(q.rows))
          ctx.addIssue({
            code: "custom",
            path: [...path, "rows"],
            message: "Row values must be unique",
          });
        if (!uniqueValues(q.columns)) {
          ctx.addIssue({ code: "custom", path: [...path, "columns"], message: "Column values must be unique" });
        }
      }
      if (q.type === "grid") {
        if (!q.addRows && q.rows.length === 0)
          ctx.addIssue({
            code: "custom",
            path: [...path, "rows"],
            message: "A grid needs rows, or addRows",
          });
        if (
          !q.addRows &&
          (q.minRows !== undefined || q.maxRows !== undefined)
        ) {
          ctx.addIssue({
            code: "custom",
            path: [...path, q.minRows !== undefined ? "minRows" : "maxRows"],
            message: "minRows and maxRows need addRows",
          });
        }
        if (
          q.minRows !== undefined &&
          q.maxRows !== undefined &&
          q.minRows > q.maxRows
        ) {
          ctx.addIssue({
            code: "custom",
            path: [...path, "maxRows"],
            message: "maxRows must be at least minRows",
          });
        }
        if (!uniqueValues(q.rows))
          ctx.addIssue({
            code: "custom",
            path: [...path, "rows"],
            message: "Row values must be unique",
          });
        if (!uniqueValues(q.columns)) {
          ctx.addIssue({ code: "custom", path: [...path, "columns"], message: "Column values must be unique" });
        }
        q.columns.forEach((col, ci) => {
          const cpath = [...path, "columns", ci];
          if (col.cellType === "dropdown" && !col.choices) {
            ctx.addIssue({ code: "custom", path: [...cpath, "choices"], message: "A dropdown column needs choices" });
          }
          if (col.choices && !uniqueValues(col.choices)) {
            ctx.addIssue({ code: "custom", path: [...cpath, "choices"], message: "Choice values must be unique" });
          }
          col.validators?.forEach((v, vi) => {
            const problem = validatorProblem(gridCellQuestion(q, col), v);
            if (problem) ctx.addIssue({ code: "custom", path: [...cpath, "validators", vi], message: problem });
          });
        });
      }
      if ((q.type === "rating" || q.type === "slider") && q.min > q.max) {
        ctx.addIssue({ code: "custom", path: [...path, "max"], message: "max must be at least min" });
      }
      if (q.type === "multi-text" && !uniqueValues(q.items)) {
        ctx.addIssue({ code: "custom", path: [...path, "items"], message: "Item values must be unique" });
      }
      if ((q.type === "constant-sum" || q.type === "maxdiff") && !uniqueValues(q.choices)) {
        ctx.addIssue({ code: "custom", path: [...path, "choices"], message: "Choice values must be unique" });
      }
      if (q.type === "hotspot" && !uniqueValues(q.regions)) {
        ctx.addIssue({ code: "custom", path: [...path, "regions"], message: "Region values must be unique" });
      }
      if (q.type === "card-sort") {
        if (!uniqueValues(q.cards)) ctx.addIssue({ code: "custom", path: [...path, "cards"], message: "Card values must be unique" });
        if (!uniqueValues(q.groups)) ctx.addIssue({ code: "custom", path: [...path, "groups"], message: "Group values must be unique" });
      }
      if (q.type === "maxdiff" && q.perSet > q.choices.length) {
        ctx.addIssue({ code: "custom", path: [...path, "perSet"], message: "perSet can't be more than the number of choices" });
      }
      // Known from here on: the question's own expression rules may use its answer.
      seen.set(q.id, { question: q, repeat });
      q.validators?.forEach((v, vi) => {
        const vpath = [...path, "validators", vi];
        const problem = validatorProblem(q, v);
        if (problem) ctx.addIssue({ code: "custom", path: vpath, message: problem });
        // An expression rule may also use the answer it checks.
        if (v.type === "expression") checkExpression(v.expr, [...vpath, "expr"], new Set([...earlier, q.id]), repeat);
        if ("min" in v && v.min !== undefined && v.max !== undefined && v.min > v.max) {
          ctx.addIssue({ code: "custom", path: [...vpath, "max"], message: "max must be at least min" });
        }
      });
    });
    // Pages without elements still get their condition checked.
    survey.pages.forEach((page, pi) => {
      if (page.elements.length === 0) {
        checkCondition(page.visibleIf, ["pages", pi, "visibleIf"], new Set(seen.keys()), undefined);
        checkText(page.title, ["pages", pi, "title"], new Set(seen.keys()), undefined);
      }
    });
    // Triggers may use any question outside repeating panels, and act on questions that take typed answers.
    const all = new Set([...seen].filter(([, v]) => !v.repeat).map(([k]) => k));
    survey.triggers?.forEach((t, ti) => {
      const at = ["triggers", ti];
      checkCondition(t.when, [...at, "when"], all, undefined);
      const target = (qid: string, key: string) => {
        const q = seen.get(qid);
        if (!q || q.repeat) ctx.addIssue({ code: "custom", path: [...at, "action", key], message: `"${qid}" is not a question outside a repeating panel` });
        else if (key !== "from" && q.question.type === "computed") {
          ctx.addIssue({ code: "custom", path: [...at, "action", key], message: `"${qid}" is computed, so it can't be set` });
        }
      };
      const a = t.action;
      if (a.type === "setValue") target(a.question, "question");
      if (a.type === "copyValue") {
        target(a.from, "from");
        target(a.to, "to");
      }
      if (a.type === "skipToPage" && !survey.pages.some((p) => p.id === a.page)) {
        ctx.addIssue({ code: "custom", path: [...at, "action", "page"], message: `No page "${a.page}"` });
      }
    });
    // The survey's title and description come before every question; the completion text after all of them.
    checkText(survey.title, ["title"], new Set(), undefined);
    checkText(survey.description, ["description"], new Set(), undefined);
    checkText(
      survey.completedText,
      ["completedText"],
      new Set(seen.keys()),
      undefined,
    );
    const auto = survey.settings?.autoresponder;
    if (auto) {
      const q = seen.get(auto.question);
      if (
        !q ||
        q.question.type !== "text" ||
        q.question.inputType !== "email" ||
        q.repeat
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["settings", "autoresponder", "question"],
          message: `"${auto.question}" is not an email question outside repeating panels`,
        });
      }
      checkText(
        auto.subject,
        ["settings", "autoresponder", "subject"],
        all,
        undefined,
      );
      checkText(
        auto.message,
        ["settings", "autoresponder", "message"],
        all,
        undefined,
      );
    }
    const quotaIds = new Set<string>();
    const pageIds = new Set(survey.pages.map((p) => p.id));
    survey.quotas?.forEach((quota, i) => {
      const at = ["quotas", i];
      if (quotaIds.has(quota.id)) ctx.addIssue({ code: "custom", path: [...at, "id"], message: `Duplicate quota id "${quota.id}"` });
      quotaIds.add(quota.id);
      checkCondition(quota.when, [...at, "when"], all, undefined);
      checkText(quota.message, [...at, "message"], all, undefined);
      if (quota.action === "skipToPage" && !(quota.page && pageIds.has(quota.page))) {
        ctx.addIssue({ code: "custom", path: [...at, "page"], message: quota.page ? `"${quota.page}" is not a page` : "skipToPage needs the id of a page" });
      }
      if (quota.action === "end" && quota.page) ctx.addIssue({ code: "custom", path: [...at, "page"], message: "page is only for skipToPage" });
    });
    const start = survey.startScreen;
    if (start)
      for (const k of ["title", "description"] as const)
        checkText(start[k], ["startScreen", k], new Set(), undefined);
    const ends = new Set<string>();
    survey.endScreens?.forEach((screen, i) => {
      const at = ["endScreens", i];
      if (ends.has(screen.id))
        ctx.addIssue({
          code: "custom",
          path: [...at, "id"],
          message: `Duplicate end screen id "${screen.id}"`,
        });
      ends.add(screen.id);
      checkCondition(screen.when, [...at, "when"], all, undefined);
      checkText(screen.title, [...at, "title"], all, undefined);
      checkText(screen.text, [...at, "text"], all, undefined);
      if (screen.redirect) {
        const host = redirectHostOf(screen.redirect.url);
        if (!host) {
          ctx.addIssue({
            code: "custom",
            path: [...at, "redirect", "url"],
            message:
              "Start the URL with https://host/ (the host can't hold placeholders)",
          });
        } else if (!redirectHostAllowed(host, survey.settings?.redirectHosts)) {
          ctx.addIssue({
            code: "custom",
            path: [...at, "redirect", "url"],
            message: `"${host}" is not in settings.redirectHosts`,
          });
        }
        checkText(
          screen.redirect.url,
          [...at, "redirect", "url"],
          all,
          undefined,
        );
      }
    });
  });

export const SurveySchema = depthChecked(SurveyObjectSchema, SURVEY_LIMITS.jsonDepth);

/**
 * One uploaded file, as stored in an answer. Strict: an object with other keys is not a file answer. The answer unions try
 * the list of files before a repeating panel's items, and an item whose questions happen to be called `name`, `type`,
 * `size` and `url` would otherwise lose its other keys to the stripping (M93); now it falls through to the item alternative.
 */
export const FileAnswerSchema = z.strictObject({
  name: z.string().min(1),
  /** MIME type, "" when unknown. */
  type: z.string(),
  /** Size in bytes. */
  size: z.number().int().nonnegative(),
  /** Where to fetch the file: a URL returned by the storage adapter, or a `data:` URL. */
  url: z.string().min(1),
});

/** `record[key]` when the record has `key` as its own property: an id such as `constructor` must not read `Object.prototype` (S26). */
export function own<T>(record: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined {
  return record != null && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** `record[key] = value` as an own property, also when `key` is `__proto__` (an assignment would replace the prototype). */
export function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  if (key === "__proto__") Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true });
  else record[key] = value;
}

/**
 * Zod leaves a `__proto__` key out of a record it parses, but answers are keyed by question ids and choice values, which
 * may be `__proto__` (S26). So `AnswersSchema` first renames every `__proto__` key to this stand-in (not a valid id),
 * the value is checked like any other, and `ownKeyRecord` puts the key back as an own property.
 */
const PROTO_STAND_IN = "\u0000__proto__";

/** `value` with every `__proto__` key, at any depth, renamed to `PROTO_STAND_IN`; `value` itself when it has none. */
function standInProtoKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out = value.map(standInProtoKeys);
    return out.some((v, i) => v !== value[i]) ? out : value;
  }
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value).map(([k, v]) => [k === "__proto__" ? PROTO_STAND_IN : k, standInProtoKeys(v)] as const);
  // `Object.fromEntries` makes every key an own property and keeps the order.
  return Object.hasOwn(value, "__proto__") || entries.some(([k, v]) => v !== (value as Record<string, unknown>)[k]) ? Object.fromEntries(entries) : value;
}

/** `z.record(z.string(), value)` that gives a key `PROTO_STAND_IN` back its name, `__proto__`, as an own property. */
function ownKeyRecord<V extends z.ZodType>(value: V) {
  return z
    .record(z.string(), value)
    .overwrite((out) =>
      Object.hasOwn(out, PROTO_STAND_IN) ? Object.fromEntries(Object.entries(out).map(([k, v]) => [k === PROTO_STAND_IN ? "__proto__" : k, v])) : out,
    );
}

/** A matrix answer: row value → column value (or values with `multiple`). */
export const MatrixAnswerSchema = ownKeyRecord(z.union([z.string(), z.array(z.string())]));

/** A grid answer: row value → column value → cell value. */
export const GridAnswerSchema = ownKeyRecord(ownKeyRecord(z.union([z.string(), z.number(), z.boolean()])));

/**
 * A location answer: a GeoJSON geometry (`[longitude, latitude]` positions) and, for a point taken from the
 * device, the accuracy radius in metres. At most 1000 positions. The object is loose only so answers can be indexed
 * by a key; `validateAnswer` refuses other keys.
 */
export const LocationAnswerSchema = z.looseObject({
  type: z.enum(["Point", "LineString", "Polygon"]),
  coordinates: z.union([z.array(z.number()), z.array(z.array(z.number())), z.array(z.array(z.array(z.number())))]),
  accuracy: z.number().nonnegative().optional(),
}).meta({ id: "LocationAnswer" });

/** A scanned or typed code: its text and, when scanned, the format the browser reported. */
export const BarcodeAnswerSchema = z.object({ text: z.string(), format: z.string().optional() });

export const ItemAnswerValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.array(FileAnswerSchema),
  MatrixAnswerSchema,
  GridAnswerSchema,
  LocationAnswerSchema,
  z.null(),
]).meta({ id: "ItemAnswerValue" });

/** One item of a repeating panel: answers keyed by question id. */
export type RepeatItem = {
  [questionId: string]: z.infer<typeof ItemAnswerValueSchema> | RepeatItem[];
};
export const RepeatItemSchema: z.ZodType<RepeatItem> = z
  .lazy(() =>
    // A repeating panel inside a repeating panel keeps its items under its own id, inside the outer item.
    ownKeyRecord(z.union([ItemAnswerValueSchema, z.array(RepeatItemSchema)])),
  )
  .meta({
    id: "RepeatItem",
    description: "One item of a repeating panel: answers keyed by question id.",
  }) as z.ZodType<RepeatItem>;

/** The answer of a repeating panel: its items, in order. */
export const RepeatAnswerSchema = z.array(RepeatItemSchema);

/**
 * A single answer value. Shape depends on the question type:
 * text/choice → string, rating → number, boolean → boolean,
 * multiple-choice/ranking → string[], file → FileAnswer[], matrix → object,
 * and a repeating panel → a list of answer objects.
 */
export const AnswerValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.array(FileAnswerSchema),
  MatrixAnswerSchema,
  GridAnswerSchema,
  LocationAnswerSchema,
  RepeatAnswerSchema,
  z.null(),
]);

export const AnswersSchema = depthChecked(
  ownKeyRecord(AnswerValueSchema).superRefine((answers, ctx) => {
    for (const issue of answerLimitIssues(answers)) ctx.addIssue({ code: "custom", ...issue });
  }),
  ANSWER_LIMITS.jsonDepth,
  standInProtoKeys,
);

/** Whether a response was submitted, or saved along the way so the respondent can come back. */
export const ResponseStatusSchema = z.enum(["partial", "complete"]);
export type ResponseStatus = z.infer<typeof ResponseStatusSchema>;

/**
 * What a client sends when a respondent completes a survey, or (with
 * `status: "partial"`) saves their progress. Partial answers are checked
 * like complete ones, except that nothing is required yet.
 */
export const ResponseInputSchema = z.object({
  answers: AnswersSchema,
  meta: z.record(z.string(), z.unknown()).optional(),
  /** Default "complete". */
  status: ResponseStatusSchema.optional(),
});

/** Updates a partial response: more answers, or (with `status: "complete"`) its submission. */
export const ResponseUpdateSchema = ResponseInputSchema.extend({
  /** The resume token returned when the partial response was created. */
  token: z.string().min(1).max(200),
});
export type ResponseUpdate = z.infer<typeof ResponseUpdateSchema>;

/** A stored response. */
export const SurveyResponseSchema = ResponseInputSchema.extend({
  id: z.string(),
  surveyId: id,
  createdAt: z.string(),
  /** When a partial response was last saved, or the response completed. */
  updatedAt: z.string().optional(),
  /**
   * Only in the reply that creates a partial response: the secret that
   * updates, completes or resumes it. Keep it with the respondent.
   */
  resumeToken: z.string().optional(),
  /** Who answered, from the server's `identifyRespondent`. Not kept for anonymous surveys. Set by the server only. */
  respondentId: z.string().max(200).optional(),
  /** The published version of the survey the response answered (set by the server; absent before the first publish). */
  surveyVersion: z.number().int().positive().optional(),
  /**
   * Where the answers that were personal (`pii`) when the response was stored or last written are, as paths: the answer
   * key, with the ids of the repeating panels around it in front (`email`, `color.other`, `kids/kidName`). Set by the
   * server only, left out when none was; a client's value is ignored. Answers listed here stay masked for a caller who
   * may not read personal data, also after the question's mark, the question or its panel is removed from the survey.
   */
  piiKeys: z.array(z.string()).optional(),
});

export type Choice = z.infer<typeof ChoiceSchema>;
export type MatrixQuestion = z.infer<typeof MatrixQuestionSchema>;
export type RankingQuestion = z.infer<typeof RankingQuestionSchema>;
export type ConstantSumQuestion = z.infer<typeof ConstantSumQuestionSchema>;
export type HotspotQuestion = z.infer<typeof HotspotQuestionSchema>;
export type CardSortQuestion = z.infer<typeof CardSortQuestionSchema>;
export type MaxDiffQuestion = z.infer<typeof MaxDiffQuestionSchema>;
export type FileQuestion = z.infer<typeof FileQuestionSchema>;
export type SignatureQuestion = z.infer<typeof SignatureQuestionSchema>;
export type RecordingQuestion = z.infer<typeof RecordingQuestionSchema>;
export type LocationQuestion = z.infer<typeof LocationQuestionSchema>;
export type BarcodeQuestion = z.infer<typeof BarcodeQuestionSchema>;
export type LocationAnswer = z.infer<typeof LocationAnswerSchema>;
export type BarcodeAnswer = z.infer<typeof BarcodeAnswerSchema>;
export type FileAnswer = z.infer<typeof FileAnswerSchema>;
export type MatrixAnswer = z.infer<typeof MatrixAnswerSchema>;
export type GridAnswer = z.infer<typeof GridAnswerSchema>;
export type GridQuestion = z.infer<typeof GridQuestionSchema>;
export type GridColumn = z.infer<typeof GridColumnSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type BuiltinQuestion = z.infer<typeof BuiltinQuestionSchema>;
export type QuestionType = Question["type"];
export type Page = z.infer<typeof PageSchema>;
export type Survey = z.infer<typeof SurveySchema>;
/** Survey JSON as authored, before defaults are applied. */
export type SurveyInput = z.input<typeof SurveySchema>;
export type AnswerValue = z.infer<typeof AnswerValueSchema>;
export type Answers = z.infer<typeof AnswersSchema>;
export type ResponseInput = z.infer<typeof ResponseInputSchema>;
export type SurveyResponse = z.infer<typeof SurveyResponseSchema>;

