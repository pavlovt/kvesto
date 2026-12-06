// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { SurveySchema, createSurvey, mountSurvey, validateAnswers, type ChoiceSource, type Survey } from "../src/index.js";

const survey = (): Survey =>
  SurveySchema.parse({
    schemaVersion: 1,
    id: "s",
    title: "Where",
    pages: [
      {
        id: "p",
        elements: [
          { id: "country", type: "dropdown", title: "Country", choicesFrom: { source: "countries" } },
          { id: "city", type: "dropdown", title: "City", choicesFrom: { source: "cities", dependsOn: ["country"] } },
        ],
      },
    ],
  });

const cities: Record<string, string[]> = { bg: ["Sofia", "Varna"], de: ["Berlin"] };
const sources = (calls: string[] = []): Record<string, ChoiceSource> => ({
  countries: async () => [{ value: "bg", label: "Bulgaria" }, { value: "de", label: "Germany" }],
  cities: async (p) => {
    calls.push(String(p.country));
    return (cities[String(p.country)] ?? []).map((c) => ({ value: c, label: c }));
  },
});
const settle = () => new Promise((r) => setTimeout(r, 5));
const values = (m: ReturnType<typeof createSurvey>, id: string) =>
  m.snapshot.survey.pages[0]!.elements.flatMap((e) => (e.id === id && "choices" in e ? (e.choices as { value: string }[]).map((c) => c.value) : []));

describe("remote choices", () => {
  it("fetches the choices and asks the dependent question only once its parent is answered", async () => {
    const calls: string[] = [];
    const m = createSurvey({ survey: survey(), choiceSources: sources(calls) });
    expect(m.snapshot.loadingChoices).toEqual(["country"]);
    await settle();
    expect(values(m, "country")).toEqual(["bg", "de"]);
    expect(values(m, "city")).toEqual([]);
    expect(calls).toEqual([]);
    m.setValue("country", "bg");
    await settle();
    expect(calls).toEqual(["bg"]);
    expect(values(m, "city")).toEqual(["Sofia", "Varna"]);
    expect(m.snapshot.loadingChoices).toEqual([]);
  });

  it("clears the picks below a parent when it changes, and keeps what the new list still has", async () => {
    const m = createSurvey({ survey: survey(), choiceSources: sources() });
    await settle();
    m.setValue("country", "bg");
    await settle();
    m.setValue("city", "Varna");
    m.setValue("country", "de");
    expect(m.snapshot.answers.city).toBeUndefined();
    await settle();
    expect(values(m, "city")).toEqual(["Berlin"]);
    // Going back clears the city again; no stale pick survives a change of parent.
    m.setValue("city", "Berlin");
    m.setValue("country", "bg");
    expect(m.snapshot.answers.city).toBeUndefined();
    // An unrelated answer does not ask again.
    const calls: string[] = [];
    const n = createSurvey({ survey: survey(), choiceSources: sources(calls), initialAnswers: { country: "bg", city: "Varna" } });
    await settle();
    expect(calls).toEqual(["bg"]);
    expect(n.snapshot.answers.city).toBe("Varna");
  });

  it("ignores an answer that arrives for parameters that are out of date", async () => {
    const slow = new Map<string, () => void>();
    const choiceSources: Record<string, ChoiceSource> = {
      countries: () => [{ value: "bg", label: "BG" }, { value: "de", label: "DE" }],
      cities: (p) => new Promise((resolve) => slow.set(String(p.country), () => resolve([{ value: `of-${String(p.country)}`, label: "x" }]))),
    };
    const m = createSurvey({ survey: survey(), choiceSources });
    m.setValue("country", "bg");
    await settle();
    m.setValue("country", "de");
    await settle();
    slow.get("de")!();
    await settle();
    slow.get("bg")!();
    await settle();
    expect(values(m, "city")).toEqual(["of-de"]);
  });

  it("shows a failing source as no choices and says so, and a missing one too", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const m = createSurvey({ survey: survey(), choiceSources: { countries: () => Promise.reject(new Error("down")), cities: () => [] } });
    await settle();
    expect(m.snapshot.failedChoices).toEqual(["country"]);
    expect(values(m, "country")).toEqual([]);
    const none = createSurvey({ survey: survey() });
    expect(none.snapshot.failedChoices).toEqual(["country"]);
    const bad = createSurvey({ survey: survey(), choiceSources: { countries: (() => [{ nope: 1 }]) as never, cities: () => [] } });
    await settle();
    expect(bad.snapshot.failedChoices).toEqual(["country"]);
    error.mockRestore();
  });

  it("accepts any value for a remote question when checking answers, the way the server does", () => {
    const s = survey();
    expect(validateAnswers(s, { country: "xx", city: "Anywhere" }).issues).toEqual([]);
  });

  it("builds the options again when the choices arrive, keeping the focus", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const view = mountSurvey(target, { survey: survey(), choiceSources: sources() });
    await settle();
    const country = target.querySelector<HTMLSelectElement>("[data-question=country] select")!;
    expect([...country.options].map((o) => o.value)).toContain("bg");
    country.focus();
    country.value = "bg";
    country.dispatchEvent(new Event("change"));
    await settle();
    const city = target.querySelector<HTMLSelectElement>("[data-question=city] select")!;
    expect([...city.options].map((o) => o.value)).toContain("Sofia");
    expect(view.model.snapshot.answers.country).toBe("bg");
    expect(document.activeElement?.closest("[data-question]")?.getAttribute("data-question")).toBe("country");
    target.remove();
  });
});
