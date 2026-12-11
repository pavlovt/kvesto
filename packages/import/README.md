# @kvesto/import

Turns a spreadsheet into a [Kvesto](https://github.com/pavlovt/kvesto) survey: an
[XLSForm](https://xlsform.org) workbook, or a plain list of questions in `.xlsx` or `.csv`. The result is a valid draft
survey and a report of everything that couldn't be taken over as it was. Nothing is dropped silently.

It has no dependencies besides `@kvesto/core`, and runs in browsers and in Node 22.12+ (it unzips with
`DecompressionStream`).

```ts
import { importSurvey } from "@kvesto/import";

const { survey, format, issues } = await importSurvey(await file.arrayBuffer(), { fileName: file.name });
// format: "xlsform" | "question-list"
for (const issue of issues) console.log(issue.sheet, issue.row, issue.message);
```

`importSurvey(data, { fileName?, id?, title? })` takes the file's bytes (or CSV text). A workbook with a `survey` sheet
is read as an XLSForm; any other workbook's first sheet, and a CSV file, are read as a question list. The title comes
from the XLSForm's settings, or else from the file name. Files over 20 MB (`MAX_IMPORT_BYTES`) and old `.xls` files are
refused with an error that says what to do.

The editor's **Templates** tab has an "Import from a spreadsheet" box that uses this package: the imported survey
replaces the one being edited, as one undo step.

## XLSForm

What is taken over:

- **Questions:** `text` (`multiline` makes it a long answer), `integer`, `decimal`, `range` (a rating or a slider),
  `select_one` (`minimal` or `autocomplete` makes it a dropdown), `select_multiple`, `or_other`, `rank`, `date`,
  `time`, `dateTime` (as a date), `geopoint`, `geotrace`, `geoshape`, `image` (a signature with `signature`),
  `audio`, `video`, `file`, `barcode`, `acknowledge` and `note`.
- **Structure:** `begin group` becomes a panel and `begin repeat` a repeating panel, with `repeat_count` as a
  fixed or computed count. Repeats nest two levels deep.
- **Logic:** `relevant`, `required`, `constraint` (with its message), `read_only` and `default`, from XPath into
  Kvesto's expression language (`${q}` → `{q}`, `.` → the question itself, `selected()`, `count-selected()`,
  `string-length()`, `if()`, `div`, `mod`, and the functions both languages have). `regex(., '…')` becomes a
  pattern rule.
- **Other rows:** `calculate` rows become variables (from their `calculation`), `hidden` rows hidden fields.
- **Languages:** `label::English (en)` and the like become translations.

Reported and left out: metadata rows (`start`, `deviceid`, …), `choice_filter`, external choice files
(`select_one_from_file`), appearances Kvesto has no equivalent for, and any expression that doesn't translate (the
question is kept without it).

## Question lists

One row per question, with a header row. Column names are matched loosely (case and spaces don't matter):

| Field | Column names |
|---|---|
| Question (required) | question, title, label, text, question text, prompt, item |
| Type | type, question type, kind, format, answer type |
| Choices | choices, options, answers, answer options, values |
| Required | required, mandatory, compulsory |
| Id | id, name, key, variable, code |
| Description | description, help, hint, help text, note |
| Page | page, section, group |
| Scale | min, minimum, from, scale min / max, maximum, to, scale max |

Choices go in one cell, separated by `|`, `;` or line breaks (or commas when none of those is used). Types can be
Kvesto's own names or common ones: radio, checkbox, dropdown, paragraph, linear scale, likert, yes/no, number, email,
date, phone, url, ranking, file, signature and more. A row without a type is a text question, or a single choice when
it has choices. A new value in the page column starts a new page. Unused columns and unknown types are reported.

## Not done

Other form builders' own export formats, `.xls` (Excel 97–2003), `.ods`, choice filters and external choice files.

## License

MIT
