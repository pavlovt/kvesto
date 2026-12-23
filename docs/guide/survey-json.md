# Survey JSON

A survey is a JSON document in a versioned format (`schemaVersion: 1`). The format is defined once, as Zod schemas in
[`@kvesto/schema`](../../packages/schema/README.md), and shared by the runner, the server and the OpenAPI document.

## A first survey

```json
{
  "schemaVersion": 1,
  "id": "customer-feedback",
  "title": "Customer feedback",
  "pages": [
    {
      "id": "p1",
      "elements": [
        { "id": "email", "type": "text", "inputType": "email", "title": "Your email", "required": true },
        { "id": "nps", "type": "rating", "title": "How likely are you to recommend us?", "min": 0, "max": 10 },
        { "id": "role", "type": "single-choice", "title": "Your role",
          "choices": [{ "value": "dev", "label": "Developer" }, { "value": "pm", "label": "Product manager" }] }
      ]
    }
  ]
}
```

## Question types

| Type | Answer | Notes |
| --- | --- | --- |
| `text`, `comment` | string | `text` takes `inputType`: email, number, date, url, tel |
| `single-choice`, `dropdown` | choice value | |
| `multiple-choice` | choice values | |
| `rating` | number | `min` (default 1) to `max` (default 5) |
| `boolean` | true / false | optional `labelTrue`, `labelFalse` |
| `matrix` | `{ row: column }` | `rows` × `columns` grid; `multiple: true` allows several columns per row (`{ row: [columns] }`); `required` means every row |
| `grid` | `{ row: { column: value } }` | `rows` × `columns`, each column with a `cellType` (text, number, dropdown with `choices`, boolean), optional `required` and `validators` |
| `ranking` | choice values, best first | |
| `file` | `[{ name, type, size, url }]` | `accept`, `maxSize` (bytes), `maxFiles` (default 1) |
| `computed` | worked-out value | read-only; `expr`, `decimals`, `prefix`, `suffix` (see Calculated values) |
| `multi-text` | `{ field: text }` | `items` of `{ value, label, inputType?, required? }`, one input each |
| `slider` | number | `min` (default 0), `max` (default 100), `step` (default 1), `unit`; unanswered until moved |
| `tags` | values (and typed entries) | searchable `choices`, `allowCustom`, `maxTags` |
| `image-choice` | choice value(s) | `choices` with `imageUrl`; `multiple` for several |
| `signature` | `[{ name, type, size, url }]` | drawn with a mouse, pen or finger and uploaded as one PNG like a file; `width`, `height`, `penColor`, `maxSize` (default 512 KB) |
| `recording` | `[{ name, type, size, url }]` | recorded in the browser and uploaded as one file; `media` (`"audio"`, the default, or `"video"`), `maxDuration` in seconds (default 120, recording stops there), `maxSize` (default 10 MB for audio, 50 MB for video). Where the browser can't record, a file can be chosen instead. The server checks the type and size, and the length where the container states one (WebM, Ogg, MP4, WAV): a recording more than 5% (at least 2 seconds) over `maxDuration` is refused |
| `constant-sum` | `{ [choice]: "share" }` | share `total` (default 100) between `choices`: the shares, kept as numbers in text form, must add up to the total. `unit` (such as `"%"`) is shown after each share, with what is left to share. The dashboard shows the average share of each option |
| `hotspot` | region value, or a list with `multiple` | click areas of an `image` (`alt` describes it). Each region is `{ shape: "rect", value, label, x, y, width, height }` or `{ shape: "circle", value, label, x, y, radius }`, in percent of the image. Regions are buttons named by their label, so it works with a keyboard and a screen reader |
| `card-sort` | `{ [card]: group }` | sort `cards` into `groups`; with `required`, every card has to be in a group. Each card has a select to move it, and can also be dragged onto a group. The dashboard shows how often each card went into each group |
| `maxdiff` | `{ "1": [best, worst, ...others shown], … }` | `sets` (default 8) sets of `perSet` (default 4) of the `choices`; in each, pick the best and the worst (`bestLabel` and `worstLabel` rename them). The runner makes the sets (each option about equally often, never twice in a set) and stores what was shown with what was picked. The dashboard shows each option's best-worst score |
| `location` | `{ type, coordinates, accuracy? }` (a GeoJSON `Point`, `LineString` or `Polygon`) | `mode`: `point` (default), `path` or `area`; `minAccuracy` in metres for a point from the device. A point comes from the device's position or a pin on the host's map (`mapAdapter`); paths and areas need the map. `pii` is on by default |
| `barcode` | `{ text, format? }` | scanned with the host's `scanBarcode` or the browser's BarcodeDetector, or typed; `formats` limits the types, `allowTyped: false` requires a scan |

`dropdown` also takes `searchable: true`, which lets respondents type to find a choice in a long list.

### Choice options

`single-choice`, `multiple-choice` and `dropdown` take these:

- `other: { label?, required? }` adds an "Other" choice with a text box. The answer holds the reserved value
  `"_other"` (a choice cannot use it), and the typed text is kept under the answer key `<questionId>.other`.
  Question ids cannot contain dots, so the key never clashes. The text is dropped when "Other" is not picked, and
  with `required: true` it must be filled in.
- `exclusive: true` on a choice of a multiple-choice question ("None of the above"): picking it clears the other
  choices and picking another clears it. An answer that combines it with anything else is refused.
- `selectAll: true` on `multiple-choice` adds a "Select all" control. It is not stored as a value.
- `visibleIf` and `enableIf` on a choice, and on the rows and columns of a `matrix`, take the usual conditions on
  earlier questions. A hidden choice is not offered and is dropped from the submitted answer; a disabled one is shown
  but cannot be picked. The server refuses an answer that picks a hidden or disabled choice.
- `columns` (1 to 6) lays a long list of choices out in columns.
- `choiceLists` on the survey defines lists once, and a question uses one as `"choices": { "list": "countries" }`.
  A list is translated once too, and its choices cannot have conditions (they would refer to different questions).

### Carrying choices forward

`choicesFrom` builds a question's choices from an earlier choice, ranking or matrix question (a matrix gives its
rows), and `choices` is left out:

```json
{ "id": "favourite", "type": "single-choice", "title": "Which one do you like best?",
  "choicesFrom": { "question": "brands", "filter": "selected" } }
```

`filter` is `selected` (the default: what was picked, or for a matrix the rows that were answered), `unselected`, or
`all`. The carried choices keep the source's labels and order. They behave like choices with a `visibleIf`, so an
answer that is no longer offered is dropped and the server refuses it. A hidden or unanswered source has no picks:
`selected` offers nothing (show the question only `when` the source is answered), and `unselected` offers
everything. Scores, exclusive flags and conditions of the source's choices are not carried.

## Dates, times, phone numbers, addresses and masks

A `text` question has these `inputType`s: `date` (checked as a real `YYYY-MM-DD` date), `time` (`HH:mm`), and
`phone`. `range` validators take dates for `date` and `HH:mm` times for `time`.

A phone number is stored in international form, `+359888123456`. Without options the respondent types it with its
`+`. With `phone: { "countries": ["BG", "DE"], "defaultCountry": "DE" }` the question offers a country list, and the
national number is typed after it (a leading 0 is dropped).

An address is a `multi-text` with the usual parts (street, city, region, postal code, country, each with its
`autocomplete` token): the editor's palette adds one. An autocomplete hook for addresses is not built in.

`mask` shapes typing, and the stored answer has no separators:

