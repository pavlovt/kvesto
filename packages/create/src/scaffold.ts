import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Options, PackageManager } from "./args.js";
import { render, type RenderContext } from "./render.js";

export interface ScaffoldResult {
  /** The folder the project was written to. */
  dir: string;
  name: string;
  /** The admin key put in the `.env`: shown once at the end, then only in that file. */
  /** The root admin key; undefined for the app template with accounts, where people sign in with accounts. */
  adminKey: string | undefined;
  /** Where the settings are (relative to the project). */
  envFile: string;
  /** Every file written, relative to the project, with `/` separators. */
  files: string[];
}

export class ScaffoldError extends Error {}

const RUN: Record<PackageManager, string> = { npm: "npm run", pnpm: "pnpm", yarn: "yarn", bun: "bun run" };
const INSTALL_PROD: Record<PackageManager, string> = {
  npm: "npm install --omit=dev",
  pnpm: "pnpm install --prod",
  yarn: "yarn install --production",
  // the base image is node, which has no bun: install it first
  bun: "npm install -g bun && bun install --production",
};
const FRAMEWORK_NAMES = { plain: "plain JavaScript", react: "React", vue: "Vue", svelte: "Svelte" } as const;
const VERSIONS = { vite: "^7.3.8", typescript: "^5.9.3", pg: "^8.23.1" };

/** A name npm accepts, made from the folder name. */
export function projectName(dir: string): string {
  const name = basename(resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");
  if (!name) throw new ScaffoldError(`"${dir}" cannot be made into a package name: use letters or digits in the folder name.`);
  return name;
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name), base) : [join(dir, e.name).slice(base.length + 1).replaceAll("\\", "/")],
  );
}

const RENAME: Record<string, string> = { _gitignore: ".gitignore", _dockerignore: ".dockerignore" };

/**
 * Write a project. Nothing is written when the folder already has files in it, and the survey and the settings
 * are checked before the first file is created, so a refusal leaves the disk as it was.
 */
