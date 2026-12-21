# @kvesto/integrations

Send [Kvesto](https://github.com/pavlovt/kvesto) responses to **Google Sheets**, **Slack** and automation tools
(**Zapier**, **Make**, **n8n**, Pipedream, …) from its signed [webhooks](../server/README.md#webhooks).

It is a small relay you host: a Kvesto webhook calls it, it checks the signature and sends the response on with plain
`fetch` calls (no SDKs). It runs wherever `Request`, `fetch` and WebCrypto do: Node 22, Deno, Bun, Cloudflare Workers.

```ts
import { automation, createRelay, googleSheets, slack } from "@kvesto/integrations";

const relay = createRelay({
  secret: process.env.KVESTO_WEBHOOK_SECRET!, // shown once when the webhook is made
  survey, // optional: the survey's JSON, for question titles and choice labels (or `(id) => survey`)
  targets: [
    slack({ webhookUrl: process.env.SLACK_WEBHOOK_URL! }),
    googleSheets({ spreadsheetId: "1AbC…", sheet: "Responses", accessToken: () => getGoogleToken() }),
    automation({ url: "https://hooks.zapier.com/hooks/catch/…" }),
  ],
});

// Any framework that speaks Request and Response, here Hono:
app.post("/kvesto", (c) => relay(c.req.raw));
```

Then add the webhook in Kvesto: `POST /surveys/{id}/webhooks` with `{ "url": "https://your-host/kvesto" }`.

The relay answers 401 to a request without a valid `Kvesto-Signature` (or one older than five minutes), and 502 when
a target fails. Kvesto then retries the delivery (after 10 s, 1 min, 5 min, 30 min and 2 h), and a retry goes to
every target again, unless you give the relay a `seen` store (`{ has(key), add(key) }`, a `Set` will do in one
process): it remembers which target got which delivery (by the SHA-256 of the signed body, not the unsigned `Kvesto-Delivery` header), so only the one that failed is tried again.

`maxBodyBytes` (default 1 MiB) caps the body the relay reads; a bigger one gets 413. Each target takes an optional `name` (default `google-sheets`, `slack`, `automation`); two targets of one relay may not share a name, so give the second Slack target its own. Outgoing requests never follow redirects.
`events: ["response.completed"]` passes on only those events.

## Personal data stays masked

Kvesto replaces answers to `pii` questions with `[redacted]` before it sends a webhook. Given the survey, the relay
masks them again, so a server that is set up wrong still never forwards them to Slack, a spreadsheet or a third-party
automation. To get personal data somewhere, read it from the API with a token that may (`response:read-pii`) instead.

## Targets

**`slack({ webhookUrl, answers? })`** posts a message through an
[incoming webhook](https://api.slack.com/messaging/webhooks): "New response: Feedback" with the answered questions
(`answers: false` leaves them out). `slackMessage(record)` builds it, if you send it another way.

**`googleSheets({ spreadsheetId, sheet?, accessToken })`** appends each response as a row through the Sheets API.
The first row holds the column titles: a question the sheet has no column for gets one at the end, and columns are
matched by title, so you can move columns or add your own. Values are written as text, never run as formulas.
`accessToken` is an OAuth token with the `spreadsheets` scope, or a function that returns a current one; for
example from a service account (share the spreadsheet with its email) through `google-auth-library` or your
platform's metadata server.

**`automation({ url, headers? })`** posts flat JSON to an automation tool's webhook, built by `automationPayload`:

```json
{
  "event": "response.completed", "surveyId": "feedback", "surveyTitle": "Feedback", "deliveryId": "…",
  "responseId": "…", "submitted": "2026-12-01T10:00:00.000Z", "status": "complete",
  "answers": { "name": "[redacted]", "score": "4", "likes": "Food, Music" },
  "titles": { "name": "Name", "score": "Score", "likes": "What did you like?" }
}
```

A target of your own is `{ name, send(record) }`. The record has the event, the survey's id and title, the
`deliveryId` (the same on every retry, to skip one you've seen), the masked response and its `fields`: one
`{ key, label, value }` per column, read as the CSV export reads them. `toRecord(payload, survey?)` and
`verifySignature(secret, header, body)` are exported too.

## License

MIT
