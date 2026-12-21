// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { SurveySchema, createSurvey, mountSurvey, redirectUrl, type Survey } from "../src/index.js";

const survey = (extra: Record<string, unknown> = {}, settings: Record<string, unknown> = {}): Survey =>
  SurveySchema.parse({
    schemaVersion: 1, id: "s", title: "Feedback", settings: { redirectHosts: ["example.com", "*.partner.org"], ...settings },
    hiddenFields: ["ref"],
    pages: [{ id: "p", elements: [
      { id: "name", type: "text", title: "Name" },
      { id: "score", type: "rating", title: "Score", min: 1, max: 5 },
      { id: "why", type: "comment", title: "Why?", visibleIf: { question: "score", op: "lte", value: 3 } },
    ] }],
    ...extra,
  });
const parses = (extra: Record<string, unknown>, settings: Record<string, unknown> = {}) =>
  SurveySchema.safeParse({ ...survey(), settings: { redirectHosts: ["example.com"], ...settings }, ...extra });

describe("redirect addresses", () => {
  const hosts = ["example.com", "*.partner.org"];
  it("fills in placeholders, URL-encoded, and keeps to the allowed host", () => {
    expect(redirectUrl("https://example.com/thanks?name={name}&tags={tags}", { name: "A&B C", tags: ["x", "y"] }, hosts)).toBe("https://example.com/thanks?name=A%26B%20C&tags=x%2Cy");
    expect(redirectUrl("https://shop.partner.org/x", {}, hosts)).toBe("https://shop.partner.org/x");
    // A field named like something on Object.prototype is empty, not that function.
    expect(redirectUrl("https://example.com/t?a={constructor}&b={toString}", {}, hosts)).toBe("https://example.com/t?a=&b=");
    expect(redirectUrl("https://example.com/p?q={missing}", {}, hosts)).toBe("https://example.com/p?q=");
  });
  it("refuses other hosts, other schemes and tricks", () => {
    for (const bad of ["https://evil.com/", "javascript:alert(1)", "//example.com/x", "https://example.com.evil.com/", "https://example.com@evil.com/", "https://partner.org/", "https://{name}.example.com/", "/relative"]) {
      expect(redirectUrl(bad, { name: "x" }, hosts), bad).toBeNull();
    }
    expect(redirectUrl("https://example.com/", {}, undefined)).toBeNull();
    // A value cannot change the host.
    expect(redirectUrl("https://example.com/{name}", { name: "../@evil.com" }, hosts)).toBe("https://example.com/..%2F%40evil.com");
  });
});

describe("start and end screens in the schema", () => {
  it("checks references, ids and the redirect host", () => {
    expect(parses({ endScreens: [{ id: "a", redirect: { url: "https://example.com/?n={name}&r={ref}" } }] }).success).toBe(true);
    expect(parses({ endScreens: [{ id: "a", redirect: { url: "https://evil.com/" } }] }).error?.issues[0]?.message).toMatch(/not in settings.redirectHosts/);
    expect(parses({ endScreens: [{ id: "a", redirect: { url: "/local" } }] }).error?.issues[0]?.message).toMatch(/https:\/\/host/);
    expect(parses({ endScreens: [{ id: "a", redirect: { url: "https://example.com/{nope}" } }] }).success).toBe(true);
    expect(parses({ endScreens: [{ id: "a" }, { id: "a" }] }).error?.issues[0]?.message).toMatch(/Duplicate/);
    expect(parses({ endScreens: [{ id: "a", when: { question: "ghost", op: "empty" } }] }).success).toBe(false);
    expect(parses({ settings: { redirectHosts: ["Bad Host"] } }).success).toBe(false);
  });
});