```json
{ "id": "zip", "type": "text", "title": "Postal code", "mask": { "type": "pattern", "pattern": "99-999" } }
```

- `pattern`: `9` is a digit, `a` a letter, `*` a letter or digit, anything else is shown as it is. Typing,
  pasting and deleting keep the shape. The answer is `"12345"`, and a shorter one fails validation.
- `number` (`decimals`, `thousands`) and `currency` (`currency` as `EUR`, `decimals`, default 2): the digits are
  grouped and the decimal separator follows the locale, and the answer is a number (`1234.5`). A currency shows its
  symbol next to the input.

## Checking a survey

```ts
import { SurveySchema, migrateSurvey } from "@kvesto/schema";

SurveySchema.parse(json);           // validate a survey in the current format
const survey = migrateSurvey(json); // or upgrade an older schemaVersion, then validate
```

The format is also published as a JSON Schema (draft 2020-12). Point a survey file at it to get autocompletion and
checks in editors such as VS Code:

```json
{ "$schema": "https://cdn.jsdelivr.net/npm/@kvesto/schema/dist/survey.schema.json", "schemaVersion": 1, "id": "feedback", "title": "Feedback", "pages": [{ "id": "p1", "elements": [] }] }
```

To walk a survey in your own code, use `allQuestions(survey)`, `pageQuestions(page)`, `walkElements(survey, fn)` and
`findElement(survey, id)` instead of reading `page.elements`, so panels are included.

## Panels

A `panel` groups questions (and other panels) under an optional title and description. It takes `visibleIf`, and
hiding it hides everything inside. Panels only change the layout: question ids stay unique across the survey and
answers stay flat, keyed by question id.

```json
{ "id": "pet", "type": "panel", "title": "About your pet",
  "visibleIf": { "question": "hasPet", "op": "eq", "value": true },
  "elements": [
    { "id": "petName", "type": "text", "title": "Name", "required": true },
    { "id": "petAge", "type": "rating", "title": "Age", "min": 0, "max": 20 }
  ] }
```

## Repeating panels

Give a panel `repeat` and respondents add and remove copies of its contents, for example one per child. The answer
is stored under the panel id as a list of items, each keyed by question id:

```json
{ "id": "children", "type": "panel", "title": "Children",
  "repeat": { "min": 1, "max": 5, "addLabel": "Add a child", "itemTitle": "Child {n}" },
  "elements": [
    { "id": "name", "type": "text", "title": "Name", "required": true },
    { "id": "age", "type": "rating", "title": "Age", "min": 0, "max": 18 },
    { "id": "school", "type": "text", "title": "School",
      "visibleIf": { "question": "age", "op": "gte", "value": 6, "scope": "item" } }
  ] }
```

```json
{ "children": [{ "name": "Ana", "age": 7, "school": "Elm Street" }, { "name": "Ivo", "age": 4 }] }
```

A condition inside a repeating panel compares the same item with `"scope": "item"`, or any earlier question outside
the panel without it. Questions outside cannot refer to questions inside, since those have one answer per item. The
runner starts with `min` items; `SurveyModel` has `addItem`, `removeItem`, `setItemValue` and `getItems`, and item
errors use keys like `children.0.name`.

Four more options finish the container:

- `repeat.count` is an expression (`"{howMany}"`) that sets the number of items from an answer. The respondent then
  has no add or remove buttons, and the server checks the count.
- `repeat.from` is the id of an earlier choice question: the panel then has one item for each choice picked there, in
  the order picked ("which of these brands do you know?" then "rate each one"). The respondent cannot add or remove
  items. An item stays with its choice, so its answers are kept when other choices are added or removed (an item whose
  choice is unpicked is dropped, and comes back empty if the choice is picked again). The item's choice is stored under
  `$choice`, and `{$choice}` in the panel's titles, questions and item title shows its label (`"itemTitle": "About
  {$choice}"`). It cannot be used with `count`, and `max` keeps the first choices picked.
- `repeat.layout: "table"` draws one row per item, with a heading for each question.
- A repeating panel can hold another repeating panel (two levels). Its items live inside the outer item, under its own
  id: `{ "kids": [{ "name": "Ana", "toys": [{ "toy": "Car" }] }] }`. In the inner panel `scope: "item"` is the inner
  item, `"scope": "parent"` (`{$parent.q}` in expressions) is the item around it, and error keys look like
  `kids.0.toys.1.toy`. `SurveyModel` names the item around with a path:
  `model.addItem("toys", [{ panel: "kids", index: 0 }])`.
- Repeating panels can hold file, signature and recording questions; each item keeps its own files.

A `grid` can let respondents add rows: set `addRows: true` (with `minRows`, `maxRows` and `addRowLabel`). Added rows
get generated ids (`r1`, `r2`, …) next to any fixed `rows`, and `rows` may then be empty.

## Conditional logic

Any question takes `visibleIf` and `requiredIf`; pages and panels take `visibleIf`. A condition is plain JSON, never code:

```json
{ "id": "why", "type": "comment", "title": "What went wrong?",
  "visibleIf": { "any": [
    { "question": "nps", "op": "lte", "value": 6 },
    { "question": "quality", "row": "support", "op": "eq", "value": "poor" }
  ] } }
```

Operators: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `notContains`, `in`, `notIn`, `empty`, `notEmpty`.
With `gt`, `gte`, `lt` and `lte`, two numeric texts compare as numbers (`"10"` is more than `"9"`); other texts, such
as `YYYY-MM-DD` dates, compare alphabetically.
Combine them with `all`, `any` and `not`. Use `row` to test one row of a matrix. A condition can only refer to
questions that come earlier in the survey (a page condition: questions on earlier pages), which rules out cycles.
Hidden questions are skipped by validation, hidden pages by navigation, and answers to hidden questions are left
out of the response.

## Expressions

Wherever a condition goes, `{ "expr": "..." }` can stand in for a comparison, alone or inside `all` / `any` / `not`:

```json
{ "id": "discount", "type": "text", "title": "Discount code",
  "visibleIf": { "expr": "age({birthdate}) >= 65 or ({members} > 3 and {plan} = 'family')" } }
```

Expressions are parsed by Kvesto's own small parser into a syntax tree and evaluated over it, never with `eval`.
The schema checks that an expression parses and only refers to earlier questions.

| Syntax | |
| --- | --- |
| `{q}`, `{matrix.row}`, `{grid.row.column}` | An earlier answer. Inside a repeating panel, `{$item.q}` is the same item's answer. An unanswered question is `null`. |
| `1`, `2.5`, `'text'`, `"text"`, `true`, `false`, `null` | Literals |
| `or`, `and`, `not` | Logic, loosest first |
| `=` (`==`), `!=` (`<>`), `<`, `<=`, `>`, `>=` | Comparisons. Numeric text compares as a number; dates as `YYYY-MM-DD` text. |
| `+`, `-`, `*`, `/`, `%` | Arithmetic. `+` joins text when either side isn't a number. Division by zero gives `null`. |

Functions: `iif(cond, a, b)`, `isEmpty(x)`, `count(x)`, `sum(…)`, `avg(…)`, `min(…)`, `max(…)`, `round(x, digits)`,
`abs(x)`, `number(x)`, `length(x)`, `lower(x)`, `upper(x)`, `trim(x)`, `concat(…)`, `contains(list or text, x)`,
`today()`, `age(date)`, `dateDiff(from, to, "days" | "months" | "years")` and `year(date)`. Register your own on
both sides under the same name:

