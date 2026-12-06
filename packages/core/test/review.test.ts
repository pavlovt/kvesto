// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { SurveySchema, createSurvey, mountSurvey, type Survey } from "../src/index.js";

const survey = (elements: unknown[], settings: Record<string, unknown> = {}, pages?: unknown[]): Survey =>
  SurveySchema.parse({ schemaVersion: 1, id: "s", title: "Poll", settings, pages: pages ?? [{ id: "p", elements }] });

/** One question of every type, with an answer for each. */
const everything = () => {
  const choices = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }];
  const elements = [
    { id: "text", type: "text", title: "Name" },
    { id: "comment", type: "comment", title: "Story" },
    { id: "single", type: "single-choice", title: "One", choices, other: {} },
    { id: "multi", type: "multiple-choice", title: "Many", choices },
    { id: "drop", type: "dropdown", title: "Drop", choices },
    { id: "rating", type: "rating", title: "Stars", min: 1, max: 5 },
    { id: "bool", type: "boolean", title: "Sure?" },
    { id: "matrix", type: "matrix", title: "Matrix", rows: [{ value: "r1", label: "Row one" }], columns: [{ value: "good", label: "Good" }] },
    { id: "grid", type: "grid", title: "Grid", addRows: true, columns: [{ value: "n", label: "N", cellType: "text" }, { value: "q", label: "Q", cellType: "number" }] },
    { id: "rank", type: "ranking", title: "Rank", choices },
    { id: "file", type: "file", title: "File" },
    { id: "calc", type: "computed", title: "Calc", expr: "1 + 1" },
    { id: "mt", type: "multi-text", title: "Parts", items: [{ value: "first", label: "First" }, { value: "last", label: "Last" }] },
    { id: "slider", type: "slider", title: "Slide", min: 0, max: 10 },
    { id: "tags", type: "tags", title: "Tags", choices },
    { id: "img", type: "image-choice", title: "Pic", choices: [{ value: "a", label: "A", imageUrl: "https://example.com/a.png" }] },
    { id: "sig", type: "signature", title: "Sign" },
    { id: "kids", type: "panel", title: "Kids", repeat: { min: 1 }, elements: [{ id: "kname", type: "text", title: "Kid" }] },
    { id: "hidden", type: "text", title: "Hidden", visibleIf: { question: "bool", op: "eq", value: false } },
  ];
  const answers = {
    text: "Ana", comment: "Long story", single: "_other", "single.other": "Gamma", multi: ["a", "b"], drop: "b", rating: 4, bool: true,
    matrix: { r1: "good" }, grid: { r1: { n: "Rex", q: "3" }, r2: { n: "Tom" } }, rank: ["b", "a"],
    file: [{ name: "a.pdf", type: "application/pdf", size: 1, url: "data:application/pdf;base64,AA==" }],
    mt: { first: "A", last: "B" }, slider: 7, tags: ["a"], img: "a",
    sig: [{ name: "signature.png", type: "image/png", size: 1, url: "data:image/png;base64,AA==" }],
    kids: [{ kname: "Ivo" }, { kname: "Eva" }], hidden: "should not show",
  };
  return { s: survey(elements), answers };
};

const text = (el: Element) =>
  [...el.childNodes].map((n) => (n.nodeName === "BR" ? " " : n.textContent)).join("").replace(/\s+/g, " ").trim();