describe("the start screen", () => {
  const withStart = survey({ startScreen: { title: "Welcome", description: "Hi {ref}", buttonLabel: "Begin" } });
  it("shows before the first page, with an estimate, and starts on the button", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: withStart, hidden: { ref: "Ana" } });
    expect(target.querySelector(".kv-start-title")?.textContent).toBe("Welcome");
    expect(target.querySelector(".kv-start-description")?.textContent).toBe("Hi Ana");
    expect(target.querySelector(".kv-start-estimate")?.textContent).toBe("About 1 minute");
    expect(target.querySelector(".kv-start-button")?.textContent).toBe("Begin");
    expect(target.querySelector("[data-question=name]")).toBeNull();
    target.querySelector<HTMLButtonElement>(".kv-start-button")!.click();
    expect(target.querySelector("[data-question=name]")).not.toBeNull();
    expect(target.querySelector(".kv-start")).toBeNull();
  });
  it("uses the survey title when it has none, and can leave the estimate out", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: survey({ startScreen: { showEstimate: false } }) });
    expect(target.querySelector(".kv-start-title")?.textContent).toBe("Feedback");
    expect(target.querySelector(".kv-start-estimate")).toBeNull();
    expect(target.querySelector(".kv-start-button")?.textContent).toBe("Start");
  });
  it("is skipped when there is none, and when resuming further on", () => {
    const a = document.createElement("div");
    mountSurvey(a, { survey: survey() });
    expect(a.querySelector(".kv-start")).toBeNull();
    const two = survey({ startScreen: {}, pages: [{ id: "p", elements: [{ id: "a", type: "text", title: "A" }] }, { id: "q", elements: [{ id: "b", type: "text", title: "B" }] }] });
    const b = document.createElement("div");
    mountSurvey(b, { survey: two, resume: { answers: {}, pageIndex: 1 } });
    expect(b.querySelector(".kv-start")).toBeNull();
  });
  it("estimates from the questions that are visible", () => {
    const model = createSurvey({ survey: withStart });
    expect(model.estimateMinutes()).toBe(1);
    const long = survey({ pages: [{ id: "p", elements: Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, type: "comment", title: "C" })) }] });
    expect(createSurvey({ survey: long }).estimateMinutes()).toBe(8);
  });
});

describe("end screens", () => {
  const screens = {
    endScreens: [
      { id: "low", when: { question: "score", op: "lte", value: 3 }, title: "Sorry", text: "We will do better, {name}." },
      { id: "high", when: { question: "score", op: "gte", value: 4 }, title: "Great", text: "Thanks {name}!", redirect: { url: "https://example.com/done?n={name}&r={ref}", delay: 0 } },
    ],
    completedText: "Fallback",
  };
  const run = async (answers: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const target = document.createElement("div");
    const onRedirect = vi.fn();
    mountSurvey(target, { survey: survey(screens), hidden: { ref: "r 1" }, onRedirect, initialAnswers: answers as never, storage: { loadSurvey: async () => null, saveResponse: async (_i, r) => ({ id: "1", surveyId: "s", createdAt: "x", answers: r.answers }) }, ...extra } as never);
    target.querySelector("form")!.requestSubmit();
    await new Promise((r) => setTimeout(r, 20));
    return { target, onRedirect };
  };

  it("picks the screen the answers choose and pipes answers into it", async () => {
    const { target, onRedirect } = await run({ name: "Ana", score: 2, why: "slow" });
    expect(target.querySelector("[data-end-screen]")?.getAttribute("data-end-screen")).toBe("low");
    expect(target.querySelector(".kv-end-title")?.textContent).toBe("Sorry");
    expect(target.querySelector(".kv-end-text")?.textContent).toBe("We will do better, Ana.");
    expect(target.querySelector(".kv-end-redirect")).toBeNull();
    expect(onRedirect).not.toHaveBeenCalled();
  });

  it("redirects, with the values URL-encoded, and offers a link meanwhile", async () => {
    const { target, onRedirect } = await run({ name: "Ana B", score: 5 });
    expect(target.querySelector("[data-end-screen]")?.getAttribute("data-end-screen")).toBe("high");
    expect(target.querySelector<HTMLAnchorElement>(".kv-end-redirect")?.href).toBe("https://example.com/done?n=Ana%20B&r=r%201");
    await new Promise((r) => setTimeout(r, 10));
    expect(onRedirect).toHaveBeenCalledWith("https://example.com/done?n=Ana%20B&r=r%201");
  });

  it("falls back to the completion text when no screen holds", () => {
    const model = createSurvey({ survey: survey({ ...screens, endScreens: [screens.endScreens[0]!] }), initialAnswers: { score: 5 } as never });
    expect(model.endScreen()).toEqual({ screen: null, redirect: null, delay: 0 });
  });
});