```ts
const functions = { vatValid: (code) => checkVat(String(code)) };
createSurvey({ survey, functions });                     // in the browser
createApp({ repository, authorize, functions });          // on the server
```

A survey that calls a function the runner or the server doesn't have is refused when it is loaded or saved, and an
expression that fails while it runs counts as false.

## Answer piping

Titles, descriptions, choice labels, page and panel titles, repeat item titles and the survey's `completedText` can
show earlier answers with `{questionId}` placeholders, updated as the respondent types:

```json
{ "id": "why", "type": "comment", "title": "Why did you pick {color}, {name}?" }
```

Choices show their labels, lists are joined with commas, `{matrix.row}` and `{grid.row.column}` pick one part, and
inside a repeating panel `{$item.q}` is the same item's answer (so `"itemTitle": "Child {n}: {$item.name}"` works).
A question hidden by logic pipes as empty. Piped answers are always inserted as text, never as HTML. A placeholder
may only name an earlier question; braces around anything that isn't a question id stay as written, and `{{` and
`}}` give literal braces. For a custom UI, `model.text(raw)` does the same.

## Calculated values

```json
{ "variables": [{ "name": "total", "expr": "{price} * {qty}" }],
  "pages": [{ "id": "p1", "elements": [
    { "id": "price", "type": "text", "inputType": "number", "title": "Price", "readOnly": true, "defaultValue": "12" },
    { "id": "qty", "type": "text", "inputType": "number", "title": "Quantity",
      "validators": [{ "type": "expression", "expr": "{qty} >= 1 and {qty} <= 10", "message": "Order 1 to 10" }] },
    { "id": "sum", "type": "computed", "title": "Total", "expr": "{total}", "decimals": 2, "prefix": "€" }
  ] }] }
```

- **Variables** (`variables` on the survey) are named expressions, usable in other expressions and in piped text
  as `{name}`. They may use each other in any order but not in a cycle, and an element may only use a variable whose
  questions come before it.
- **Computed questions** (`type: "computed"`) show a value worked out from `expr` and store it with the response.
  The server recalculates it and ignores what the client sent.
- **Expression rules** (`{ "type": "expression", "expr": "{end} > {start}" }`) may use the question they check.
- **Value rules** on any question: `defaultValue` (the starting answer), `defaultExpr` (worked out once, when the
  question is first shown), `readOnly` and `enableIf` (shown but not editable; the server refuses an answer that
  differs from the default), and `resetIf` (clear the answer when the condition becomes true).

## Triggers

`triggers` on the survey run an action when their condition becomes true (not again while it stays true):

```json
{ "triggers": [
  { "when": { "question": "member", "op": "eq", "value": "yes" },
    "action": { "type": "setValue", "question": "discount", "value": "10" } },
  { "when": { "expr": "{billing} != null" }, "action": { "type": "copyValue", "from": "billing", "to": "shipping" } },
  { "when": { "question": "eligible", "op": "eq", "value": false }, "action": { "type": "skipToPage", "page": "end" } },
  { "when": { "question": "consent", "op": "eq", "value": "no" }, "action": { "type": "complete" } }
] }
```

They can use and set any question outside repeating panels (computed questions can't be set). Prefilled answers
don't fire them, and triggers that set each other stop after a few rounds, so they can't loop forever. Triggers run
in the runner; the server validates whatever answers they produced like any others.

## Validators

Any question takes a `validators` list. Each rule runs on a non-empty answer, in order, in the runner and on the
server; the first failure is shown, with the rule's optional `message` instead of the default one:

```json
{ "id": "zip", "type": "text", "title": "Postal code",
  "validators": [{ "type": "pattern", "pattern": "[0-9]{4}", "message": "Use four digits" }] }
```

| Validator | Applies to | Fields |
| --- | --- | --- |
| `pattern` | text, comment | `pattern` (must match the whole answer; a pattern that can take very long on some answer is refused: nested repetition such as `(a+)+`, a repeated group with alternatives such as `(a|b)+` (write `[ab]+`), text that matches in too many ways such as `.*a.*b.*c`, backreferences, more than ten anchors and word boundaries (`^`, `$`, `\b`) one after the other, and with `u` more than a few `.`, `[^…]` and `\p{…}` in a pattern that has `\b` or the `m` flag), `flags` (`i`, `m`, `s`, `u`; the pattern is checked as it reads with them) |
| `length` | text, comment | `min`, `max` characters |
| `range` | rating, text with `inputType` number or date | `min`, `max` (numbers, or `YYYY-MM-DD` for dates) |
| `count` | multiple-choice, file, matrix | `min`, `max` options picked, files attached, or rows answered |
| `email`, `url` | text | |
| `custom` | any | `name` of a function you register, optional `options` |

Custom rules are functions registered on both sides under the same name. They get the answer, the validator's
`options` and the visible answers, and return `true`, `false` or an error message:

```ts
const validators = { invite: (value) => isKnownInvite(String(value)) || "Unknown invite code" };
createSurvey({ survey, validators });                     // in the browser
createApp({ repository, authorize, validators });          // on the server
```

A `custom` validator whose function isn't registered never passes, so a missing registration can't let bad data in.

## Languages

Any text in a survey can be a plain string (in the survey's `defaultLocale`, "en" unless set) or an object per
locale. Pick the locale when creating the runner:

```json
{ "defaultLocale": "en", "locales": ["en", "de"],
  "title": { "en": "Feedback", "de": "Rückmeldung" },
  "pages": [{ "id": "p1", "elements": [
    { "id": "name", "type": "text", "title": { "en": "Your name", "de": "Ihr Name" } } ] }] }
```

```ts
mountSurvey(el, { survey, locale: "de" }); // also createSurvey({ survey, locale })
```

`detectLocale(survey, { url: location.href, languages: navigator.languages })` picks one of the survey's
`locales` from a `?lang=` URL parameter (opt-in, by passing `url`) or the browser's languages. A missing translation
falls back to the language (`pt` for `pt-BR`), then to the default locale. The runner's
buttons and the validation messages come in English, Bulgarian, German, French, Spanish, Italian, Portuguese,
Dutch, Polish, Russian, Chinese and Japanese; `addLocalePack(locale, { labels, messages })` adds or overrides one.
The server answers with messages in the first `Accept-Language` the survey offers, and the dashboard takes a
`locale` too.

**Translating.** The editor's Translations tab lists every text per language, highlights the missing ones, and
exports and imports them as CSV, XLIFF 2.0 or JSON. The JSON file says what to translate and what to keep, so it can
be handed straight to an AI tool. Pass a `translate` function to the editor to fill a language with machine
translations:

```ts
mountEditor(el, {
  survey,
  // texts by key in, translations by key out: call any AI model or translation service here.
  translate: async (texts, from, to) => myAi.translate(texts, from, to),
});
```

Machine-translated texts are marked "to review" (in `translationsToReview`) until someone confirms them. A
translation that drops or changes an answer placeholder such as `{name}` is refused and reported, on import and from
`translate` alike. The same tools work without the editor: `translationTable`, `exportTranslations`,
`importTranslations`, `translateSurvey` and `markReviewed` in `@kvesto/core`.

## One question at a time

Set `"settings": { "layout": "question" }` on the survey, or pass `layout: "question"` to `mountSurvey` /
`renderSurvey`, to show one question (or panel, or content block) per screen with a progress bar. Enter goes on,
number keys pick the nth option of a choice question (or that value of a rating), and a single-choice, yes/no or
rating answer moves on by itself (`autoAdvance: false` turns that off). Logic still works per page; steps follow
it, so hidden questions and pages are skipped. Custom UIs can use `model.nextStep()`, `model.prevStep()`,
`state.steps` and `state.stepIndex`. `progressBar: true` adds the bar to the page layout too.

## Random order and A/B groups

- `choicesOrder` on a choice question is `"random"` (a new order for each respondent), `"asc"` or `"desc"` (sorted by
  label). A choice with `pinned: true`, an exclusive choice ("None of the above") and the "Other" choice keep their
  place.
- `randomize: true` on a page or panel shuffles its questions and panels. Content blocks and images stay where
  they are.
- `settings.randomizePages` shuffles the pages. The first and the last page stay in place.
- `randomGroup` on pages or panels that sit next to each other and share a name: each respondent sees only one of
  them, picked at random (an A/B test).

Every random choice comes from a seed. The runner picks one for each respondent (`createSurvey({ seed })` sets it,
`model.seed` reads it, and resumed progress keeps it) and sends it as `meta.seed`, so the response says what that
respondent saw: apply `randomizeSurvey(survey, seed)` from `@kvesto/core` to get that survey. The server does the
same before checking the answers, and refuses a response to a survey with `randomGroup` that has no valid seed. A
condition that refers to a question that a shuffle has moved after it sees that question's answer as it stands
(not yet hidden by its own condition), so keep conditions within the questions that stay in order.

## Start and end screens

`startScreen` puts a screen before the first page: an optional `title` (the survey title by default), `description`,
`imageUrl` with `imageAlt`, `buttonLabel`, and "About N minutes", worked out from the questions this respondent will
see (`"showEstimate": false` leaves it out). It is skipped when progress is resumed further on.

`endScreens` are shown after submitting. The first one whose `when` condition holds is used (one without `when`
always holds), and `completedText` when none does. A screen has a `title`, a `text` that takes answer placeholders,
an image, and an optional redirect:

```json
{ "settings": { "redirectHosts": ["example.com", "*.partner.org"] },
  "endScreens": [
    { "id": "promoter", "when": { "question": "nps", "op": "gte", "value": 9 }, "title": "Thank you!",
      "redirect": { "url": "https://example.com/review?name={name}&ref={source}", "delay": 3 } },
    { "id": "other", "title": "Thanks for your feedback" } ] }
```

The redirect address starts with a fixed `https://host/` whose host must be in `settings.redirectHosts`, or
`@kvesto/schema` refuses the survey and the runner refuses to follow it, so a survey cannot be turned into an open
redirect. The `{placeholders}` after it are answers, hidden fields and variables, URL-encoded. Until the redirect
happens the screen shows a link to it; pass `onRedirect(url)` to the runner to handle the navigation yourself.
`model.endScreen()` gives the chosen screen and its address.

## Quotas

`quotas` limits how many completed responses of a kind the survey takes, for example a panel that needs 200 of each
age group:

```json
"quotas": [
  { "id": "young", "name": "Under 30", "limit": 200, "when": { "question": "age", "op": "lt", "value": 30 },
    "action": "end", "message": "Thank you, we have all the answers we need from your group." },
  { "id": "men", "name": "Men", "limit": 100, "when": { "question": "sex", "op": "eq", "value": "m" },
    "action": "skipToPage", "page": "thanks" }
]
```

A response counts towards every quota whose `when` holds for its answers. The server counts completed responses
(not drafts, and not test responses) and checks the limit and stores the response in one step, so concurrent
submissions can never take more places than there are: the one over the limit is refused with `409`, `reason: "full"`
and the `quota` that is full, and nothing is stored. Deleting a response frees its place.

Waiting until the end would waste a respondent's time, so the runner asks the server (`POST /surveys/{id}/quota-check`,
which says which quotas are full and nothing more) when the respondent leaves a page, and only while their answers fall
in a quota. With `"action": "end"` the survey then ends with the quota's `message` (the survey's closed message when it
has none); with `"skipToPage"` the respondent is taken to the `page` (it has to be a page they can see). The check runs
in the background, so the next page may show for a moment, and Submit waits for it. Submitting is checked again whatever
the check said, and a refused submission ends the survey for both actions. `memoryStorage` and `localStorageStorage`
count their own responses for previews; they don't stop the submission.

