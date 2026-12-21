// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSurvey, memoryStorage, renderSurvey, resolveLogic, SurveySchema, type Survey } from "../src/index.js";

const survey = (elements: unknown[]): Survey => SurveySchema.parse({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements }] });

const toggle = { id: "on", type: "boolean", title: "On" };
const whenOn = { question: "on", op: "eq", value: true };
const whenPro = { question: "plan", op: "eq", value: "pro" };
const plan = { id: "plan", type: "single-choice", title: "Plan", choices: [{ value: "free", label: "Free" }, { value: "pro", label: "Pro" }] };

function mount(s: Survey) {
  const target = document.createElement("div");
  const model = createSurvey({ survey: s });
  renderSurvey(target, model);
  const q = (id: string) => target.querySelector<HTMLFieldSetElement>(`[data-question="${id}"]`)!;
  return { target, model, q };
}

const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }));

afterEach(() => vi.restoreAllMocks());

describe("a grid follows the model's value", () => {
  const s = survey([
    { id: "kind", type: "single-choice", title: "Kind", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
    {
      id: "devices",
      type: "grid",
      title: "Devices",
      resetIf: { question: "kind", op: "eq", value: "b" },
      rows: [{ value: "phone", label: "Phone" }],
      columns: [
        { value: "brand", label: "Brand", cellType: "text" },
        { value: "years", label: "Years", cellType: "number" },
        { value: "os", label: "OS", cellType: "dropdown", choices: [{ value: "a", label: "A" }] },
        { value: "work", label: "Work", cellType: "boolean" },
      ],
    },
  ]);
  const cell = (q: (id: string) => HTMLElement, key: string) => q("devices").querySelector<HTMLInputElement & HTMLSelectElement>(`[data-cell="${key}"]`)!;

  it("clears the cells when resetIf clears the answer, and shows values set from outside", () => {
    const { model, q } = mount(s);
    model.setValue("devices", { phone: { brand: "Acme", years: 3, os: "a", work: true } });
    expect(cell(q, "phone.brand").value).toBe("Acme");
    expect(cell(q, "phone.years").value).toBe("3");
    expect(cell(q, "phone.os").value).toBe("a");
    expect(cell(q, "phone.work").value).toBe("true");
    model.setValue("kind", "b");
    expect(model.getValue("devices")).toBeUndefined();
    for (const k of ["brand", "years", "os", "work"]) expect(cell(q, `phone.${k}`).value).toBe("");
  });

  it("does not overwrite the cell that has focus", () => {
    const { target, model, q } = mount(s);
    document.body.append(target);
    const input = cell(q, "phone.brand");
    input.focus();
    input.value = "Ac";
    fire(input, "input");
    expect(model.getValue("devices")).toEqual({ phone: { brand: "Ac" } });
    expect(input.value).toBe("Ac");
    target.remove();
  });

  it("also clears the rows a respondent added", () => {
    const withRows = survey([
      { id: "kind", type: "single-choice", title: "Kind", choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
      {
        id: "g",
        type: "grid",
        title: "G",
        addRows: true,
        resetIf: { question: "kind", op: "eq", value: "b" },
        rows: [{ value: "r0", label: "R0" }],
        columns: [{ value: "c", label: "C", cellType: "text" }],
      },
    ]);
    const { target, model, q } = mount(withRows);
    model.setValue("g", { r0: { c: "x" }, r1: { c: "y" } });
    expect(q("g").querySelectorAll("tbody tr")).toHaveLength(2);
    model.setValue("kind", "b");
    expect(q("g").querySelectorAll("tbody tr")).toHaveLength(1);
    expect(q("g").querySelector<HTMLInputElement>('[data-cell="r0.c"]')!.value).toBe("");
    expect(target.querySelectorAll(".kv-grid-remove")).toHaveLength(0);
  });
});

describe("a ranking follows readOnly and enableIf", () => {
  const choices = [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }];
  const items = (q: HTMLElement) => [...q.querySelectorAll<HTMLElement>(".kv-ranking-item")];

  it("is not draggable and has no working buttons while read-only", () => {
    const { model, q } = mount(survey([{ id: "r", type: "ranking", title: "R", readOnly: true, choices }]));
    for (const li of items(q("r"))) expect(li.getAttribute("draggable")).toBe("false");
    for (const b of q("r").querySelectorAll<HTMLButtonElement>("button")) expect(b.disabled).toBe(true);
    const [first, , last] = items(q("r"));
    fire(first!, "dragstart");
    fire(last!, "drop");
    expect(model.getValue("r")).toBeUndefined();
  });

  it("turns on and off with enableIf", () => {
    const { model, q } = mount(survey([toggle, { id: "r", type: "ranking", title: "R", enableIf: whenOn, choices }]));
    expect(items(q("r"))[0]!.getAttribute("draggable")).toBe("false");
    model.setValue("on", true);
    expect(items(q("r"))[0]!.getAttribute("draggable")).toBe("true");
    const down = q("r").querySelector<HTMLButtonElement>(".kv-ranking-down")!;
    expect(down.disabled).toBe(false);
    down.click();
    expect(model.getValue("r")).toEqual(["b", "a", "c"]);
    model.setValue("on", false);
    expect(items(q("r"))[0]!.getAttribute("draggable")).toBe("false");
    for (const b of q("r").querySelectorAll<HTMLButtonElement>("button")) expect(b.disabled).toBe(true);
    const [first, , last] = items(q("r"));
    fire(first!, "dragstart");
    fire(last!, "drop");
    expect(model.getValue("r")).toEqual(["b", "a", "c"]);
  });
});

describe("a card sort follows readOnly and enableIf", () => {
  const cards = [{ value: "x", label: "X" }, { value: "y", label: "Y" }];
  const groups = [{ value: "g1", label: "G1" }, { value: "g2", label: "G2" }];
  const card = { id: "cs", type: "card-sort", title: "Sort", cards, groups };
  const pick = (q: HTMLElement, value: string) => {
    const select = q.querySelector<HTMLSelectElement>('[data-card="x"] select')!;
    select.value = value;
    fire(select, "change");
  };
  const dropOn = (q: HTMLElement, group: string) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "x");
    const e = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: dt });
    q.querySelector(`[data-group="${group}"]`)!.dispatchEvent(e);
  };

  it("can't be moved while read-only", () => {
    const { model, q } = mount(survey([{ ...card, readOnly: true }]));
    expect(q("cs").querySelector<HTMLElement>('[data-card="x"]')!.getAttribute("draggable")).toBe("false");
    expect(q("cs").querySelector<HTMLSelectElement>('[data-card="x"] select')!.disabled).toBe(true);
    pick(q("cs"), "g1");
    dropOn(q("cs"), "g2");
    expect(model.getValue("cs")).toBeUndefined();
  });

  it("turns on and off with enableIf", () => {
    const { model, q } = mount(survey([toggle, { ...card, enableIf: whenOn }]));
    const li = () => q("cs").querySelector<HTMLElement>('[data-card="x"]')!;
    expect(li().getAttribute("draggable")).toBe("false");
    dropOn(q("cs"), "g2");
    expect(model.getValue("cs")).toBeUndefined();
    model.setValue("on", true);
    expect(li().getAttribute("draggable")).toBe("true");
    expect(li().querySelector("select")!.disabled).toBe(false);
    dropOn(q("cs"), "g2");
    expect(model.getValue("cs")).toEqual({ x: "g2" });
    model.setValue("on", false);
    expect(li().getAttribute("draggable")).toBe("false");
    pick(q("cs"), "g1");
    dropOn(q("cs"), "g1");
    expect(model.getValue("cs")).toEqual({ x: "g2" });
  });
});