describe("display mode", () => {
  it("shows a stored response as read-only text, for every question type", () => {
    const { s, answers } = everything();
    const target = document.createElement("div");
    mountSurvey(target, { survey: s, initialAnswers: answers as never, mode: "display" });
    expect(target.querySelector("form")?.querySelector("input, button, textarea, select")).toBeNull();
    const shown = Object.fromEntries([...target.querySelectorAll(".kv-review-question")].map((dt) => [dt.textContent, text(dt.nextElementSibling!)]));
    expect(shown).toMatchObject({
      Name: "Ana",
      Story: "Long story",
      One: "Other (Gamma)",
      Many: "Alpha, Beta",
      Drop: "Beta",
      Stars: "4",
      "Sure?": "Yes",
      Matrix: "Row one: Good",
      Grid: "Row 1: N: Rex, Q: 3 Row 2: N: Tom",
      Rank: "1. Beta 2. Alpha",
      File: "a.pdf",
      Calc: "2",
      Parts: "First: A Last: B",
      Slide: "7",
      Tags: "Alpha",
      Pic: "A",
      Sign: "signature.png",
    });
    expect(Object.keys(shown)).not.toContain("Hidden");
    // The items of a repeating panel come with their own questions.
    const items = [...target.querySelectorAll(".kv-review-item")].map((i) => text(i));
    expect(items).toEqual(["Item 1KidIvo", "Item 2KidEva"]);
  });

  it("shows unanswered questions as such, and the survey title", () => {
    const s = survey([{ id: "a", type: "text", title: "A" }]);
    const target = document.createElement("div");
    mountSurvey(target, { survey: s, mode: "display" });
    expect(target.querySelector(".kv-review-title")?.textContent).toBe("Poll");
    expect(target.querySelector(".kv-review-empty")?.textContent).toBe("No answer");
  });

  it("shows even when the survey is closed", () => {
    const s = survey([{ id: "a", type: "text", title: "A" }], { closesAt: "2020-01-01T00:00:00Z" });
    const target = document.createElement("div");
    mountSurvey(target, { survey: s, mode: "display", initialAnswers: { a: "x" } });
    expect(target.querySelector(".kv-review-answer")?.textContent).toBe("x");
    expect(target.querySelector(".kv-closed")).toBeNull();
  });
});

describe("the review page", () => {
  const two = survey([], { reviewPage: true }, [
    { id: "p1", title: "About you", elements: [{ id: "name", type: "text", title: "Name", required: true }] },
    { id: "p2", elements: [{ id: "color", type: "single-choice", title: "Colour", choices: [{ value: "r", label: "Red" }, { value: "b", label: "Blue" }] }] },
  ]);
  const setup = () => {
    const target = document.createElement("div");
    const saved: unknown[] = [];
    const view = mountSurvey(target, { survey: two, storage: { loadSurvey: async () => null, saveResponse: async (_i, r) => (saved.push(r), { id: "1", surveyId: "s", createdAt: "x", answers: r.answers }) } });
    const submit = () => target.querySelector("form")!.requestSubmit();
    return { target, view, saved, submit };
  };

  it("shows every answer before submitting, with the last button saying Review", () => {
    const { target, view, submit } = setup();
    view.model.setValue("name", "Ana");
    submit();
    expect(target.querySelector<HTMLButtonElement>(".kv-next")?.textContent).toBe("Review");
    view.model.setValue("color", "b");
    submit();
    expect(target.querySelector(".kv-review-title")?.textContent).toBe("Check your answers");
    expect(text(target.querySelector(".kv-review")!)).toContain("NameAna");
    expect(text(target.querySelector(".kv-review")!)).toContain("ColourBlue");
    expect(target.querySelector(".kv-review-page-title")?.textContent).toBe("About you");
    expect(view.model.snapshot.status).toBe("running");
  });

  it("goes back to a page to change an answer, and submits from the review", async () => {
    const { target, view, saved, submit } = setup();
    view.model.setValue("name", "Ana");
    submit();
    submit();
    target.querySelector<HTMLButtonElement>('.kv-review-page[data-page="0"] .kv-review-change')!.click();
    expect(view.model.snapshot.pageIndex).toBe(0);
    expect(target.querySelector("[data-question=name]")).not.toBeNull();
    const input = target.querySelector<HTMLInputElement>("[data-question=name] input")!;
    input.value = "Eva";
    input.dispatchEvent(new Event("input"));
    submit();
    submit();
    expect(text(target.querySelector(".kv-review")!)).toContain("NameEva");
    submit();
    await new Promise((r) => setTimeout(r, 20));
    expect(view.model.snapshot.status).toBe("completed");
    expect((saved[0] as { answers: unknown }).answers).toEqual({ name: "Eva" });
  });

  it("does not open the review while an answer is missing, and can go back from it", () => {
    const { target, view, submit } = setup();
    submit();
    expect(view.model.snapshot.errors.name).toBeDefined();
    view.model.setValue("name", "Ana");
    submit();
    submit();
    expect(target.querySelector(".kv-review")).not.toBeNull();
    target.querySelector<HTMLButtonElement>(".kv-review .kv-prev")!.click();
    expect(target.querySelector(".kv-review")).toBeNull();
    expect(target.querySelector("[data-question=color]")).not.toBeNull();
  });

  it("is off by default", () => {
    const target = document.createElement("div");
    mountSurvey(target, { survey: survey([{ id: "a", type: "text", title: "A" }]) });
    expect(target.querySelector<HTMLButtonElement>(".kv-next")?.textContent).toBe("Submit");
    void createSurvey;
  });
});