`GET /surveys/{id}/quotas` (needs `response:read`) gives each quota's `count`, `limit` and whether it is `full`, and
the dashboard shows them as bars above the results when it is given an `api`.

## Review page, editing and emails

- `settings.reviewPage: true` ends the survey with a page that lists every answer by page, each with a **Change**
  link, and a Submit button. The last button before it reads "Review".
- `mountSurvey(el, { survey, initialAnswers, mode: "display" })` shows a stored response as read-only text (no
  inputs), for a back office or printing. `reviewPages()` and `answerLines()` give the same text as data.
- `settings.allowEdit: true` lets whoever holds a response's resume token open it again (`/resume`) and change it with
  `PATCH`. It stays submitted (it can't go back to a draft) and no emails are sent again.
- `settings.notify: { to: [emails], includeAnswers? }` emails the owners about each completed response, with a link;
  answers marked `pii` are never in it. `settings.autoresponder: { question, subject?, message, includeAnswers? }`
  emails the respondent at the address in that email question (`{piping}` works in the subject and message).
  The server sends nothing itself: pass `createApp({ sendMail, publicUrl })`. A failed send is logged and the response
  is kept.

## Remote and cascading choices

`choicesFrom: { source: "cities", dependsOn: ["country"] }` asks the host for the choices. The host registers the
source by name, so the core makes no network calls of its own:

```js
createSurvey({
  survey,
  choiceSources: {
    cities: ({ country }) => fetch(`/api/cities?c=${country}`).then((r) => r.json()), // [{ value, label }]
  },
});
```

The source runs once the `dependsOn` questions are answered, and again whenever one of them changes. The picks below a
changed parent are cleared at once, and an answer that arrives for older parameters is ignored. While it loads the
question has the class `kv-loading`; a failed source leaves no choices and the class `kv-choices-failed`. Remote
choices are not allowed inside repeating panels.

To let the server do the fetching, list the sources in `createApp({ choiceSources: { cities: { url:
"https://api.example.com/cities?country={country}", items: "data", valueField: "id", labelField: "name" } } })` and use
`httpChoiceSource({ baseUrl, surveyId, name: "cities" })` as the source. The URL is fixed by the host; only the
declared `dependsOn` answers fill its `{placeholders}` (URL-encoded), the address must pass the same checks as
webhooks, and answers are cached for `cacheSeconds` (300 by default). The server accepts any value for such a question.

## Test responses

`generateResponses(survey, { count: 50, seed: "demo" })` returns random answers that follow the survey's logic (hidden
questions stay empty, repeating panels get items) and its rules (lengths, ranges, masks, exclusive choices). The same
seed gives the same answers. Files, signatures, recordings and custom question types are not generated (locations, barcodes and the research types are).

On the server, `POST /surveys/{id}/test-responses` with `{ count, seed? }` stores them marked `meta.test: true`.
Lists, exports, summaries and `maxResponses` leave them out; add `test=include` (or `test=only`) to a list or export to
see them, and `DELETE /surveys/{id}/responses?test=true` removes all of them. A respondent's own `meta.test` is
ignored.

## Score presets (NPS, CSAT, CES, Likert)

A `rating` question can carry a `metric`, and the dashboard (and `summarizeResponses`) then reports the standard score
instead of a plain average:

