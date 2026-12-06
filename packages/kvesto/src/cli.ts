/**
 * The `kvesto` command line: check, lint and export surveys, and start the server. `run` takes its inputs and outputs
 * as arguments so it can be tested; `bin.ts` connects it to the process.
 */
import { SurveySchema, lintSurvey, responsesToCsv, type Survey, type SurveyResponse } from "@kvesto/core";

export interface CliIo {
  readFile(path: string): string;
  writeFile(path: string, data: string): void;
  out(line: string): void;
  err(line: string): void;
  /** Start the server (`kvesto serve`). Throws when `@kvesto/server` isn't installed. */
  serve(): Promise<void>;
}

const USAGE = `Usage: kvesto <command>

  validate <survey.json>                 check the survey against the schema
  lint <survey.json> [--json] [--strict] find mistakes the schema allows (warnings fail; --strict fails on hints too)
  export <survey.json> <responses.json> [--out file.csv]
                                         write the responses as CSV (to stdout without --out)
  serve                                  start the server (needs @kvesto/server; see its README for the settings)
`;

function loadSurvey(path: string, io: CliIo): Survey | null {
  let json: unknown;
  try {
    json = JSON.parse(io.readFile(path));
  } catch (e) {
    io.err(`${path}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  const result = SurveySchema.safeParse(json);
  if (result.success) return result.data;
  for (const issue of result.error.issues) io.err(`${path}: ${issue.path.join(".") || "(survey)"}: ${issue.message}`);
  return null;
}

/** Runs a command and returns the exit code: 0 for success, 1 for problems found, 2 for wrong usage. */
export async function run(argv: string[], io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--") && a !== "--out"));
  const outAt = rest.indexOf("--out");
  const out = outAt >= 0 ? rest[outAt + 1] : undefined;
  const files = rest.filter((a, i) => !a.startsWith("--") && !(outAt >= 0 && i === outAt + 1));

  switch (command) {
    case "validate": {
      if (files.length !== 1) return usage(io);
      const survey = loadSurvey(files[0]!, io);
      if (!survey) return 1;
      io.out(`${files[0]}: valid`);
      return 0;
    }
    case "lint": {
      if (files.length !== 1) return usage(io);
      const survey = loadSurvey(files[0]!, io);
      if (!survey) return 1;
      const issues = lintSurvey(survey);
      if (flags.has("--json")) io.out(JSON.stringify(issues, null, 2));
      else {
        for (const i of issues) io.out(`${files[0]}: ${i.severity} ${i.rule}: ${i.message}`);
        if (!issues.length) io.out(`${files[0]}: no issues`);
      }
      return issues.some((i) => i.severity === "warning" || flags.has("--strict")) ? 1 : 0;
    }
    case "export": {
      if (files.length !== 2 || (outAt >= 0 && !out)) return usage(io);
      const survey = loadSurvey(files[0]!, io);
      if (!survey) return 1;
      let responses: SurveyResponse[];
      try {
        const data = JSON.parse(io.readFile(files[1]!)) as unknown;
        responses = Array.isArray(data) ? (data as SurveyResponse[]) : ((data as { items?: SurveyResponse[] }).items ?? []);
      } catch (e) {
        io.err(`${files[1]}: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
      const csv = responsesToCsv(survey, responses);
      if (out) io.writeFile(out, csv);
      else io.out(csv);
      return 0;
    }
    case "serve":
      try {
        await io.serve();
        return 0;
      } catch (e) {
        io.err(e instanceof Error ? e.message : String(e));
        return 1;
      }
    default:
      return usage(io);
  }
}

function usage(io: CliIo): number {
  io.err(USAGE);
  return 2;
}
