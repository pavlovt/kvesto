// Starts a test copy of the built kvesto for qa-gard: every start is a fresh in-memory database with the test account
// of test-account.env, a few surveys and their responses. KVESTO_SEEDED_BUG puts an old bug into it (bugs.mjs). Needs
// `pnpm build`. It listens on this computer only.
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { editsOf, withBug } from "./bugs.mjs";

const HOST = "127.0.0.1";
const PORT = Number(process.env.KVESTO_QA_PORT || 4620);
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const server = new URL("../packages/server/dist/index.js", import.meta.url);
if (!existsSync(server)) {
  console.error("The server is not built: run pnpm build first.");
  process.exit(1);
}

const edits = editsOf(process.env.KVESTO_SEEDED_BUG);
const seeded = new Set();
const patch = (path, source) => {
  const code = withBug(edits, path, source);
  if (code !== null) seeded.add(path);
  return code;
};
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    const code = url.startsWith("file:") && loaded.source ? patch(url, String(loaded.source)) : null;
    return code === null ? loaded : { ...loaded, source: code };
  },
});

const { createApp, createSqliteDb, drizzleRepository, userAuth } = await import(server);
if (edits.length && !seeded.size) throw new Error("The seeded bug is in no file that was loaded");
const { serve } = await import(createRequire(server).resolve("@hono/node-server").replace(/^(?=[A-Za-z]:)/, "file:///"));

/** The survey page's script, bundled as packages/kvesto/scripts/bundle.mjs does, with the bug in it. */
async function runnerWithBug() {
  const kvesto = here("../packages/kvesto/");
  const { build } = createRequire(`${kvesto}package.json`)("esbuild");
  const built = await build({
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: true,
    write: false,
    globalName: "Kvesto",
    absWorkingDir: kvesto,
    entryPoints: ["scripts/browser-runner-entry.ts"],
    plugins: [
      {
        name: "seeded-bug",
        setup(b) {
          b.onLoad({ filter: /[\\/]packages[\\/]core[\\/]dist[\\/].*\.js$/ }, ({ path }) => {
            const contents = withBug(edits, path, readFileSync(path, "utf8"));
            return contents === null ? undefined : { contents, loader: "js" };
          });
        },
      },
    ],
  });
  return built.outputFiles[0].text;
}
const runner = edits.length ? await runnerWithBug() : null;

const env = Object.fromEntries(
  readFileSync(here("./test-account.env"), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.includes("=") && !line.startsWith("#"))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);
const email = env.QA_GARD_ACCOUNT_OWNER_USERNAME;

const repository = drizzleRepository(createSqliteDb(":memory:"));
const sessionSecret = "only-for-the-throwaway-qa-gard-server";
const setupCode = "qa-gard-setup-code";
const app = createApp({
  repository,
  authorize: userAuth({ store: repository, sessionSecret }),
  app: true,
  localAccounts: { sessionSecret, setupCode },
});

const base = `http://${HOST}:${PORT}`;
let cookie = "";
async function api(method, path, body) {
  const res = await app.request(`${base}${path}`, {
    method,
    headers: { origin: base, ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  if (!cookie) cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return res.status === 204 ? null : res.json();
}

const page = (...elements) => [{ id: "p1", elements }];
const surveys = [
  {
    id: "workshop",
    title: "Workshop booking",
    pages: page(
      { id: "people", type: "text", inputType: "number", title: "How many people are coming?", required: true },
      { id: "second", type: "text", title: "Name of a second contact person", required: true, visibleIf: { question: "people", op: "gt", value: "9" } },
    ),
  },
  {
    id: "voucher",
    title: "Voucher",
    pages: page({ id: "code", type: "comment", title: "Your voucher code", required: true, validators: [{ type: "pattern", pattern: "[A-Z]{3}-[0-9]{4}", flags: "m" }] }),
  },
  {
    id: "visit",
    title: "Visit feedback",
    pages: page(
      { id: "rating", type: "rating", title: "How was your visit?", required: true },
      { id: "wrong", type: "text", title: "What went wrong?", visibleIf: { question: "rating", op: "lt", value: 3 } },
    ),
  },
  {
    id: "expense",
    title: "Expense claim",
    settings: {
      responseEdits: true,
      workflow: [
        { name: "Manager", approvers: [email] },
        { name: "Finance", approvers: [email], when: { question: "amount", op: "gt", value: 1000 } },
      ],
    },
    pages: page({ id: "what", type: "text", title: "What was it for?" }, { id: "amount", type: "text", inputType: "number", title: "Amount" }),
  },
  {
    id: "team",
    title: "Team survey",
    settings: { reportMinimum: 5 },
    pages: page({ id: "mood", type: "single-choice", title: "How is the mood?", choices: [{ value: "good", label: "Good" }, { value: "bad", label: "Bad" }] }),
  },
];

await api("POST", "/setup", { code: setupCode, email, password: env.QA_GARD_ACCOUNT_OWNER_PASSWORD, name: "Olga Owner" });
for (const survey of surveys) {
  await api("PUT", `/surveys/${survey.id}`, { schemaVersion: 1, ...survey });
  await api("POST", `/surveys/${survey.id}/publish`);
}
const answer = (survey, answers) => api("POST", `/surveys/${survey}/responses`, { answers });
for (const answers of [{ rating: 5 }, { rating: 4 }, { rating: 1, wrong: "A long queue" }]) await answer("visit", answers);
await api("POST", "/surveys/visit/responses", { answers: { rating: 5 }, status: "partial" });
for (const mood of ["good", "bad"]) await answer("team", { mood });
const claim = `/surveys/expense/responses/${(await answer("expense", { what: "Train tickets", amount: "50" })).id}`;
await api("PATCH", `${claim}/review`, { status: "in-review" });
await api("POST", `${claim}/decisions`, { decision: "approve" });
await api("PUT", `${claim}/answers`, { answers: { amount: "5000" }, reason: "A digit was missing" });
const { token } = await api("POST", "/surveys/team/reports", { name: "Mood", config: {} });

serve({
  hostname: HOST,
  port: PORT,
  fetch(request, ...rest) {
    const { pathname } = new URL(request.url);
    // The link of a shared report is new at each start: this address always leads to it.
    if (pathname === "/small-report") return new Response(null, { status: 302, headers: { location: `/app#report=${token}` } });
    if (runner && pathname === "/s/assets/kvesto.js") return new Response(runner, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
    return app.fetch(request, ...rest);
  },
});
console.log(`kvesto for qa-gard: ${base}/app${edits.length ? ` with the bug ${process.env.KVESTO_SEEDED_BUG}` : ""}`);