describe("a signature pad follows readOnly and enableIf", () => {
  const sig = { id: "sig", type: "signature", title: "Sign", width: 300, height: 120 };
  function mockCanvas() {
    const calls: string[] = [];
    const ctx = {
      lineWidth: 0,
      lineCap: "",
      strokeStyle: "",
      beginPath: () => calls.push("beginPath"),
      moveTo: () => calls.push("moveTo"),
      lineTo: () => calls.push("lineTo"),
      stroke: () => calls.push("stroke"),
      clearRect: () => calls.push("clearRect"),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb: BlobCallback) {
      cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }));
    });
    return calls;
  }
  const stroke = (canvas: HTMLElement) => {
    canvas.dispatchEvent(new PointerEvent("pointerdown", { clientX: 5, clientY: 5 }));
    canvas.dispatchEvent(new PointerEvent("pointermove", { clientX: 50, clientY: 40 }));
    canvas.dispatchEvent(new PointerEvent("pointerup"));
  };
  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const mountSigned = (elements: unknown[]) => {
    const uploadFile = vi.fn(async (_s: string, _q: string, f: File) => ({ name: f.name, type: f.type, size: f.size, url: "https://files/sig.png" }));
    const target = document.createElement("div");
    const model = createSurvey({ survey: survey(elements), storage: { ...memoryStorage(), uploadFile } });
    renderSurvey(target, model);
    return { model, uploadFile, canvas: target.querySelector<HTMLCanvasElement>("canvas.kv-signature-pad")!, target };
  };

  it("does not draw, type or clear while read-only", async () => {
    const calls = mockCanvas();
    const { uploadFile, canvas, target } = mountSigned([{ ...sig, readOnly: true }]);
    expect(canvas.getAttribute("aria-disabled")).toBe("true");
    expect(target.querySelector<HTMLInputElement>(".kv-signature-typed input")!.disabled).toBe(true);
    stroke(canvas);
    await flush();
    expect(calls).not.toContain("beginPath");
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("turns on and off with enableIf", async () => {
    const calls = mockCanvas();
    const { model, uploadFile, canvas } = mountSigned([toggle, { ...sig, enableIf: whenOn }]);
    stroke(canvas);
    await flush();
    expect(uploadFile).not.toHaveBeenCalled();
    model.setValue("on", true);
    expect(canvas.hasAttribute("aria-disabled")).toBe(false);
    stroke(canvas);
    await flush();
    expect(calls).toContain("beginPath");
    expect(uploadFile).toHaveBeenCalledOnce();
    model.setValue("on", false);
    expect(canvas.getAttribute("aria-disabled")).toBe("true");
    stroke(canvas);
    await flush();
    expect(uploadFile).toHaveBeenCalledOnce();
  });
});