| `metric` | Scale | Score |
|----------|-------|-------|
| `nps` | 0 to 10 | % promoters (9–10) minus % detractors (0–6), from -100 to 100 |
| `csat` | 1 to 5 | % in the top two points |
| `ces` | 1 to 7 | the average, with the % who agree (6–7) |
| `likert` | any scale of 3 points or more | % in the top two points (agree), with the % in the bottom two |

The schema refuses a scale that isn't the usual one for `nps`, `csat` and `ces`. `lowLabel` and `highLabel` show what the
two ends mean under the scale. The editor's palette has a ready-made NPS, CSAT, CES and Likert question.

## Calling the host from a trigger

`{ "type": "call", "name": "lookupVat", "wait": true }` is a trigger action that runs a function your page registers:

```js
createSurvey({
  survey,
  actions: {
    lookupVat: async ({ answers, setValue, signal }) => {
      const company = await fetch(`/api/vat/${answers.vat}`, { signal }).then((r) => r.json());
      setValue("company", company.name);
    },
  },
  onActionError: (name, error) => report(name, error), // default: console.error
});
```

The function runs when the trigger's condition becomes true (not on every change while it stays true). Its context has a
copy of the answers and variables, the locale, `setValue(question, value)` (rules and other triggers run again),
`skipToPage(page)`, `complete()` and an `AbortSignal` that fires on `dispose()`; after that, `setValue` does nothing.
With `wait: true` Next and Submit are disabled and the form has `aria-busy="true"` until it settles. A function that
throws doesn't stop the survey. A survey whose triggers call a name you didn't register fails in `createSurvey`. The
server doesn't run triggers; it checks the answers they set like any other.

## Typed answers

Write the survey as a TypeScript constant and get the type of its answers:

```ts
import { defineSurvey, type InferAnswers } from "@kvesto/core";

export const poll = defineSurvey({
  schemaVersion: 1,
  id: "poll",
  title: "Poll",
  pages: [{ id: "p", elements: [
    { id: "name", type: "text", title: "Name", required: true },
    { id: "color", type: "single-choice", title: "Colour", choices: [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }] },
  ] }],
} as const);

type Answers = InferAnswers<typeof poll>; // { name: string; color?: "red" | "blue" }
```

Required questions are required keys; choices are literal unions (from a shared list too); an Other choice adds
`"_other"`; matrices, grids and multi-text are objects; a repeating panel is an array of its items' answers. Panels that
don't repeat are looked through, and content blocks and computed values have no answer. `as const` keeps the literals.
Choices from a remote source or carried from another question are plain `string`s.

## Versions

A survey that was never published is live as you edit it. Once you call `POST /surveys/{id}/publish` (with an optional
`{ "note": "…" }`), that publish is a numbered version that never changes, and it is what respondents get from
`GET /surveys/{id}`, the hosted page and the checks on their answers. `PUT /surveys/{id}` from then on changes only the
draft, which editors read with `GET /surveys/{id}?draft=true`; publish again to release it. Every response carries
`surveyVersion`, and `GET /surveys/{id}/responses?version=2` lists one version's responses. `GET /surveys/{id}/versions`
lists the versions, `GET /surveys/{id}/versions/{n}` reads one, and `POST /surveys/{id}/versions/{n}/rollback` copies it
into the draft and publishes it as a new version, so history is never rewritten. `diffSurveys(before, after)` (in
`@kvesto/core`) lists what changed between two versions.

## Hidden fields

Declare values your site passes in without a visible question, such as a campaign or your own user id:

```json
{ "hiddenFields": ["source", "userId"],
  "pages": [{ "id": "p1", "elements": [
    { "id": "code", "type": "text", "title": "Your {source} code", "visibleIf": { "question": "source", "op": "eq", "value": "newsletter" } } ] }] }
```

```ts
mountSurvey(el, { survey, hidden: { userId: currentUser.id } });
mountSurvey(el, { survey, hiddenFromUrl: location.href }); // opt-in: ?source=newsletter
```

Only declared fields are read; other URL parameters are ignored. They work in conditions, expressions and piped text
like answers, are stored in the response's `meta.hidden`, and the server uses them when it validates. Filter by
them with `GET /surveys/{id}/responses?hidden=source:newsletter`, or in the dashboard.

## Saving progress and coming back

With a storage adapter that has `saveProgress`, the runner saves the answers so far after every page (or step) and
reports a resume token:

```ts
const model = createSurvey({ survey, storage, onProgress: (token) => rememberSomewhere(token) });
// later, maybe on another device:
const draft = await storage.loadProgress(survey.id, token);
const resumed = createSurvey({ survey, storage, resume: draft! }); // same answers, same page; completing finishes it
```

`localStorageStorage` keeps one draft per survey in the browser. `httpStorage` saves a partial response on the
server: `POST /surveys/{id}/responses` with `"status": "partial"` returns a `resumeToken`, which updates or completes
it with `PATCH /surveys/{id}/responses/{responseId}` and loads it back with `POST …/{responseId}/resume` (the
token goes in the body, never the URL). Partial answers are checked, but nothing is required until completion, and
only the token can change a partial response; a completed one can't be changed. Lists and counts leave partial
responses out unless asked (`?status=partial` or `?status=all`). The dashboard shows the completion rate and where
people stop, and can include partial responses in the results.

The hosted page (`/s/{id}`) does this itself: it keeps the resume token in the browser's `localStorage` (one per
survey, forgotten when the survey is completed), so someone who closes the tab or comes back the next day finds
their answers and the page where they were. It never resumes in kiosk mode (`?mode=kiosk`), where the next person
must start clean.

`renderSurvey` and `mountSurvey` take `headingLevel: 1` to make the survey's title an `h1` (and page titles `h2`)
when the survey is the whole page, as on the hosted page; the default is `h2` and `h3`, for a survey inside a page
that has its own `h1`. `createSurvey` takes `completeResponses` (the number of responses the survey already has):
with `settings.maxResponses` reached, the survey opens on its "full" screen instead of when someone submits.

## Templates and the question library

`surveyTemplates` lists four starter surveys (customer feedback, NPS, event registration, job application) and
`getTemplate("nps")` gives a copy you can edit. The editor's Templates tab starts a survey from one.

Pass `library` to the editor (an `httpStorage`, or `localStorageStorage()` in a browser) and a Library tab saves the
selected question or panel for reuse, and adds saved ones to any survey. On the server the library belongs to the
workspace named by the `X-Kvesto-Workspace` header. Conditions are left out of what is saved, because they point
at other questions of the survey it came from.

## Lint and the command line

`lintSurvey(survey, options)` finds things the schema allows but people regret. Each issue has a `rule`, a `severity`
(`warning` for a likely mistake, `hint` for a design suggestion), a message, the element or page it is about and its
JSON `path`. The editor's Issues tab shows the same issues.

| Rule | Severity | Finds |
|---|---|---|
| `image-alt` | warning | an image with empty alt text |
| `unreachable` | warning | a page or element whose `visibleIf` can never be true |
| `never-true` | warning | an impossible `requiredIf`, `enableIf`, `resetIf`, trigger or end screen condition |
| `required-hidden` | warning | a required question that can never be shown |
| `long-survey` | hint | more than 50 questions (`maxQuestions`) |
| `unbalanced-rating` | hint | a rating with an even number of points |
| `no-none-option` | hint | a multiple-choice with no "other" or exclusive choice |
| `wide-matrix` | hint | a matrix with more than 5 columns (`maxMatrixColumns`) |
| `unknown-action` | warning | a trigger that calls a host function the page doesn't register (only with `actions`) |

