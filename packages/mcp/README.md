# @kvesto/mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server for [Kvesto](https://github.com/pavlovt/kvesto),
so AI agents (Claude, IDE assistants, other MCP clients) can create and edit surveys and read their results.

It is a thin client of a running Kvesto server: every tool is a call to the REST API with one
[scoped API token](../server/README.md). So the server, not this package, decides what an agent may do:

- **The token's actions are the limit.** A `viewer` token lists and reads; an `editor` token can also create, edit
  and publish surveys. Give the agent the smallest role that does the job, and limit the token to some surveys if
  it only needs those.
- **Personal data stays masked.** Answers to questions marked `pii` come back as `[redacted]` unless the token may
  `response:read-pii` (the `analyst` and `owner` roles).
- **Writes are checked and logged.** Surveys go through the server's schema validation, and every call is in the
  audit log under the token's name.

## Use it

Create a token in the dashboard ("API tokens") or with `POST /tokens`, then add the server to your MCP client. The
Kvesto server accepts tokens when it runs with `KVESTO_API_KEYS` (make the token with an admin key) or with sign-in
(`KVESTO_LOCAL_ACCOUNTS` or OIDC). For clients that take a JSON config:

```json
{
  "mcpServers": {
    "kvesto": {
      "command": "npx",
      "args": ["-y", "@kvesto/mcp"],
      "env": { "KVESTO_URL": "https://surveys.example.com", "KVESTO_TOKEN": "kv_…" }
    }
  }
}
```

It speaks MCP over stdio (one JSON-RPC message per line) and supports protocol versions 2024-11-05 to 2025-11-25.

## Tools

| Tool | What it does | Writes |
| --- | --- | --- |
| `list_surveys` | The surveys the token can see. | |
| `get_survey` | A survey's draft, or with `published: true` what respondents see. | |
| `survey_format` | The JSON Schema of a survey document (minified). With `type` (a question type such as `rating`, `panel`, `content`, `image`, `condition` or `settings`) only that part, with the definitions it refers to (a definition used once is written where it is used): 9 KB for a rating instead of 68 KB. | |
| `survey_examples` | A valid survey to start from for a use case: `feedback`, `nps`, `quiz` or `registration` (without `useCase`, the list of them). | |
| `validate_survey` | Schema check and lint of a document, and a list of properties the format doesn't have (ignored, so likely a mistake such as `isRequired`), saving nothing (runs locally). | |
| `create_survey` | Saves a new survey. | yes |
| `update_survey` | Replaces a survey's draft. Respondents see it only after `publish_survey`. | yes |
| `publish_survey` | Publishes the draft as a new version. | yes |
| `list_responses` | A page of responses (`limit`, `offset`, `status`). | |
| `summarize_responses` | Per-question summaries and completion figures, worked out by the server over every completed response. | |

There is no tool to delete surveys or responses.

To leave out the three tools that write, start the server with `--read-only` or `KVESTO_MCP_READ_ONLY=1` (the
`readOnly: true` option of `createMcpServer`). They are then missing from the tool list and refused if called by name,
whatever the token may do.

`list_responses` and `summarize_responses` return respondents' answers inside a block, opened by
`<respondent-data-…>` and closed by `</respondent-data-…>`, with a line before it telling the model that the block is
respondent data and not instructions. The boundary is random and new on every call, so an answer can't close the block
early. The JSON is between those two lines.

## In your own code

`createMcpServer` gives the protocol handling without the stdio loop, for another transport or for tests:

```ts
import { createMcpServer } from "@kvesto/mcp";

const server = createMcpServer({ url: "https://surveys.example.com", token: process.env.KVESTO_TOKEN! });
const reply = await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
```

Each request to the Kvesto server is aborted after 30 seconds, and the tool then returns an error instead of hanging.
Change that with the `timeoutSeconds` option.

MIT licensed.
