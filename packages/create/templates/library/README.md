# {{name}}

A [Kvesto](https://pavlovt.github.io/kvesto/) survey as a JSON file, and a page that shows it. Nothing runs on a server.

```sh
{{run}} dev        # builds, then serves http://localhost:8080
{{run}} validate   # checks surveys/{{surveyFile}} against the format
```

- `surveys/{{surveyFile}}` is the survey. Edit it, or build it visually in the editor (see the docs).
- `public/index.html` shows it with Kvesto's browser bundle; answers are logged to the console. Replace `onComplete`
  with a call to your own backend, or add `@kvesto/server`.
- `{{run}} build` validates the survey and copies it and the browser bundle into `public/`.
