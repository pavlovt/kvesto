# {{name}}: notes for AI agents

This is a Kvesto project: surveys are JSON documents ([Kvesto](https://github.com/pavlovt/kvesto)).

## Check a survey

{{#if example}}
- `npx kvesto validate surveys/{{surveyFile}}` checks it against the schema, reports each problem at its path and warns about properties the format ignores. Run it after every edit.
- `npx kvesto lint surveys/{{surveyFile}}` finds mistakes the schema allows (unreachable conditions, missing references).
{{/if}}
{{#unless example}}
- `npx kvesto validate path/to/survey.json` checks a survey against the schema, reports each problem at its path and warns about properties the format ignores. Run it after every edit.
- `npx kvesto lint path/to/survey.json` finds mistakes the schema allows.
{{/unless}}

## The format

Read the [format reference](https://pavlovt.github.io/kvesto/format.md): every question type with its required fields and a minimal example, and the condition shapes. The JSON Schema is `@kvesto/schema/survey.schema.json`. Do not guess field names from other survey tools.

## Mistakes to avoid

1. Question types and field names from SurveyJS: use `single-choice`, not `radiogroup`, and `id`, not `name`.
2. `isRequired` instead of `required`: an unknown property is ignored without an error.
3. Text where a `{ "label" }` goes: choices are `{ "value": "a", "label": "A" }`, never bare strings.
4. A condition written as a string: use `{ "question": "q1", "op": "eq", "value": "a" }` or `{ "expr": "{q1} = 'a'" }`.
5. An id with spaces: ids are letters, digits, `_` and `-`.
