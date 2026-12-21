// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { defineSurveyElement, memoryStorage } from "../src/index.js";

const survey = { schemaVersion: 1, id: "wc", title: "Web component", pages: [{ id: "p", elements: [{ id: "name", type: "text", title: "Name" }] }] };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("<kvesto-survey>", () => {
  defineSurveyElement();

  it("renders a survey from an inline script and fires events", async () => {
    const el = document.createElement("kvesto-survey");
    el.setAttribute("theme", "dark");
    el.innerHTML = `<script type="application/json">${JSON.stringify(survey)}</script>`;
    const changes = vi.fn();
    const done = vi.fn();
    el.addEventListener("kvesto-change", changes);
    el.addEventListener("kvesto-complete", done);
    document.body.append(el);
    await tick();
    expect(el.querySelector(".kv-title")!.textContent).toBe("Web component");
    expect(el.querySelector("form")!.getAttribute("data-kv-theme")).toBe("dark");
    const input = el.querySelector<HTMLInputElement>('[data-question="name"] input')!;
    input.value = "Ana";
    input.dispatchEvent(new Event("input"));
    expect(changes).toHaveBeenCalled();
    el.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    expect(done.mock.calls[0]![0].detail.response.answers).toEqual({ name: "Ana" });
    el.remove();
  });

  it("takes the survey as a property, with options, and re-renders on attribute changes", async () => {
    const el = document.createElement("kvesto-survey") as HTMLElement & { survey: unknown; options: object; model: { locale: string } | null };
    el.options = { labels: { complete: "Send it" } };
    el.survey = survey;
    document.body.append(el);
    await tick();
    expect(el.querySelector(".kv-next")!.textContent).toBe("Send it");
    el.setAttribute("locale", "de");
    await tick();
    expect(el.model!.locale).toBe("de");
    el.remove();
  });

  it("loads a survey by id from storage", async () => {
    const storage = memoryStorage([survey as never]);
    const el = document.createElement("kvesto-survey") as HTMLElement & { options: object };
    el.setAttribute("survey-id", "wc");
    el.options = { storage };
    document.body.append(el);
    await tick();
    expect(el.querySelector(".kv-title")!.textContent).toBe("Web component");
    el.remove();
  });

  it("can be defined twice without throwing", () => {
    expect(defineSurveyElement()).toBe(customElements.get("kvesto-survey"));
  });

  it("disposes the model when the element leaves the page and when it re-renders", async () => {
    const el = document.createElement("kvesto-survey") as HTMLElement & { survey: unknown; model: { dispose(): void } | null };
    el.survey = survey;
    document.body.append(el);
    await tick();
    const first = el.model!;
    const disposeFirst = vi.spyOn(first, "dispose");
    el.setAttribute("locale", "de");
    await tick();
    expect(disposeFirst).toHaveBeenCalledOnce();
    const disposeSecond = vi.spyOn(el.model!, "dispose");
    el.remove();
    expect(disposeSecond).toHaveBeenCalledOnce();
  });

  it("keeps its inline survey when it renders again", async () => {
    const el = document.createElement("kvesto-survey") as HTMLElement & { model: { locale: string } | null };
    el.innerHTML = `<script type="application/json">${JSON.stringify(survey)}</script>`;
    document.body.append(el);
    await tick();
    el.setAttribute("locale", "de");
    await tick();
    expect(el.querySelector(".kv-title")!.textContent).toBe("Web component");
    expect(el.model!.locale).toBe("de");
    el.remove();
  });

  it("shows an error when the survey cannot be loaded", async () => {
    const storage = { ...memoryStorage([]), loadSurvey: async () => Promise.reject(new Error("offline")) };
    const el = document.createElement("kvesto-survey") as HTMLElement & { options: object };
    el.setAttribute("survey-id", "wc");
    el.options = { storage };
    const failed = vi.fn();
    el.addEventListener("kvesto-error", failed);
    document.body.append(el);
    await tick();
    expect(el.querySelector(".kv-error")!.getAttribute("role")).toBe("alert");
    expect(failed).toHaveBeenCalledOnce();
    el.remove();
  });

  it("does not render a survey that finished loading after the element left the page", async () => {
    let finish: (s: unknown) => void = () => {};
    const storage = { ...memoryStorage([]), loadSurvey: () => new Promise<never>((r) => (finish = r as never)) };
    const el = document.createElement("kvesto-survey") as HTMLElement & { options: object; model: unknown };
    el.setAttribute("survey-id", "wc");
    el.options = { storage };
    document.body.append(el);
    el.remove();
    finish(survey);
    await tick();
    expect(el.querySelector("form")).toBeNull();
    expect(el.model).toBeNull();
  });

  it("runs the kiosk when options.mode is kiosk, and disposes its model when it leaves", async () => {
    const el = document.createElement("kvesto-survey") as HTMLElement & { survey: unknown; options: object; model: { dispose(): void } | null };
    el.survey = survey;
    el.options = { mode: "kiosk", kiosk: { restartSeconds: 0.02 } };
    const done = vi.fn();
    el.addEventListener("kvesto-complete", done);
    document.body.append(el);
    await tick();
    el.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 80));
    expect(done).toHaveBeenCalledOnce();
    expect(el.querySelector("form [data-question=name] input")).not.toBeNull();
    const dispose = vi.spyOn(el.model!, "dispose");
    el.remove();
    expect(dispose).toHaveBeenCalled();
  });
});