The `kvesto` command does the same from a terminal:

```powershell
npx kvesto validate survey.json
npx kvesto lint survey.json --strict
npx kvesto export survey.json responses.json --out responses.csv
npx kvesto serve
```

`validate` also prints a warning (the exit code stays 0) for each property the format doesn't have, such as `isRequired`: the
schema ignores it, so it does nothing. The warning suggests the real name (`required`). A misspelled key directly inside
`settings`, or on a custom question type, is not reported, since those accept any key.

`lint` exits with 1 when there is a warning (with `--strict`, a hint too), `--json` prints the issues as JSON.
`lintSurvey(survey, { actions: ["notify"] })` and `kvesto lint survey.json --actions notify,track` list the host
functions your page registers with `createSurvey({ actions })`, so a trigger that calls another name is reported
(`createSurvey` refuses to start such a survey). The editor's `actions` option does the same in its Issues tab.
`export` reads the responses as an array or as the `{ items }` the API returns. `serve` starts `@kvesto/server`, which
you install separately.

## Analysing results

`crossTab(survey, responses, rowId, columnId)` counts how many answered each pair of choices. Each cell has its count,
the row and column percentages, the count expected if the two questions were independent, and (when both questions
take one answer) a z test of the column against the other columns: `differs` is `higher` or `lower` when the share is
different at the 5% level (`alpha` changes that). With two single-answer questions the result also has Pearson's
chi-square test of independence; it is left out for multiple choice, where one response is in several cells. `base`
is the number of responses that answered both questions.

The runner records the seconds spent on each page (and on each question, in a survey shown one question at a time) in
`meta.timings`. `timingSummary` gives the median, mean and 90th percentile for each, `funnel` counts how many
responses reached each page, and `metricTrend(survey, responses, questionId, "week")` gives an NPS, CSAT, CES or
Likert score by `day`, `week` (from Monday) or `month`. The dashboard's **Analysis** view shows all of these.

### Open text

`textFrequencies(answers, { locale: "bg" })` returns the words and two-word phrases people use most, most used first,
with the number of answers each is in. Small words are left out for `en`, `bg`, `de`, `fr` and `es` (add your own with
`stopWords`, or `keepStopWords: true` to keep the built-in ones in); a phrase shows from the second time it is said.
The dashboard's **Analysis** view shows this for each text question that is not marked `pii`.

For sentiment or topics, give the dashboard (or call `analyzeOpenText` yourself) a function of your own:

```ts
mountDashboard(target, {
  storage,
  analyzeText: async (texts, { questionId, title, locale }) => ({
    sentiment: { positive: 12, neutral: 5, negative: 3 },
    topics: [{ label: "delivery", count: 7 }],
  }),
});
```

Kvesto calls no model itself. The function gets the answers of one question (at most 500), never an answer to a `pii`
question and never a masked one, and what it returns is shown as it is.

## Shared reports

To give someone the results without the responses, open **Share this view** under the dashboard results, name the
report and create its link. It saves the dates, filters, cross-tab, funnel and times you have chosen, and the link
(`/app#report=…`, or `GET /reports/shared` with the token as a Bearer header) shows only numbers. The token opens that
report and nothing else, can expire, and is revoked from the same card (or `DELETE /surveys/{id}/reports/{reportId}`).

A shared report never contains an answer, a typed text, a file or a question marked `pii`. It also hides every group
smaller than the survey's `settings.reportMinimum` (default 5; a report can ask for a higher one): a count under it shows
as `< 5`, cross-tab cells under it are hidden, and a filter or cross-tab with too few responses shows nothing, so a small
segment cannot single out a person. A report with too few matching responses says so (`suppressed: true`) and gives no
number at all, not even how many matched (`base` is left out).

A report cannot filter on personal data either, since the number of matches would give the answers away one guess at a
time. A `where` or `hidden` filter that rests on a `pii` question is refused (400), and so is `excludeFlagged` when a
`pii` question has an attention check. That covers a question that was `pii` in an earlier published version or when a
response was stored, and everything worked out from one: a computed question, a variable, a default expression, choices
carried from another question, a trigger that sets or copies a value, a repeating panel that holds one, and a hidden
field that fills one. The report shows nothing about those questions, a saved report with such a filter is no longer
served (403), and a `where` naming a question the survey does not have is refused.

A hidden count must not come back by subtraction either. When a question would hide exactly one of its counts (so the
number who answered, minus the others, would give it back), its next-smallest count is hidden too; the same goes for each
row and column of a cross-tab with its total, and for the row and column totals with the base, until none hides exactly
one. A question with a hidden count shows no average and no score (NPS, CSAT, CES, Likert), since those would solve for
it; in a cross-tab, a shown cell leaves out its percentage of a hidden total and its expected count, and the chi-square
test is left out. A report with no count under the minimum is unchanged.

The threshold lowers the risk, it does not remove it: someone given the same report with slightly different filters,
or two reports that share a question, can still subtract one total from another, so keep the minimum high for small
surveys.

## Reviewing and approving responses

A response can be handled without changing it: `PATCH /surveys/{id}/responses/{responseId}/review` sets a `status`
(`new`, `in-review`, `approved`, `rejected`, or any of `settings.reviewStatuses`), an `assignee`, `tags` and adds a
`note`. The list and the CSV export filter by `?review=`, `?assignee=` and `?tag=` (`review=new` also finds responses
nobody has touched). In the dashboard, open a response in the table and press **Review**.

For an approval process, list the steps in `settings.workflow`:

```json
"workflow": [
  { "name": "Team lead", "approvers": ["lead@example.com"] },
  { "name": "Finance", "approvers": ["money@example.com"], "when": { "question": "amount", "op": "gt", "value": 1000 } }
]
```

When a response goes to `in-review`, the first step's approvers are mailed (through `sendMail`). Each
`POST …/decisions` with `approve` or `reject` (and a comment, and optionally a `reply` mailed to the respondent) moves
it on: the last approval makes it `approved`, a rejection `rejected`. A `reply` may only go to an address of the
response: one of its email answers, the contact whose invitation it answered, or a respondent id that is an email
address. For any other address, a caller with `response:read-pii` gets 400 and nothing is decided; for a caller without
it the decision is taken and no mail is sent, with the same reply, so it cannot be used to test addresses. A signed-in user must be listed as an approver (by
id or email) unless they are an owner; admin keys and tokens may decide. A step whose `when` does not hold for the
answers is skipped, except one whose `when` reads a `pii` question (or anything worked out from one): it applies to
every response, since whether it waits would tell the answer. Every change is in the audit log and fires `response.reviewed`.

With `"responseEdits": true`, `PUT …/answers` corrects answers. They are checked like a submission, the old answers are
kept as a revision (`GET …/revisions`), and `responses.csv?answers_as=original` exports the answers as first submitted.
A quiz response is scored again on the corrected answers (`meta.quiz`), and a score that was already released stays
released. When a step that applies to the corrected answers has not approved an `approved` response, the response goes
back to `in-review` and that step's approvers are mailed; an approval counts only for the step that gave it. A
rejection stays. The same holds when a respondent changes or completes a response with their token. For a caller without
`response:read-pii`, the survey's conditions and rules see no personal answer while the corrected ones are checked,
and a quiz score that rests on a personal answer is left as it was. The new actions are `response:review` and `response:edit`.

