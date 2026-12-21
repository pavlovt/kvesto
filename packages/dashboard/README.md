# @kvesto/dashboard

The results dashboard of [Kvesto](https://github.com/pavlovt/kvesto), packaged for embedding in your own app:
a survey list and per-question summaries (choice counts, averages, matrix heatmaps, rankings, files, text samples).

```sh
npm install @kvesto/dashboard
```

## In a Svelte 5 app

```svelte
<script>
  import { Dashboard } from "@kvesto/dashboard";
  import { httpStorage } from "@kvesto/core";

  const storage = httpStorage({ baseUrl: "/api/kvesto" });
</script>

<Dashboard {storage} />
```

Or use the parts with your own routing:

```svelte
<SurveyList {storage} href={(id) => `/results/${id}`} />
<SurveyResults {storage} surveyId={id} />
<SurveyResults survey={mySurvey} responses={myResponses} />  <!-- data you already have -->
```

## In any other app (React, Vue, plain JS)

The `standalone` build has Svelte bundled in, so you don't need a Svelte compiler:

```ts
import { mountDashboard } from "@kvesto/dashboard/standalone";
import { httpStorage } from "@kvesto/core";

const dashboard = mountDashboard(document.getElementById("results")!, {
  storage: httpStorage({ baseUrl: "/api/kvesto" }),
  surveyId: "customer-feedback", // optional: open this survey first
});
// later: dashboard.destroy();
```

| Component | Props |
| --- | --- |
| `Dashboard` | `storage` (needs `listSurveys`, `loadSurvey`, `listResponses`), optional `surveyId`, `locale`, `theme` (`"light"`, `"dark"` or `"auto"`), `api`, `analyzeText`, `mapAdapter`, `section`, `workspaceId`, `onworkspace`, `labels` |
| `SurveyList` | `storage` (needs `listSurveys`), `href(id)` or `onselect(id)`, optional `emptyText`, `labels` |
| `SurveyResults` | `storage` + `surveyId`, or `survey` + `responses`; optional `locale`, `api`, `analyzeText`, `mapAdapter`, `allowedFileOrigins`, `labels` |
| `ResponseTable` | `survey`, `responses`, optional `pageSize`, `ondelete(id)`, `api` (adds a Review panel), `server` (a server that pages), `labels`: the sortable table of responses |
| `ReviewPanel` | `api`, `survey`, `responseId`, optional `labels`: status, assignee, tags, notes and approvals of one response |
| `SharedReports` | `api`, `surveyId`, `config`, optional `labels`: create, list and revoke the survey's shared report links |
| `SharedReport` | `baseUrl`, `token`, optional `fetch`, `labels`: a shared report, read with the token from the link's `#token=` |
| `ApiTokens` | `api`, optional `labels`: create, list and revoke API tokens (needs `token:manage`) |
| `AuditLog` | `api`, optional `pageSize`, `labels`: the audit log with filters and a CSV download (needs `audit:read`) |
| `Workspaces` | `api`, optional `current`, `onopen(id)`, `oncreate(id)`, `labels`: your workspaces, and creating one |
| `Members` | `api`, `workspaceId`, optional `labels`: roles, removing members, invitations (needs `workspace:manage`, so an owner) |

`allowedFileOrigins` (M93) lists origins besides the page's own and `api`'s whose files a respondent's answer may show,
as exact origins such as `"https://files.example.com"`; a file anywhere else is listed by name only. It is new, and its
name and shape may still change.

`mountSharedReport(target, props)` mounts `SharedReport` the way `mountDashboard` mounts `Dashboard` (both return an
object with `destroy()`). The package also exports the `dashboardLabels` and `DashboardLabels` names and the `Translate` type.

`api` takes the same options as `httpStorage` (`baseUrl`, `headers`, `fetch`). With it, `Dashboard` adds "API tokens"
and "Audit log" sections and a Delete button on each response. A dashboard on another origin needs the server's
`adminCors` (or `KVESTO_ADMIN_ORIGINS`) and a token in `headers`: the server's sign-in cookie works only on its own
origin. Answers masked for the viewer's role (`pii` questions) show as "redacted".

With `api`, a survey's results also have controls for **test responses**: "Fill with test data" asks the server for
that many random, valid responses (marked as tests, and left out of every list, export and limit), "Show test
responses" includes them in the results, and "Delete test responses" removes them and leaves the real ones alone. A
**review filter** (status, assigned to, tag) narrows the results to the responses whose review matches; the server
looks them up, since reviews are not part of a response.

When `api` calls the server as a signed-in user ([users and workspaces](../server/README.md#users-and-workspaces)),
`Dashboard` also has a workspace switcher and "Workspaces" and "Members" sections. In a chosen workspace it reads
surveys and results through `api` (naming the workspace in `X-Kvesto-Workspace`) instead of `storage`. With an API
key or a token that has no user, none of this appears.

```ts
const options = { baseUrl: "/api/kvesto", headers: { authorization: `Bearer ${key}` } };
mountDashboard(el, { storage: httpStorage(options), api: options });
```

## Interface language

The dashboard's texts come from a typed object of flat keys (`"results.leaveOut_one"`, `"tokens.createToken"`, ...).
English is the default (`dashboardLabels`, also exported as a type, `DashboardLabels`), and a complete German object
ships as a proof and a starting point. Pass it, or your own, as `labels` of `Dashboard`, `SurveyList`,
`SurveyResults`, `ResponseTable`, `ReviewPanel`, `ApiTokens`, `AuditLog`, `Workspaces`, `Members`, `SharedReports`
or `SharedReport` (a component inside one takes its parent's labels):

```ts
import { mountDashboard } from "@kvesto/dashboard/standalone";
import { de } from "@kvesto/dashboard/locales/de";

mountDashboard(el, { storage, labels: de });
```

A partial object is fine: a missing key falls back to English. A text with a count has two keys, `<key>_one` and
`<key>_other` (the plural form of `lang`, the object's own language tag, picks one), and `{name}` in a text is filled
in from the call's values. To translate, copy `locales/de` and change the texts; the type checker lists the keys you
missed.

What stays English: the messages from `@kvesto/core` and the server (errors from a storage or the API, the names of
the server's actions in the API tokens table), the survey's own content (titles, choices, answers), dates, the names
of file formats (CSV, Excel, SPSS, Stata, GeoJSON), and a review's status names and the role names in the
workspace and invitation lists (they are identifiers).

The dashboard's styles are Tailwind CSS, compiled into the package: you don't need Tailwind yourself. The Svelte
components import `@kvesto/dashboard`'s own CSS file, and the `standalone` build adds it to the page when it loads.
Every class it defines has the `kv:` prefix and it has no reset (Preflight), so it doesn't restyle anything outside
the dashboard, and it works on pages that use Tailwind themselves. The dashboard's colours can be set from outside
with the `--kv-ui-*` custom properties on `.kv-dashboard` (for example `--kv-ui-accent`).

## License

MIT