export function scaffold(options: Options, templatesDir: string, version: string): ScaffoldResult {
  const dir = resolve(options.dir);
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) throw new ScaffoldError(`${options.dir} exists and is not a folder.`);
    if (readdirSync(dir).length) throw new ScaffoldError(`${options.dir} is not empty. Choose another folder, or empty this one first. Nothing was changed.`);
  }
  const name = projectName(options.dir);
  const has = (f: string) => (options.features as string[]).includes(f);
  const { template, server } = options;
  const accounts = options.auth === "accounts";
  const adminPage = template !== "app" && (has("editor") || has("dashboard"));
  const hasSurvey = template !== "app" || options.example;
  const surveyFile = options.example ? "customer-feedback.json" : "my-survey.json";
  const envFile = template === "embed" ? "server/.env" : ".env";
  const ctx: RenderContext = {
    values: {
      name,
      version,
      run: RUN[options.pm],
      installProd: INSTALL_PROD[options.pm],
      surveyFile,
      frameworkName: FRAMEWORK_NAMES[options.framework],
      adminWhat: [has("editor") && "survey editor", has("dashboard") && "results dashboard"].filter(Boolean).join(" and "),
      envFile,
    },
    flags: { server, accounts, example: hasSurvey, editor: has("editor"), dashboard: has("dashboard"), adminPage },
  };

  const out = new Map<string, string>();
  const put = (path: string, text: string) => out.set(path, text);
  const copyTree = (from: string, to = "", skip: (rel: string) => boolean = () => false) => {
    for (const rel of walk(from)) {
      if (skip(rel)) continue;
      const parts = rel.split("/");
      parts[parts.length - 1] = RENAME[parts.at(-1)!] ?? parts.at(-1)!;
      put(join(to, ...parts).replaceAll("\\", "/"), render(readFileSync(join(from, rel), "utf8"), ctx));
    }
  };

  const t = (...p: string[]) => join(templatesDir, ...p);
  if (template === "app") {
    copyTree(t("app"), "", (rel) => rel === ".env.example");
  } else if (template === "library") {
    copyTree(t("library"), "", (rel) => !adminPage && rel.startsWith("public/admin."));
  } else {
    copyTree(t("embed"), "", (rel) => ["plain", "react", "vue", "svelte"].includes(rel.split("/")[0]!) || (!adminPage && (rel === "admin.html" || rel === "src/admin.js")));
    copyTree(t("embed", options.framework));
  }
  if (hasSurvey) put(`surveys/${surveyFile}`, readFileSync(t("example", surveyFile), "utf8"));
  put("AGENTS.md", render(readFileSync(t("AGENTS.md"), "utf8"), ctx));

  // --- package.json: the template's, plus what the chosen features need ---------------------------------------------
  const pkg = JSON.parse(out.get("package.json")!) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const dep = (n: string, v = `^${version}`) => (pkg.dependencies[n] = v);
  const dev = (n: string, v: string) => ((pkg.devDependencies ??= {})[n] = v);
  if (template !== "app" && server) {
    dep("@kvesto/server");
    dep("@kvesto/editor");
    dep("@kvesto/dashboard");
    pkg.scripts.server = "node --env-file=server/.env node_modules/@kvesto/server/dist/serve.js";
  }
  if (has("editor")) dep("@kvesto/editor");
  if (has("dashboard")) dep("@kvesto/dashboard");
  if (has("postgres")) dep("pg", VERSIONS.pg);
  if (hasSurvey) {
    if (!pkg.scripts.validate) pkg.scripts.validate = `kvesto validate surveys/${surveyFile}`;
    pkg.scripts.lint = `kvesto lint surveys/${surveyFile}`;
    if (!pkg.dependencies.kvesto && !pkg.devDependencies?.kvesto) dev("kvesto", `^${version}`);
  }
  if (has("types")) {
    dev("typescript", VERSIONS.typescript);
    pkg.scripts.typecheck = "tsc --noEmit";
    put("tsconfig.json", `${JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", strict: true, noEmit: true, skipLibCheck: true, resolveJsonModule: true, lib: ["ES2022", "DOM"] }, include: ["src"] }, null, 2)}\n`);
    const survey = JSON.parse(out.get(`surveys/${surveyFile}`)!);
    put(
      "src/survey.ts",
      `// The survey as typed code: \`Answers\` is what a response to it contains, so a typo in a question id is a type error.\n` +
        `// It starts as a copy of surveys/${surveyFile}; edit the survey here and keep the JSON file in step (or drop the file).\n` +
        `import { defineSurvey, type InferAnswers } from "@kvesto/core";\n\n` +
        `export const survey = defineSurvey(${JSON.stringify(survey, null, 2)} as const);\n\n` +
        `export type Answers = InferAnswers<typeof survey>;\n`,
    );
    dep("@kvesto/core");
  }
  const sorted = (o: Record<string, string> | undefined) => (o ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))) : undefined);
  pkg.dependencies = sorted(pkg.dependencies)!;
  if (pkg.devDependencies) pkg.devDependencies = sorted(pkg.devDependencies)!;
  put("package.json", `${JSON.stringify(pkg, null, 2)}\n`);

  // --- docker and postgres ----------------------------------------------------------------------------------------
  const postgres = has("postgres");
  const dockerFeature = has("docker") ? (postgres ? "docker-postgres" : "docker") : postgres ? "postgres" : undefined;
  if (has("docker")) {
    put("Dockerfile", render(readFileSync(t("features/docker/Dockerfile"), "utf8"), ctx));
    put(".dockerignore", readFileSync(t("features/docker/_dockerignore"), "utf8"));
  }
  if (dockerFeature) put("docker-compose.yml", render(readFileSync(t("features", dockerFeature, "docker-compose.yml"), "utf8"), ctx));

  // --- the settings -----------------------------------------------------------------------------------------------------
  const adminKey = template === "app" && accounts ? undefined : `kv_${randomBytes(24).toString("base64url")}`;
  const pgPassword = randomBytes(18).toString("base64url");
  const dataDir = template === "embed" ? "./server/data" : "./data";
  const env = [
    "# Your settings and secrets. Keep this file out of git (the .gitignore already does) and back it up somewhere safe.",
    "# .env.example lists every setting.",
    "PORT=3000",
    ...(postgres ? [`KVESTO_DATABASE_URL=postgres://kvesto:${pgPassword}@localhost:5432/kvesto`, `POSTGRES_PASSWORD=${pgPassword}`] : [`KVESTO_DB=${dataDir}/kvesto.db`]),
    ...(hasSurvey ? ["KVESTO_SURVEYS_DIR=./surveys"] : []),
    `KVESTO_SECRET=${randomBytes(32).toString("hex")}`,
    ...(adminKey ? [`KVESTO_API_KEYS=${adminKey}`] : []),
    ...(accounts ? ["KVESTO_LOCAL_ACCOUNTS=on"] : []),
    "",
  ].join("\n") + (has("oidc") ? readFileSync(t("features/oidc/env.txt"), "utf8") : "");
  if (server) {
    put(envFile, env);
    const example = readFileSync(t("app/.env.example"), "utf8").replace("./data/kvesto.db", `${dataDir}/kvesto.db`);
    put(envFile.replace(/\.env$/, ".env.example"), example);
    // A Compose file reads ${POSTGRES_PASSWORD} from the .env next to it.
    if (postgres && template === "embed") put(".env", `POSTGRES_PASSWORD=${pgPassword}\n`);
  }

  if (!out.has(".gitignore")) throw new ScaffoldError("The template has no .gitignore.");

  // --- write it all ---------------------------------------------------------------------------------------------------
  mkdirSync(dir, { recursive: true });
  for (const [rel, text] of out) {
    const file = join(dir, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (/(^|\/)\.env$/.test(rel)) {
      try { chmodSync(file, 0o600); } catch { /* Windows keeps its own permissions */ }
    }
  }
  return { dir, name, adminKey, envFile, files: [...out.keys()].sort() };
}
