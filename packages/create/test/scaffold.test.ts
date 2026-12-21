import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { SurveySchema } from "@kvesto/core";
import { parseGiven, resolveOptions, UsageError, type Options } from "../src/args.js";
import { render } from "../src/render.js";
import { scaffold, ScaffoldError } from "../src/scaffold.js";

const templates = fileURLToPath(new URL("../templates", import.meta.url));
const own = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { version: string };
const core = JSON.parse(readFileSync(fileURLToPath(new URL("../../core/package.json", import.meta.url)), "utf8")) as { version: string };
const root = mkdtempSync(join(tmpdir(), "create-kvesto-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
function make(flags: string[]) {
  const dir = join(root, `p${n++}`);
  const options = resolveOptions(parseGiven([dir, ...flags]), {}, "npm");
  const result = scaffold(options, templates, own.version);
  const read = (f: string) => readFileSync(join(dir, f), "utf8");
  return { dir, options, result, read, has: (f: string) => existsSync(join(dir, f)) };
}
const opts = (flags: string[]): Options => resolveOptions(parseGiven(flags), {}, "npm");

describe("render", () => {
  const ctx = { values: { a: "1" }, flags: { on: true, off: false } };
  it("substitutes known keys and leaves other braces alone", () => {
    expect(render("{{a}} {{ b }} {{c}}", ctx)).toBe("1 {{ b }} {{c}}");
  });
  it("handles whole-line and inline blocks, nested", () => {
    expect(render("x\n{{#if on}}\ny\n{{#unless on}}\nz\n{{/unless}}\n{{/if}}\n{{#if off}}\nq\n{{/if}}\nend\n", ctx)).toBe("x\ny\nend\n");
    expect(render("a{{#if on}}b{{/if}}{{#unless on}}c{{/unless}}", ctx)).toBe("ab");
  });
  it("rejects unknown flags and unbalanced blocks", () => {
    expect(() => render("{{#if nope}}\n{{/if}}\n", ctx)).toThrow(/nope/);
    expect(() => render("{{#if on}}\n", ctx)).toThrow(/never closed/);
  });
});

describe("arguments", () => {
  it("lists the valid values for a bad one", () => {
    expect(() => parseGiven(["--template", "nope"])).toThrow(/app, embed, library/);
    expect(() => parseGiven(["--features", "docker,wat"])).toThrow(/docker, postgres, oidc, editor, dashboard, types/);
    expect(() => parseGiven(["--auth", "x"])).toThrow(/key, accounts/);
    expect(() => parseGiven(["--bogus"])).toThrow(UsageError);
    expect(() => parseGiven(["a", "b"])).toThrow(/one folder/);
  });
  it("rejects combinations that make no sense", () => {
    expect(() => opts(["x", "--template", "library", "--features", "docker"])).toThrow(/needs a Kvesto server/);
    expect(() => opts(["x", "--template", "embed", "--server", "none", "--features", "postgres"])).toThrow(/needs a Kvesto server/);
    expect(() => opts(["x", "--template", "app", "--features", "types"])).toThrow(/embed/);
    expect(() => opts(["x", "--framework", "react"])).toThrow(/embed/);
    expect(() => opts(["x", "--template", "library", "--auth", "accounts"])).toThrow(/server/);
  });
  it("takes the defaults", () => {
    expect(opts(["x"])).toMatchObject({ template: "app", server: true, example: true, auth: "key", features: [], pm: "npm" });
    expect(opts(["x", "--no-example", "--no-git", "--no-install"])).toMatchObject({ example: false, git: false, install: false });
  });
});

describe("scaffold", () => {
  it("app: server settings with generated secrets, kept out of git", () => {
    const p = make(["--auth", "accounts"]);
    expect(p.result.files).toEqual(expect.arrayContaining([".env", ".env.example", ".gitignore", "README.md", "package.json", "surveys/customer-feedback.json"]));
    const env = p.read(".env");
    expect(env).toMatch(/^KVESTO_SECRET=[0-9a-f]{64}$/m);
    expect(p.result.adminKey).toBeUndefined();
    expect(env).not.toContain("KVESTO_API_KEYS");
    expect(p.read(".env.example")).not.toMatch(/^KVESTO_API_KEYS=.+/m);
    expect(env).toContain("KVESTO_LOCAL_ACCOUNTS=on");
    expect(env).toContain("KVESTO_SURVEYS_DIR=./surveys");
    expect(p.read(".gitignore")).toMatch(/^\.env$/m);
    expect(p.read(".gitignore")).toMatch(/^data\/$/m);
    expect(p.read("README.md")).toContain("Open it before anyone else can");
    expect(JSON.parse(p.read("package.json")).scripts).toMatchObject({ start: expect.any(String), validate: expect.any(String), lint: expect.any(String) });
  });
  it("app with the key auth keeps the root admin key; embed with accounts too", () => {
    const k = make([]);
    expect(k.read(".env")).toContain(`KVESTO_API_KEYS=${k.result.adminKey}`);
    const e = make(["--template", "embed", "--auth", "accounts"]);
    expect(e.read("server/.env")).toContain(`KVESTO_API_KEYS=${e.result.adminKey}`);
  });
  it("two projects get different secrets", () => {
    expect(make([]).result.adminKey).not.toBe(make([]).result.adminKey);
  });
  it("app without the example has no survey and no seed folder", () => {
    const p = make(["--no-example"]);
    expect(p.has("surveys")).toBe(false);
    expect(p.read(".env")).not.toContain("KVESTO_SURVEYS_DIR");
    expect(JSON.parse(p.read("package.json")).scripts.validate).toBeUndefined();
  });
  it("app with docker and postgres: one compose with both, a password shared by .env", () => {
    const p = make(["--features", "docker,postgres,oidc"]);
    const env = p.read(".env");
    const pw = /^POSTGRES_PASSWORD=(.+)$/m.exec(env)![1];
    expect(env).toContain(`KVESTO_DATABASE_URL=postgres://kvesto:${pw}@localhost:5432/kvesto`);
    expect(env).toContain("# KVESTO_OIDC_ISSUER");
    expect(p.read("docker-compose.yml")).toContain("image: postgres:17");
    expect(p.read("docker-compose.yml")).toContain("env_file: .env");
    expect(p.read("Dockerfile")).toContain("npm install --omit=dev");
    expect(p.read("Dockerfile")).toContain("KVESTO_SURVEYS_DIR");
    expect(p.read(".dockerignore")).toContain(".env");
    expect(JSON.parse(p.read("package.json")).dependencies.pg).toBeDefined();
  });
  it("docker only: SQLite on a volume", () => {
    const c = make(["--features", "docker"]).read("docker-compose.yml");
    expect(c).toContain("/data");
    expect(c).not.toContain("postgres");
  });
  it("embed: the framework's files, a server folder and an admin page", () => {
    for (const fw of ["plain", "react", "vue", "svelte"]) {
      const p = make(["--template", "embed", "--framework", fw, "--features", "editor,dashboard,types"]);
      expect(p.has("index.html")).toBe(true);
      expect(p.has("admin.html") && p.has("src/admin.js") && p.has("src/survey.ts") && p.has("tsconfig.json")).toBe(true);
      expect(p.has("server/.env") && p.has("server/.env.example")).toBe(true);
      const pkg = JSON.parse(p.read("package.json"));
      expect(pkg.scripts.server).toContain("server/.env");
      expect(pkg.dependencies["@kvesto/server"]).toBeDefined();
      expect(pkg.devDependencies.typescript).toBeDefined();
      expect(p.read("server/.env")).toContain("KVESTO_DB=./server/data/kvesto.db");
      expect(p.read(".gitignore")).toMatch(/^\*\*\/\.env$/m);
      expect(p.read("README.md")).toContain("survey editor and results dashboard");
    }
  });
  it("embed without a server or admin page", () => {
    const p = make(["--template", "embed", "--server", "none"]);
    expect(p.has("server")).toBe(false);
    expect(p.has("admin.html")).toBe(false);
    expect(JSON.parse(p.read("package.json")).scripts.server).toBeUndefined();
    expect(p.read("src/main.js")).not.toContain("httpStorage");
  });
  it("embed with postgres writes the Compose password next to the compose file", () => {
    const p = make(["--template", "embed", "--features", "postgres,docker"]);
    expect(p.read(".env")).toMatch(/^POSTGRES_PASSWORD=.+$/m);
    expect(p.read("docker-compose.yml")).toContain("env_file: server/.env");
  });
  it("library: no server, optional admin page", () => {
    const plain = make(["--template", "library"]);
    expect(plain.has(".env")).toBe(false);
    expect(plain.has("public/admin.html")).toBe(false);
    expect(plain.read("scripts/build.mjs")).not.toContain("kvesto-editor");
    const admin = make(["--template", "library", "--features", "editor,dashboard"]);
    expect(admin.has("public/admin.html") && admin.has("public/admin.js")).toBe(true);
    expect(admin.read("scripts/build.mjs")).toContain("kvesto-editor");
    expect(JSON.parse(admin.read("package.json")).dependencies["@kvesto/editor"]).toBeDefined();
  });
  it("uses the package manager's own commands", () => {
    const dir = join(root, "pnpm-one");
    const o = resolveOptions(parseGiven([dir, "--pm", "pnpm", "--features", "docker"]), {}, "npm");
    scaffold(o, templates, own.version);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain("pnpm dev");
    expect(readFileSync(join(dir, "Dockerfile"), "utf8")).toContain("pnpm install --prod");
  });

  it("installs bun in the node image of the bun Dockerfile", () => {
    const dir = join(root, "bun-one");
    scaffold(resolveOptions(parseGiven([dir, "--pm", "bun", "--features", "docker"]), {}, "npm"), templates, own.version);
    expect(readFileSync(join(dir, "Dockerfile"), "utf8")).toContain("npm install -g bun && bun install --production");
  });

  it("leaves no template placeholder behind, and every file is valid", () => {
    const combos = [
      ["--template", "app", "--features", "docker,postgres,oidc", "--auth", "accounts"],
      ["--template", "app", "--no-example"],
      ["--template", "embed", "--framework", "react", "--features", "editor,dashboard,types,docker"],
      ["--template", "embed", "--framework", "vue", "--server", "none"],
      ["--template", "embed", "--framework", "svelte", "--features", "dashboard"],
      ["--template", "library", "--features", "editor,dashboard", "--no-example"],
    ];
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    for (const flags of combos) {
      const p = make(flags);
      for (const f of walk(p.dir)) {
        const text = readFileSync(f, "utf8");
        expect(text, f).not.toMatch(/\{\{[#/]?\w+( \w+)?\}\}/);
        if (f.endsWith(".json") && !f.includes("surveys")) JSON.parse(text);
      }
      for (const f of p.result.files.filter((f) => f.startsWith("surveys/"))) {
        expect(SurveySchema.safeParse(JSON.parse(p.read(f))).success, `${flags.join(" ")} ${f}`).toBe(true);
      }
      const pkg = JSON.parse(p.read("package.json"));
      for (const deps of [pkg.dependencies, pkg.devDependencies ?? {}] as Record<string, string>[]) {
        for (const [name, range] of Object.entries(deps)) {
          if (name === "kvesto" || name.startsWith("@kvesto/")) expect(range, name).toBe(`^${own.version}`);
        }
      }
      expect(pkg.name).toMatch(/^p\d+$/);
    }
  });
  it("writes an AGENTS.md that says how to check a survey, links the format page and lists the usual mistakes", () => {
    const format = readFileSync(fileURLToPath(new URL("../../../docs/guide/format.md", import.meta.url)), "utf8");
    const titles = [...format.matchAll(/^### \d\. (.+)$/gm)].map((m) => m[1]!);
    expect(titles).toHaveLength(5);
    for (const flags of [[], ["--no-example"], ["--template", "embed", "--framework", "react"], ["--template", "library"]]) {
      const text = make(flags).read("AGENTS.md");
      expect(text, flags.join(" ")).toContain("npx kvesto validate");
      expect(text).toContain("https://pavlovt.github.io/kvesto/format.md");
      for (const title of titles) expect(text, title).toContain(title);
      expect(text.split("\n").length).toBeLessThan(60);
    }
    expect(make([]).read("AGENTS.md")).toContain("npx kvesto validate surveys/customer-feedback.json");
    expect(make(["--no-example"]).read("AGENTS.md")).not.toContain("surveys/");
  });
  it("every Kvesto package version used is the one this repo has", () => {
    expect(own.version).toBe(core.version);
  });

  it("refuses a folder that has files, and leaves it as it was", () => {
    const dir = join(root, "busy");
    mkdirSync(dir);
    writeFileSync(join(dir, "mine.txt"), "keep");
    expect(() => scaffold(opts([dir]), templates, own.version)).toThrow(ScaffoldError);
    expect(readdirSync(dir)).toEqual(["mine.txt"]);
  });
  it("writes into an existing empty folder", () => {
    const dir = join(root, "empty");
    mkdirSync(dir);
    expect(scaffold(opts([dir]), templates, own.version).files.length).toBeGreaterThan(3);
  });
});
