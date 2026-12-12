import { createInterface } from "node:readline/promises";
import { AUTHS, FEATURES, FRAMEWORKS, TEMPLATES, UsageError, type Feature, type Given } from "./args.js";

const TEMPLATE_HELP: Record<string, string> = {
  app: "a self-hosted survey app: build surveys, share them, read the results",
  embed: "a survey inside a site (Vite), with a server that stores the answers",
  library: "a survey as a JSON file, with a plain page that shows it",
};

/**
 * Ask for what the command line did not give. With `--yes`, or without a terminal, nothing is asked and the
 * defaults apply (so scripts and CI never hang).
 */
export async function ask(given: Given, interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY)): Promise<Partial<Given>> {
  if (given.yes || !interactive) return {};
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const out: Partial<Given> = {};
  try {
    const choose = async <T extends string>(question: string, valid: readonly T[], def: T, help?: Record<string, string>): Promise<T> => {
      for (;;) {
        const list = valid.map((v) => (help?.[v] ? `${v} (${help[v]})` : v)).join("\n    ");
        const a = (await rl.question(`${question}\n    ${list}\n  [${def}] `)).trim().toLowerCase();
        if (!a) return def;
        if ((valid as readonly string[]).includes(a)) return a as T;
        console.log(`  Please type one of: ${valid.join(", ")}\n`);
      }
    };
    const yesNo = async (question: string, def: boolean): Promise<boolean> => {
      const a = (await rl.question(`${question} [${def ? "Y/n" : "y/N"}] `)).trim().toLowerCase();
      return a ? a.startsWith("y") : def;
    };

    if (given.dir === undefined) out.dir = (await rl.question("Project folder? [my-survey] ")).trim() || "my-survey";
    const template = given.template ?? (out.template = await choose("What are you making?", TEMPLATES, "app", TEMPLATE_HELP));
    if (template === "embed" && given.framework === undefined) out.framework = await choose("Which framework?", FRAMEWORKS, "plain");
    const server = template === "app" ? true : template === "library" ? false : given.server ?? (out.server = await yesNo("Set up a Kvesto server to store the answers?", true));
    if (given.features === undefined) {
      const offered = FEATURES.filter((f) =>
        template === "app" ? ["docker", "postgres", "oidc"].includes(f)
        : template === "library" ? ["editor", "dashboard"].includes(f)
        : server || !["docker", "postgres", "oidc"].includes(f),
      );
      if (offered.length) {
        const a = (await rl.question(`Extras? Comma separated, or empty for none.\n    ${offered.join(", ")}\n  [none] `)).trim();
        const picked = a.split(",").map((f) => f.trim()).filter(Boolean);
        const bad = picked.find((f) => !(offered as readonly string[]).includes(f));
        if (bad) throw new UsageError(`"${bad}" is not one of: ${offered.join(", ")}.`);
        out.features = picked as Feature[];
      }
    }
    if (given.example === undefined) out.example = await yesNo("Start with the example survey (otherwise a blank one)?", true);
    if (server && given.auth === undefined) {
      out.auth = await choose("How do people sign in to the admin app?", AUTHS, "key", {
        key: "one admin key, kept in .env",
        accounts: "accounts kept by the server: email and password",
      });
    }
  } finally {
    rl.close();
  }
  return out;
}
