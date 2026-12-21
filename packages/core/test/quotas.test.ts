import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, fullQuotas, matchingQuotas, memoryStorage, type SurveyInput } from "../src/index.js";

const input = (quotas: unknown[] = []): SurveyInput =>
  ({
    schemaVersion: 1,
    id: "q",
    title: "Q",
    pages: [
      { id: "p1", elements: [{ id: "sex", type: "single-choice", title: "Sex", choices: [{ value: "f", label: "F" }, { value: "m", label: "M" }] }] },
      { id: "p2", elements: [{ id: "extra", type: "text", title: "Extra" }] },
      { id: "p3", elements: [{ id: "end", type: "text", title: "End" }] },
    ],
    quotas,
  }) as SurveyInput;

const quotas = [
  { id: "women", name: "Women", when: { question: "sex", op: "eq", value: "f" }, limit: 2, action: "end", message: "We have enough women." },
  { id: "men", name: "Men", when: { question: "sex", op: "eq", value: "m" }, limit: 1, action: "skipToPage", page: "p3" },
];
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("quotas (M46)", () => {
  it("are checked by the schema", () => {
    const issues = (q: unknown[]) => {
      const r = SurveySchema.safeParse(input(q));
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(issues(quotas)).toEqual([]);
    expect(issues([quotas[0], quotas[0]])[0]).toMatch(/Duplicate quota/);
    expect(issues([{ ...quotas[1], page: "nope" }])[0]).toMatch(/is not a page/);
    expect(issues([{ ...quotas[1], page: undefined }])[0]).toMatch(/needs the id of a page/);
    expect(issues([{ ...quotas[0], page: "p2" }])[0]).toMatch(/only for skipToPage/);
    expect(issues([{ ...quotas[0], when: { question: "nope", op: "eq", value: 1 } }])[0]).toMatch(/not an earlier question|nope/);
  });

  it("match answers and count completed responses", () => {
    const survey = SurveySchema.parse(input(quotas));
    expect(matchingQuotas(survey, { sex: "f" }).map((q) => q.id)).toEqual(["women"]);
    expect(matchingQuotas(survey, {}).length).toBe(0);
    const done = (sex: string, status: "complete" | "partial" = "complete") => ({ id: sex + status, surveyId: "q", createdAt: "", answers: { sex }, status });
    expect(fullQuotas(survey, { sex: "m" }, [done("m", "partial")])).toEqual([]);
    expect(fullQuotas(survey, { sex: "m" }, [done("m")])).toEqual([{ id: "men", name: "Men", action: "skipToPage", page: "p3" }]);
    expect(fullQuotas(survey, { sex: "f" }, [done("f"), { ...done("f"), id: "x" }])).toEqual([{ id: "women", name: "Women", action: "end" }]);
  });

  it("end a respondent whose quota is full when they leave the page, and skip another ahead", async () => {
    const survey = SurveySchema.parse(input(quotas));
    const storage = memoryStorage([survey]);
    await storage.saveResponse("q", { answers: { sex: "m" } });
    await storage.saveResponse("q", { answers: { sex: "f" } });
    await storage.saveResponse("q", { answers: { sex: "f" } });

    const skipped = createSurvey({ survey, storage });
    skipped.setValue("sex", "m");
    expect(skipped.next()).toBe(true);
    expect(skipped.snapshot.waiting).toBe(true);
    await settle();
    expect(skipped.snapshot.waiting).toBe(false);
    expect(skipped.snapshot.page.id).toBe("p3");
    expect(skipped.snapshot.status).toBe("running");

    const ended = createSurvey({ survey, storage });
    ended.setValue("sex", "f");
    ended.next();
    await settle();
    expect(ended.snapshot.status).toBe("closed");
    expect(ended.snapshot.closedReason).toBe("full");
    expect(ended.snapshot.closedQuota).toBe("women");
  });

  it("leave a respondent alone while their quota has room", async () => {
    const survey = SurveySchema.parse(input(quotas));
    const storage = memoryStorage([survey]);
    await storage.saveResponse("q", { answers: { sex: "f" } });
    const m = createSurvey({ survey, storage });
    m.setValue("sex", "f");
    m.next();
    await settle();
    expect(m.snapshot.status).toBe("running");
    expect(m.snapshot.page.id).toBe("p2");
  });
});

describe("quotas on hidden fields, variables and custom functions (B12, M93)", () => {
  const survey = () =>
    SurveySchema.parse({
      ...input([
        { id: "news", name: "Newsletter", when: { question: "source", op: "eq", value: "newsletter" }, limit: 1, action: "end" },
        { id: "big", name: "Big", when: { expr: "{double} > 5" }, limit: 1, action: "end" },
        { id: "vip", name: "Vip", when: { expr: "isVip({source})" }, limit: 1, action: "end" },
      ]),
      hiddenFields: ["source"],
      variables: [{ name: "double", expr: "{n} * 2" }],
      pages: [{ id: "p1", elements: [{ id: "n", type: "text", inputType: "number", title: "N" }] }],
    });
  const ids = (list: { id: string }[]) => list.map((q) => q.id);

  it("match when given the hidden values, the variables and the functions", () => {
    const s = survey();
    const functions = { isVip: (v: unknown) => v === "newsletter" };
    expect(ids(matchingQuotas(s, { n: 3 }, { hidden: { source: "newsletter" }, functions }))).toEqual(["news", "big", "vip"]);
    expect(ids(matchingQuotas(s, { n: 1 }, { hidden: { source: "ads" }, functions }))).toEqual([]);
  });

  it("count completed responses by the same options", () => {
    const s = survey();
    const functions = { isVip: () => false };
    const done = [{ id: "a", surveyId: "q", createdAt: "", answers: { n: 3 }, status: "complete" as const, meta: { hidden: { source: "newsletter" } } }];
    const full = fullQuotas(s, { n: 1 }, done, { hidden: { source: "newsletter" }, functions });
    expect(ids(full)).toEqual(["news"]);
  });
});
