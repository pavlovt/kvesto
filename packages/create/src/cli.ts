import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { detectPackageManager, HELP, parseGiven, resolveOptions, UsageError, type Options } from "./args.js";
import { ask } from "./prompts.js";
import { scaffold, ScaffoldError } from "./scaffold.js";

const templatesDir = fileURLToPath(new URL("../templates", import.meta.url));
const version = (JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { version: string }).version;

function sh(cmd: string, args: string[], cwd: string, quiet = false): boolean {
  const r = spawnSync(cmd, args, { cwd, stdio: quiet ? "ignore" : "inherit", // Package managers are `.cmd` files on Windows and need a shell; git is an .exe, and a shell would drop the quotes of its arguments.
    shell: process.platform === "win32" && cmd !== "git",
  });
  return r.status === 0;
}

/** The command line. Returns the exit code. */
export async function main(argv: string[]): Promise<number> {
  try {
    const given = parseGiven(argv);
    if (given.help) {
      console.log(HELP);
      return 0;
    }
    const options = resolveOptions(given, await ask(given), detectPackageManager());
    return finish(options);
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`${e.message}\n\nRun create-kvesto --help for the options.`);
      return 2;
    }
    if (e instanceof ScaffoldError) {
      console.error(e.message);
      return 1;
    }
    throw e;
  }
}

function finish(options: Options): number {
  const result = scaffold(options, templatesDir, version);
  console.log(`\nCreated ${result.name} in ${relative(process.cwd(), result.dir) || "."} (${result.files.length} files).`);
  const notes: string[] = [];
  const { pm } = options;
  if (options.install) {
    console.log(`\nInstalling with ${pm}…\n`);
    if (!sh(pm, ["install"], result.dir)) notes.push(`The install failed. Run "${pm} install" in the folder to try again.`);
    else if (!sh(pm, ["run", "validate"], result.dir, true) && result.files.includes("surveys/customer-feedback.json")) {
      notes.push(`"${pm} run validate" reported a problem with the survey.`);
    }
  }
  if (options.git) {
    const ok =
      sh("git", ["init", "-q"], result.dir, true) &&
      sh("git", ["add", "-A"], result.dir, true) &&
      sh("git", ["commit", "-q", "-m", "Start from create-kvesto"], result.dir, true);
    if (!ok) notes.push("git could not make the first commit (is git installed, and your name and email set?). The project is fine without it.");
  }

  const run = pm === "npm" ? "npm run" : pm === "bun" ? "bun run" : pm;
  const cd = relative(process.cwd(), result.dir);
  const steps = [cd ? `cd ${cd.includes(" ") ? `"${cd}"` : cd}` : "", options.install ? "" : `${pm} install`];
  if (options.template === "app") steps.push(`${run} dev`);
  else if (options.template === "library") steps.push(`${run} dev`);
  else {
    if (options.server) steps.push(`${run} server   # in a second terminal`);
    steps.push(`${run} dev`);
  }
  console.log("\nNext:\n" + steps.filter(Boolean).map((s) => `  ${s}`).join("\n"));
  if (options.server) {
    if (result.adminKey) {
      console.log(`\nYour admin key (also in ${result.envFile}, which git ignores):\n  ${result.adminKey}`);
      console.log("It signs you in to the app at http://localhost:3000/app. Store it somewhere safe: it is not shown again.");
    }
    if (options.auth === "accounts") console.log("Accounts are on: open the app before anyone else can, to create the first owner (the setup code is printed when the server starts).");
  }
  if (options.features.includes("postgres")) console.log("\nPostgres: start one with `docker compose up -d postgres` (the address and password are in the settings).");
  for (const n of notes) console.log(`\nNote: ${n}`);
  return 0;
}