describe("a searchable dropdown offers only the choices that can be picked", () => {
  const dropdown = {
    id: "tier",
    type: "dropdown",
    searchable: true,
    title: "Tier",
    choices: [
      { value: "basic", label: "Basic" },
      { value: "api", label: "API", visibleIf: whenPro },
      { value: "sso", label: "SSO", enableIf: whenPro },
    ],
  };
  const offered = (q: HTMLElement) => [...q.querySelectorAll("datalist option")].map((o) => o.getAttribute("value"));
  const type = (q: HTMLElement, text: string) => {
    const input = q.querySelector<HTMLInputElement>("input[type=text]")!;
    input.value = text;
    fire(input, "input");
  };

  it("leaves hidden and disabled choices out of the list, and brings them back with the condition", () => {
    const { model, q } = mount(survey([plan, dropdown]));
    expect(offered(q("tier"))).toEqual(["Basic"]);
    model.setValue("plan", "pro");
    expect(offered(q("tier"))).toEqual(["Basic", "API", "SSO"]);
    model.setValue("plan", "free");
    expect(offered(q("tier"))).toEqual(["Basic"]);
  });

  it("does not take a typed label of a hidden or disabled choice", () => {
    const { model, q } = mount(survey([plan, dropdown]));
    type(q("tier"), "API");
    expect(model.getValue("tier")).toBeUndefined();
    type(q("tier"), "SSO");
    expect(model.getValue("tier")).toBeUndefined();
    type(q("tier"), "Basic");
    expect(model.getValue("tier")).toBe("basic");
    model.setValue("plan", "pro");
    type(q("tier"), "SSO");
    expect(model.getValue("tier")).toBe("sso");
  });
});

