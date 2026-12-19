import { describe, expect, it } from "vitest";
import { lintSurvey, SurveySchema } from "@kvesto/core";
import { run, type CliIo } from "../src/cli.js";

const survey = {
  schemaVersion: 1,
  id: "s",
  title: "S",
  pages: [
    {
      id: "p",
      elements: [
        { type: "image", id: "pic", src: "https://example.com/a.png", alt: "" },
        { type: "single-choice", id: "q", title: "Q", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
        { type: "text", id: "t", title: "T", visibleIf: { question: "q", op: "eq", value: "zzz" } },
      ],
    },
  ],
};

function setup(files: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const written: Record<string, string> = {};
  const io: CliIo = {
    readFile: (p) => {
      if (!(p in files)) throw new Error(`ENOENT: ${p}`);
      return files[p]!;
    },
    writeFile: (p, d) => void (written[p] = d),
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
    serve: async () => {
      throw new Error("`kvesto serve` needs the server: npm install @kvesto/server");
    },
  };
  return { io, out, err, written };
}

describe("kvesto CLI", () => {
  it("validate accepts a valid survey and reports schema issues", async () => {
    const ok = setup({ "s.json": JSON.stringify(survey), "bad.json": JSON.stringify({ id: "x" }), "junk.json": "{" });
    expect(await run(["validate", "s.json"], ok.io)).toBe(0);
    expect(ok.out).toEqual(["s.json: valid"]);
    expect(await run(["validate", "bad.json"], ok.io)).toBe(1);
    expect(ok.err.length).toBeGreaterThan(0);
    expect(await run(["validate", "junk.json"], ok.io)).toBe(1);
    expect(await run(["validate", "missing.json"], ok.io)).toBe(1);
  });

  it("validate says what is wrong with a question instead of 'Invalid input'", async () => {
    const bad = { ...survey, pages: [{ id: "p", elements: [{ id: "q", type: "radio", title: "Q" }] }] };
    const { io, err } = setup({ "bad.json": JSON.stringify(bad) });
    expect(await run(["validate", "bad.json"], io)).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain('unknown type "radio": did you mean "single-choice"?');
  });

  it("validate reports a bad field at its own path", async () => {
    const bad = { ...survey, pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q", visibleIf: { question: "a", op: "zz", value: 1 } }] }] };
    const { io, err } = setup({ "bad.json": JSON.stringify(bad) });
    expect(await run(["validate", "bad.json"], io)).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(/^bad\.json: pages\.0\.elements\.0\.visibleIf\.op: /);
  });

  it("validate warns about a property the format drops, and still passes", async () => {
    const odd = { ...survey, pages: [{ id: "p", elements: [{ type: "text", id: "t", title: "T", isRequired: true }] }] };
    const { io, out } = setup({ "s.json": JSON.stringify(odd) });
    expect(await run(["validate", "s.json"], io)).toBe(0);
    expect(out).toEqual([
      's.json: warning pages.0.elements.0.isRequired: unknown property "isRequired" (ignored): did you mean "required"?',
      "s.json: valid",
    ]);
  });

  it("validate warns about a dropped property in a survey that is not valid too", async () => {
    const odd = { ...survey, pages: [{ id: "p", elements: [{ type: "text", id: "t", isRequired: true }] }] };
    const { io, out, err } = setup({ "s.json": JSON.stringify(odd) });
    expect(await run(["validate", "s.json"], io)).toBe(1);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("warning pages.0.elements.0.isRequired");
    expect(err.length).toBeGreaterThan(0);
  });

  it("lint reports the same issues as lintSurvey and fails on warnings", async () => {
    const { io, out } = setup({ "s.json": JSON.stringify(survey) });
    expect(await run(["lint", "s.json", "--json"], io)).toBe(1);
    const expected = lintSurvey(SurveySchema.parse(survey));
    expect(expected.length).toBeGreaterThan(0);
    expect(JSON.parse(out[0]!)).toEqual(JSON.parse(JSON.stringify(expected)));
  });

  it("lint: hints fail only with --strict", async () => {
    const hintOnly = { ...survey, pages: [{ id: "p", elements: [{ type: "rating", id: "r", title: "R", min: 1, max: 4 }] }] };
    const { io, out } = setup({ "h.json": JSON.stringify(hintOnly) });
    expect(await run(["lint", "h.json"], io)).toBe(0);
    expect(out[0]).toContain("unbalanced-rating");
    expect(await run(["lint", "h.json", "--strict"], io)).toBe(1);
  });

  it("lint --actions checks the host functions that triggers call", async () => {
    const calling = {
      schemaVersion: 1,
      id: "c",
      title: "C",
      pages: [{ id: "p", elements: [{ type: "text", id: "t", title: "T" }] }],
      triggers: [{ when: { question: "t", op: "notEmpty" }, action: { type: "call", name: "notify" } }],
    };
    const { io, out } = setup({ "c.json": JSON.stringify(calling) });
    // Without a list nothing is known, so nothing is flagged.
    expect(await run(["lint", "c.json"], io)).toBe(0);
    expect(await run(["lint", "c.json", "--actions", "track, ping"], io)).toBe(1);
    expect(out.at(-1)).toContain("unknown-action");
    expect(out.at(-1)).toContain('"notify"');
    expect(await run(["lint", "c.json", "--actions", "track,notify"], io)).toBe(0);
    // The flag needs its list.
    expect(await run(["lint", "c.json", "--actions"], io)).toBe(2);
  });

  it("export writes CSV to a file or stdout", async () => {
    const responses = [{ id: "r1", surveyId: "s", createdAt: "2026-01-01T00:00:00.000Z", answers: { q: "a" } }];
    const { io, out, written } = setup({ "s.json": JSON.stringify(survey), "r.json": JSON.stringify({ items: responses }) });
    expect(await run(["export", "s.json", "r.json", "--out", "o.csv"], io)).toBe(0);
    expect(written["o.csv"]).toContain("r1,2026-01-01T00:00:00.000Z,complete,A");
    expect(await run(["export", "s.json", "r.json"], io)).toBe(0);
    expect(out[0]).toContain("A");
  });

  it("serve explains when the server isn't installed; unknown commands print usage", async () => {
    const { io, err } = setup({});
    expect(await run(["serve"], io)).toBe(1);
    expect(err[0]).toContain("@kvesto/server");
    expect(await run([], io)).toBe(2);
    expect(await run(["lint"], io)).toBe(2);
  });
});
