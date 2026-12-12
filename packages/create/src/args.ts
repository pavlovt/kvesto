import { parseArgs } from "node:util";

export const TEMPLATES = ["app", "embed", "library"] as const;
export const FRAMEWORKS = ["plain", "react", "vue", "svelte"] as const;
export const SERVERS = ["local", "none"] as const;
export const FEATURES = ["docker", "postgres", "oidc", "editor", "dashboard", "types"] as const;
export const AUTHS = ["key", "accounts"] as const;
export const MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;

export type Template = (typeof TEMPLATES)[number];
export type Framework = (typeof FRAMEWORKS)[number];
export type Feature = (typeof FEATURES)[number];
export type Auth = (typeof AUTHS)[number];
export type PackageManager = (typeof MANAGERS)[number];

/** What a project is made of, once every question has an answer. */
export interface Options {
  dir: string;
  template: Template;
  framework: Framework;
  /** Whether a Kvesto server is set up (always for `app`, never for `library`). */
  server: boolean;
  features: Feature[];
  /** The customer-feedback example survey instead of a blank one. */
  example: boolean;
  auth: Auth;
  pm: PackageManager;
  install: boolean;
  git: boolean;
}

/** What was given on the command line: everything that was not given is left out. */
export interface Given {
  dir?: string;
  template?: Template;
  framework?: Framework;
  server?: boolean;
  features?: Feature[];
  example?: boolean;
  auth?: Auth;
  pm?: PackageManager;
  install: boolean;
  git: boolean;
  yes: boolean;
  help: boolean;
}

export class UsageError extends Error {}

export const HELP = `create-kvesto: start a Kvesto project

Usage: npm create kvesto@latest [folder] [options]

  --template <app|embed|library>   app: a self-hosted survey app (default)
                                   embed: a survey inside a site (Vite)
                                   library: a survey as a JSON file with a plain page
  --framework <plain|react|vue|svelte>   for embed (default plain)
  --server <local|none>            for embed: set up a Kvesto server to store answers (default local)
  --features <list>                comma separated: docker, postgres, oidc (need a server),
                                   editor, dashboard (embed and library: an admin page), types (embed)
  --example / --no-example         the customer-feedback example survey, or a blank one (default: example)
  --auth <key|accounts>            admin key (default), or accounts kept by the server (email and password)
  --pm <npm|pnpm|yarn|bun>         the package manager (default: the one that ran this)
  --no-install                     do not install the dependencies
  --no-git                         do not run git init
  -y, --yes                        take the defaults for everything not given, and ask nothing
  -h, --help                       this text
`;

function oneOf<T extends string>(flag: string, value: string | undefined, valid: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if ((valid as readonly string[]).includes(value)) return value as T;
  throw new UsageError(`${flag}: "${value}" is not valid. Use one of: ${valid.join(", ")}.`);
}

export function parseGiven(argv: string[]): Given {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        template: { type: "string", short: "t" },
        framework: { type: "string", short: "f" },
        server: { type: "string" },
        features: { type: "string" },
        example: { type: "boolean" },
        "no-example": { type: "boolean" },
        auth: { type: "string" },
        pm: { type: "string" },
        "no-install": { type: "boolean" },
        "no-git": { type: "boolean" },
        yes: { type: "boolean", short: "y" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message.replace(/ to specify a positional.*$/, "") : String(e));
  }
  const { values, positionals } = parsed;
  if (positionals.length > 1) throw new UsageError(`Give one folder name, not ${positionals.length}: ${positionals.join(" ")}`);
  if (values.example && values["no-example"]) throw new UsageError("--example and --no-example cannot be used together.");
  const features = values.features === undefined
    ? undefined
    : [...new Set(values.features.split(",").map((f) => f.trim()).filter(Boolean))].map((f) => oneOf("--features", f, FEATURES)!);
  return {
    dir: positionals[0],
    template: oneOf("--template", values.template, TEMPLATES),
    framework: oneOf("--framework", values.framework, FRAMEWORKS),
    server: values.server === undefined ? undefined : oneOf("--server", values.server, SERVERS) === "local",
    features,
    example: values.example ? true : values["no-example"] ? false : undefined,
    auth: oneOf("--auth", values.auth, AUTHS),
    pm: oneOf("--pm", values.pm, MANAGERS),
    install: !values["no-install"],
    git: !values["no-git"],
    yes: Boolean(values.yes),
    help: Boolean(values.help),
  };
}

/** Fill the gaps with the defaults and reject combinations that make no sense. */
export function resolveOptions(given: Given, answers: Partial<Given>, detected: PackageManager): Options {
  const g = { ...given, ...Object.fromEntries(Object.entries(answers).filter(([, v]) => v !== undefined)) } as Given;
  const template = g.template ?? "app";
  const framework = g.framework ?? "plain";
  const features = g.features ?? [];
  if (g.framework && template !== "embed") throw new UsageError(`--framework only applies to --template embed, not ${template}.`);
  if (g.server === false && template === "app") throw new UsageError("--server none makes no sense for --template app: the app is the server.");
  if (g.server === true && template === "library") throw new UsageError("--template library has no server. Use --template embed to store answers.");
  const server = template === "app" ? true : template === "library" ? false : g.server ?? true;
  for (const f of features) {
    if (["docker", "postgres", "oidc"].includes(f) && !server) {
      throw new UsageError(`--features ${f} needs a Kvesto server, and ${template === "library" ? "--template library has none" : "--server none was given"}.`);
    }
    if (template === "app" && ["editor", "dashboard", "types"].includes(f)) {
      throw new UsageError(
        f === "types"
          ? "--features types is for --template embed."
          : `--features ${f}: the app already has the ${f} (open /app). It is for embed and library projects.`,
      );
    }
    if (template === "library" && f === "types") throw new UsageError("--features types is for --template embed.");
  }
  if (g.auth === "accounts" && !server) throw new UsageError("--auth accounts needs a Kvesto server.");
  return {
    dir: g.dir ?? "my-survey",
    template,
    framework,
    server,
    features,
    example: g.example ?? true,
    auth: g.auth ?? "key",
    pm: g.pm ?? detected,
    install: g.install,
    git: g.git,
  };
}

export function detectPackageManager(userAgent = process.env.npm_config_user_agent ?? ""): PackageManager {
  const name = userAgent.split("/")[0];
  return (MANAGERS as readonly string[]).includes(name!) ? (name as PackageManager) : "npm";
}