describe("image-choice and tags support choice conditions", () => {
  it("resolves their choice states", () => {
    const s = survey([
      plan,
      { id: "img", type: "image-choice", title: "Img", choices: [{ value: "a", label: "A", imageUrl: "https://x/a.png" }, { value: "b", label: "B", imageUrl: "https://x/b.png", visibleIf: whenPro }] },
      { id: "tg", type: "tags", title: "Tags", choices: [{ value: "a", label: "A" }, { value: "b", label: "B", enableIf: whenPro }] },
    ]);
    const logic = resolveLogic(s, { plan: "free" });
    expect([...logic.choiceStates.img!.choices!.hidden]).toEqual(["b"]);
    expect([...logic.choiceStates.tg!.choices!.disabled]).toEqual(["b"]);
  });

  describe("image-choice", () => {
    const img = {
      id: "img",
      type: "image-choice",
      multiple: true,
      title: "Img",
      choices: [
        { value: "a", label: "A", imageUrl: "https://x/a.png" },
        { value: "b", label: "B", imageUrl: "https://x/b.png", visibleIf: whenPro },
        { value: "c", label: "C", imageUrl: "https://x/c.png", enableIf: whenPro },
      ],
    };
    const row = (q: HTMLElement, v: string) => q.querySelector<HTMLInputElement>(`input[value="${v}"]`)!;

    it("hides and disables choices, and drops a pick when its choice is hidden", () => {
      const { model, q } = mount(survey([plan, img]));
      expect(row(q("img"), "b").closest("label")!.hidden).toBe(true);
      expect(row(q("img"), "c").disabled).toBe(true);
      expect(row(q("img"), "a").disabled).toBe(false);
      model.setValue("plan", "pro");
      expect(row(q("img"), "b").closest("label")!.hidden).toBe(false);
      expect(row(q("img"), "c").disabled).toBe(false);
      model.setValue("img", ["a", "b"]);
      model.setValue("plan", "free");
      expect(model.snapshot.logic.answers.img).toEqual(["a"]);
    });
  });

  describe("tags", () => {
    const tags = {
      id: "tg",
      type: "tags",
      title: "Tags",
      allowCustom: true,
      choices: [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta", visibleIf: whenPro },
        { value: "c", label: "Gamma", enableIf: whenPro },
      ],
    };
    const offered = (q: HTMLElement) => [...q.querySelectorAll("datalist option")].map((o) => o.getAttribute("value"));
    const add = (q: HTMLElement, text: string) => {
      const input = q.querySelector<HTMLInputElement>("input[type=text]")!;
      input.value = text;
      fire(input, "change");
    };

    it("suggests and takes only the choices that can be picked", () => {
      const { model, q } = mount(survey([plan, tags]));
      expect(offered(q("tg"))).toEqual(["Alpha"]);
      add(q("tg"), "Beta");
      add(q("tg"), "Gamma");
      expect(model.getValue("tg")).toBeUndefined();
      add(q("tg"), "Alpha");
      expect(model.getValue("tg")).toEqual(["a"]);
      add(q("tg"), "Delta");
      expect(model.getValue("tg")).toEqual(["a", "Delta"]);
      model.setValue("plan", "pro");
      expect(offered(q("tg"))).toEqual(["Alpha", "Beta", "Gamma"]);
      add(q("tg"), "Gamma");
      expect(model.getValue("tg")).toEqual(["a", "Delta", "c"]);
    });
  });
});