The editor's survey properties have an **Approval steps** section for `settings.workflow`. Pass its `members`
option (a workspace's members from `GET /workspaces/{id}/members`) and approvers are picked from a list: a member is
written by email when they have one, so they are mailed, and by user id otherwise.

## Response quality flags

Add `"quality": {}` to a survey's `settings` and the server marks each completed response that shows signs of
careless or repeated answering, in `meta.quality` (`{ "flags": ["speeder"], "seconds": 12.4 }`). Nothing is blocked or
deleted: the flags are for whoever reads the results.

| Flag | Raised when | Setting |
| --- | --- | --- |
| `speeder` | it took less than a fraction of the median time (needs the page times the runner records, and at least 5 responses with one) | `speederFraction`, default 0.33 |
| `straightline` | the same column was picked in every answered row of a matrix, or the same cells in every row of a grid, across at least this many rows | `straightlineRows`, default 5 |
| `duplicate` | an earlier response has exactly the same answers, within this many minutes | `duplicateWindowMinutes`, default 60 |
| `lowEffort` | a text answer is one repeated character, all text answers are identical, or all are under 3 characters | none |
| `attentionFailed` | a question with `"attentionCheck": { "expected": "b" }` was answered otherwise (or skipped) | none |

The median moves as responses arrive, so `POST /surveys/{id}/quality/recompute` works every flag out again. Filter with
`?flag=speeder` or `?unflagged=true` (the list and `responses.csv`). The dashboard has a **Leave out flagged responses**
toggle that also applies to shared reports. Responses that fail the honeypot or the CAPTCHA are refused, so there is
nothing to flag.

Flags are read by people who may not read personal answers, so a `pii` question (or one worked out from one, also when
the response was stored while it was `pii`) is never looked at: an attention check on it raises nothing, and neither do
its rows or texts for `straightline` and `lowEffort`. The flag functions are exported from `@kvesto/core` (`qualityFlags`, `qualityReport`).

## Exporting for SPSS, Stata and R

```ts
import { responsesToSav, responsesToDta, responsesToR } from "@kvesto/export";

responsesToSav(survey, responses, { weights: { r1: 1.4 } }); // Uint8Array: write it to survey.sav
responsesToDta(survey, responses);                           // Uint8Array: survey.dta (Stata 14 and later)
const { csv, script } = responsesToR(survey, responses);     // survey.csv and survey.R, side by side
```

The dashboard has the same three under **SPSS**, **Stata** and **R**. Each question becomes variables named from its
id: a single choice is a number (1, 2, 3 in the order of the choices) with its labels, a multiple-choice question has a
0/1 variable for each choice (`likes_x`), yes/no is 0/1, ratings and sliders are numbers, and everything else is text.
Unanswered questions are missing values. `weights` (a map of response id to weight, or a function) adds a `weight`
variable: SPSS uses it as the file's weight, in Stata analyse with `[pw=weight]`, in R pass it to your survey design.
Text is cut at 255 bytes in `.sav` and 2045 in `.dta`; the CSV that goes with the R script keeps all of it.

## Privacy

- Mark questions that collect personal data with `"pii": true`. The server masks those answers (`[redacted]`) in
  response lists, CSV exports and webhooks unless `authorize` allows the `response:read-pii` action (`apiKeyAuth`
  allows it only with a key). Without that action, an `answer=` filter on such a question is refused (403), since
  the number of matches would give the value away. `maskAnswers` in the core does the same for your own outputs. A
  response keeps which of its answers were personal when it was stored (`piiKeys`), so they stay masked after the
  mark, the question or its panel is removed from the survey; the filter then matches no such response.
- `{ "type": "boolean", "consent": true, "title": "I agree to …" }` is a consent checkbox (the editor's "consent"
  preset): it has to be ticked before submitting, and the server records the text and the time in `meta.consent`.
- `settings.anonymous` keeps no respondent id, no hidden fields except `settings.anonymousHidden`, and no client meta.
  The server never stores IP addresses or user agents.
- `settings.retentionDays` deletes responses and their files that are older, when `app.privacy.purge()` runs
  (`createApp({ purgeEverySeconds })` runs it on a timer; the `kvesto-server` command does at start and then every
  `KVESTO_PURGE_HOURS`, 24 by default).
- Every response comes back with a `resumeToken`, with which the respondent can download it
  (`POST …/responses/{id}/mine`) or delete it (`POST …/responses/{id}/forget`). Admins delete with
  `DELETE /surveys/{id}/responses/{responseId}` (`response:delete`), which removes the files too. On an admin's delete
  and on the purge a file goes with the last response that mentions it: while another response of the survey names the
  same file (the same submission sent twice, say), it stays. **Forgetting** is stricter: a file belongs to the response
  that first named it, and `forget` deletes that response's files even when others name them, so naming someone's
  upload can't keep it alive. Files uploaded before this version have no recorded owner and follow the first rule.

## Availability

```json
"settings": {
  "opensAt": "2026-06-01T09:00:00+02:00",
  "closesAt": "2026-06-30T18:00:00+02:00",
  "maxResponses": 500,
  "oneResponsePer": "respondent",
  "requireRespondent": true,
  "anonymous": true,
  "closedMessage": "Thanks, we have all the answers we need."
}
```

Outside the window, once `maxResponses` complete responses are in, or when this person has answered already, the
runner shows `closedMessage` (or a built-in text for the reason) instead of the survey, and the server refuses the
response with a `reason` of `not-open`, `closed`, `full`, `answered` or `sign-in`. `surveyAvailability(survey, ctx)`
in the core does the same check for your own code.

`oneResponsePer: "browser"` is remembered in the browser and enforced on the server by a random id the runner
sends; clearing site data gets around it. `"respondent"` and `requireRespondent` are enforced by the server, with the
id from `createApp({ identifyRespondent: (c) => … })`, which reads your own session or token and returns a stable id
(or null). Responses keep it as `respondentId`, except in an `anonymous` survey, where only a salted hash
(HMAC with `createApp({ respondentSecret })`) is kept, enough to refuse a second response.

`settings.antiSpam` adds bot friction that the server enforces: a honeypot field, a minimum time to complete, a
CAPTCHA token (the runner's `challenge` option; Turnstile, hCaptcha and reCAPTCHA verifiers on the server) and
duplicate detection. The server also has rate limits; see the
[server README](../../packages/server/README.md#rate-limits-and-spam).

## Themes

The default stylesheet is built on CSS custom properties. Pick a preset or set variables (without `--kv-`):

```ts
mountSurvey(el, { survey, theme: "dark" });             // light (default), dark, auto, compact, contrast
mountSurvey(el, { survey, theme: { preset: "auto", "color-primary": "#e11d48", radius: "0" } });
```

`auto` follows the device's light or dark setting. A survey can carry its own look in `settings.theme` (the same
shapes); the `theme` option overrides it. The variables are listed in `THEME_VARIABLES`, `themeToCss(theme)` turns a
theme into a stylesheet rule, and the old `--kv-accent` and `--kv-error` still work. The editor's Theme tab edits a
survey's theme with a live preview and exports it as CSS or JSON.

The editor and the dashboard have their own light, dark and auto looks: pass `theme: "dark"` (or `"auto"`) to
`mountEditor` / `mountDashboard`, or switch with the menu in their toolbar.

## Quizzes and scoring

```json
{ "settings": { "quiz": { "passMark": 0.7, "showCorrect": true, "timeLimit": 600 } },
  "pages": [{ "id": "p1", "timeLimit": 120, "elements": [
    { "id": "capital", "type": "single-choice", "title": "Capital of France?", "correctAnswer": "paris",
      "choices": [{ "value": "rome", "label": "Rome" }, { "value": "paris", "label": "Paris" }],
      "feedback": { "correct": "Right!", "wrong": "It is Paris." } },
    { "id": "primes", "type": "multiple-choice", "title": "Primes", "correctAnswer": ["2", "3"], "points": 2,
      "partialCredit": true, "penalty": 0.5, "choices": [{ "value": "2", "label": "2" }, { "value": "3", "label": "3" }, { "value": "4", "label": "4" }] }
  ] }] }
```

A question scores through `correctAnswer` (worth `points`, default 1; lists and matrices can give `partialCredit`,
minus `penalty` per wrong pick), or through `score` on its choices for assessments. `score()`, `score('q1')` and
`maxScore()` work in expressions, so a variable can turn a score into a result ("advanced") without quiz mode. With
`settings.quiz` the completion screen shows the score, pass or fail against `passMark`, and with `showCorrect` the
right answers and `feedback`. `releaseScores: "manual"` keeps the score back until someone calls
`POST /surveys/{id}/responses/{responseId}/release`. `timeLimit` (whole survey, or per page) shows a countdown;
when a page's time is up the survey moves on, and when the survey's is up it submits what was answered. Such a
submission (`meta.quiz.timedOut` or `meta.timedOut`) may leave required questions unanswered, but only when the
server can tell the time is up: `GET /surveys/{id}` sends a signed `X-Kvesto-Start` time with a timed survey,
`httpStorage` sends it back as `meta.start`, and the claim counts once the survey's shortest time limit has passed
since then (5 seconds of clock slack; for a draft finished later, since the start time it was created with, else
since it was created). Otherwise the claim is dropped and the answers are checked in full. A consent box is never
skipped. The server always recalculates the score into `meta.quiz` and ignores one the client sent. The dashboard shows the average,
pass rate and score distribution.

Who can see what: with `releaseScores: "manual"`, no reply to the respondent (submitting, completing a partial
response, or reading their own response) carries the score until it is released, and `GET /surveys/{id}` leaves the
answer keys (`correctAnswer`, `points`, `partialCredit`, `penalty`, `feedback`, choice `score`) out for callers who
can't save surveys, unless an expression uses `score()` or `maxScore()`. In every other case the browser works out
and shows the score, so the answer keys are public. Time limits are a guide, not a control: they run in the
browser, restart if the respondent resumes, and the server doesn't refuse a late submission.

## Content blocks and images

Pages and panels can also hold elements that show something but take no answer:

```json
{ "id": "intro", "type": "content", "markdown": "Thanks for joining, **{name}**.\n\n- It takes 2 minutes\n- [Privacy](https://example.com/privacy)" },
{ "id": "logo", "type": "image", "src": "https://example.com/logo.png", "alt": "Example Ltd logo", "width": 160 }
```

`markdown` takes a small, safe subset: paragraphs, `**bold**`, `*italic*`, `[links](https://…)` (http, https,
mailto and relative only) and `-` or `1.` lists, plus answer placeholders. It is turned into DOM nodes, never HTML.
A block may also carry raw `html`, which is shown only if you pass a sanitizer, such as DOMPurify, to the renderer:
`mountSurvey(el, { survey, sanitizeHtml: (html) => DOMPurify.sanitize(html) })`. Otherwise the Markdown is shown.
Image `src` must be an http(s) URL, a relative path or a `data:image` URL. Both take `visibleIf`.

## Custom question types

Register a type once, then use it in surveys as `"type": "x-…"`:

```ts
import { registerQuestionType, z } from "@kvesto/core";

registerQuestionType({
  type: "x-colour",
  label: "colour",                                             // name in the editor palette
  schema: z.looseObject({ palette: z.array(z.string()).optional() }), // checks the question's JSON
  validate: (question, value) => (/^#[0-9a-f]{6}$/.test(String(value)) ? null : "Pick a colour."),
  render: ({ value, setValue, document, id, labelId }) => {
    const input = document.createElement("input");
    Object.assign(input, { type: "color", id, value: value ?? "#000000" });
    input.setAttribute("aria-labelledby", labelId);
    input.addEventListener("input", () => setValue(input.value));
    return { element: input, update: (v) => (input.value = v ?? "#000000") };
  },
  summarize: (question, values) => ({ samples: values.map(String) }),  // dashboard
  editorDefaults: { palette: ["#ff0000"] },                            // new questions from the palette
});
```

Register the same types on the server (`createApp({ questionTypes: [colour] })`) so answers are validated there
too. A survey that uses an unregistered type, or breaks a type's `schema`, is refused when it is loaded or saved.
Without `render` the runner shows a text input; without `validate` any answer is accepted; without `summarize` the
dashboard lists the latest answers.

The view `render` returns may also have a `destroy()`, called once when the view is taken away: the page changes away
from the question (or gives way to the review, end or closed screen), the rendered survey is destroyed, or the items
of the repeating panel it is in are drawn again (one added or removed). Stop timers and requests there, and remove
listeners added to `window` or `document`; the question gets a new view when it is shown again. It is optional:
`@kvesto/payments` stops asking for the payment's status in it, and `@kvesto/scheduling` stops listening for the
widget's messages.

```ts
render: ({ setValue, document }) => {
  const onMessage = (e: MessageEvent) => setValue(String(e.data));
  window.addEventListener("message", onMessage);
  return { element: document.createElement("div"), destroy: () => window.removeEventListener("message", onMessage) };
},
```

`validate` sees only the answer. For a check that needs a provider or a database (a payment is paid, a booking exists),
pass `createApp({ verifyAnswers })`: it is called for each completed response, after the other checks, and refuses it
with problems at the right questions. It can be a list, and a verifier given as `{ verify, commit, release }` has
`commit` called only when every verifier accepted and the response is about to be stored, to use up what it checked;
the optional `release` gives that back when another commit refuses or the response can't be stored. When a completed
response is edited (`settings.allowEdit`), all three get its stored answers as a third argument, so a verifier can
skip what the response holds already instead of refusing it as used. `@kvesto/payments` (`x-payment`, with the amount
fixed by the survey and the status taken only from the provider's signed webhook) and `@kvesto/scheduling`
(`x-booking`, a Calendly widget whose booking the server looks up) are made this way.

## File uploads

Files are stored by the storage adapter's optional `uploadFile` as soon as the respondent picks them. `httpStorage`
sends them to the server; `memoryStorage`, `localStorageStorage` and runs without storage embed them in the answer
as base64 `data:` URLs (set `maxSize`: browsers cap localStorage at a few MB).

## JSON Schema interop

`answersJsonSchema(survey)` returns a JSON Schema (draft 2020-12) for the answers of a response, so a system that
doesn't run Kvesto can check submissions: types, choice values, ranges, lengths, patterns, matrix rows, repeat items
and file objects. `surveyFromJsonSchema(schema)` goes the other way and returns `{ survey, issues }`: a draft survey
with one question per property (enums become choices, small integer ranges become ratings, nested objects become
panels with prefixed ids) and a list of what couldn't be carried over.

Limits: JSON Schema can't express conditional logic, so a question with `visibleIf` or `requiredIf`, or on a
conditional page or panel, is optional in the answers schema; expressions, custom validators and custom question
types aren't checked; partial (in-progress) responses fail its `required`. In the other direction `oneOf`, `anyOf`,
`allOf`, `if`, `dependent*` and lists of objects are reported in `issues` and left out. Use `validateAnswers` for the
full check.
