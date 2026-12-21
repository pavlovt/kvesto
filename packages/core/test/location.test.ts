// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { downsizeImage, formatLocation, mountSurvey, validateAnswer, validateBarcode, validateLocation, type ImageTools, type MapAdapter } from "../src/index.js";

const survey = (...elements: object[]) => ({ schemaVersion: 1, id: "geo", title: "Geo", pages: [{ id: "p", elements }] }) as never;
const point = { id: "here", type: "location", title: "Where are you?", mode: "point", pii: true } as never;
const path = { id: "route", type: "location", title: "Route", mode: "path" } as never;
const area = { id: "plot", type: "location", title: "Plot", mode: "area" } as never;

describe("location answers", () => {
  it("accept a valid point, path and area", () => {
    expect(validateLocation(point, { type: "Point", coordinates: [23.3, 42.7], accuracy: 12 })).toBeNull();
    expect(validateLocation(path, { type: "LineString", coordinates: [[1, 2], [3, 4]] })).toBeNull();
    const ring = [[0, 0], [0, 1], [1, 1], [0, 0]];
    expect(validateLocation(area, { type: "Polygon", coordinates: [ring] })).toBeNull();
  });

  it("refuse invalid GeoJSON", () => {
    const bad: [object, unknown][] = [
      [point, "somewhere"],
      [point, { type: "Point", coordinates: [200, 0] }],
      [point, { type: "Point", coordinates: [0, 95] }],
      [point, { type: "Point", coordinates: [0, Number.NaN] }],
      [point, { type: "Point", coordinates: [1, 2], extra: true }],
      [point, { type: "Point", coordinates: [1, 2], accuracy: -1 }],
      [point, { type: "LineString", coordinates: [[1, 2], [3, 4]] }],
      [path, { type: "LineString", coordinates: [[1, 2]] }],
      [area, { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0]]] }],
      [area, { type: "Polygon", coordinates: [[[0, 0], [0, 1], [0, 0]]] }],
      [path, { type: "LineString", coordinates: Array.from({ length: 1001 }, () => [1, 1]) }],
    ];
    for (const [q, v] of bad) expect(validateLocation(q as never, v), JSON.stringify(v)).not.toBeNull();
  });

  it("refuse a point less accurate than the question asks", () => {
    const q = { ...(point as object), minAccuracy: 50 } as never;
    expect(validateLocation(q, { type: "Point", coordinates: [1, 2], accuracy: 30 })).toBeNull();
    expect(validateLocation(q, { type: "Point", coordinates: [1, 2], accuracy: 80 })).toContain("accurate");
  });

  it("are checked by validateAnswer, and an empty one fails only when required", () => {
    expect(validateAnswer(point, { type: "Point", coordinates: [1, 2] })).toBeNull();
    expect(validateAnswer(point, { type: "Point", coordinates: [999, 2] })).not.toBeNull();
    expect(validateAnswer(point, undefined)).toBeNull();
    expect(validateAnswer({ ...(point as object), required: true } as never, undefined)).not.toBeNull();
  });

  it("are shown as text", () => {
    expect(formatLocation({ type: "Point", coordinates: [23.3, 42.7], accuracy: 12.4 })).toBe("42.70000, 23.30000 (±12 m)");
    expect(formatLocation({ type: "LineString", coordinates: [[1, 2], [3, 4]] })).toBe("LineString, 2 points");
  });
});

describe("barcode answers", () => {
  const q = { id: "code", type: "barcode", title: "Code", allowTyped: true } as never;
  it("check the text, the format and whether typing is allowed", () => {
    expect(validateBarcode(q, { text: "5901234123457" })).toBeNull();
    expect(validateBarcode(q, { text: "" })).not.toBeNull();
    expect(validateBarcode(q, { text: "x".repeat(501) })).not.toBeNull();
    expect(validateBarcode({ ...(q as object), formats: ["qr_code"] } as never, { text: "a", format: "ean_13" })).not.toBeNull();
    expect(validateBarcode({ ...(q as object), allowTyped: false } as never, { text: "a" })).toContain("scanned");
    expect(validateBarcode({ ...(q as object), allowTyped: false } as never, { text: "a", format: "qr_code" })).toBeNull();
  });
});

const mount = (s: never, options: object = {}) => {
  const target = document.createElement("div");
  document.body.append(target);
  return { target, view: mountSurvey(target, { survey: s, ...options }) };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the location question", () => {
  const geolocation = (outcome: "ok" | "denied" | "inaccurate") => ({
    getCurrentPosition: (ok: PositionCallback, fail?: PositionErrorCallback | null) => {
      if (outcome === "denied") fail?.({ code: 1, message: "denied" } as GeolocationPositionError);
      else ok({ coords: { latitude: 42.7, longitude: 23.3, accuracy: outcome === "ok" ? 10 : 500 } } as GeolocationPosition);
    },
  });

  it("takes the device's position when the button is pressed, and not before", async () => {
    const spy = vi.fn(geolocation("ok").getCurrentPosition);
    const { target, view } = mount(survey(point), { geolocation: { getCurrentPosition: spy } });
    expect(spy).not.toHaveBeenCalled();
    target.querySelector<HTMLButtonElement>(".kv-location-locate")!.click();
    expect(spy).toHaveBeenCalledOnce();
    expect(view.model.snapshot.answers.here).toEqual({ type: "Point", coordinates: [23.3, 42.7], accuracy: 10 });
    expect(target.querySelector(".kv-location-status")!.textContent).toContain("42.70000");
    target.querySelector<HTMLButtonElement>(".kv-location-clear")!.click();
    expect(view.model.snapshot.answers.here).toBeUndefined();
  });

  it("says so when access is refused, and stores nothing", () => {
    const { target, view } = mount(survey(point), { geolocation: geolocation("denied") });
    target.querySelector<HTMLButtonElement>(".kv-location-locate")!.click();
    expect(target.querySelector(".kv-location-status")!.textContent).toBe("Access to your location was refused.");
    expect(view.model.snapshot.answers.here).toBeUndefined();
  });

  it("refuses a position that is too inaccurate", () => {
    const q = { ...(point as object), minAccuracy: 50 };
    const { target, view } = mount(survey(q), { geolocation: geolocation("inaccurate") });
    target.querySelector<HTMLButtonElement>(".kv-location-locate")!.click();
    expect(target.querySelector(".kv-location-status")!.textContent).toContain("isn't accurate enough");
    expect(view.model.snapshot.answers.here).toBeUndefined();
  });

  it("lets the host's map place a path, and says a map is needed without one", () => {
    const without = mount(survey(path));
    expect(without.target.querySelector(".kv-location-needs-map")).not.toBeNull();
    let onChange: ((v: never) => void) | undefined;
    const mapAdapter: MapAdapter = { mount: (_el, o) => ((onChange = o.onChange as never), { destroy() {} }) };
    const { view } = mount(survey(path), { mapAdapter });
    onChange!({ type: "LineString", coordinates: [[1, 2], [3, 4]] } as never);
    expect(view.model.snapshot.answers.route).toEqual({ type: "LineString", coordinates: [[1, 2], [3, 4]] });
  });

  it("destroys the host's map with the survey", () => {
    const destroy = vi.fn();
    const mapAdapter: MapAdapter = { mount: () => ({ destroy }) };
    const { view } = mount(survey(path), { mapAdapter });
    expect(destroy).not.toHaveBeenCalled();
    view.destroy();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("releases the maps of a repeating panel's items when the items are rebuilt (G4)", () => {
    const destroy = vi.fn();
    const mapAdapter: MapAdapter = { mount: () => ({ destroy }) };
    const repeated = { id: "trips", type: "panel", repeat: { min: 0 }, elements: [path] };
    const { view } = mount(survey(repeated), { mapAdapter });
    view.model.addItem("trips");
    view.model.addItem("trips");
    // Two maps now; the first one (drawn for one item) was released when the list was drawn again.
    expect(destroy).toHaveBeenCalledTimes(1);
    view.model.removeItem("trips", 0);
    expect(destroy).toHaveBeenCalledTimes(3);
    view.destroy();
    expect(destroy).toHaveBeenCalledTimes(4);
  });
});

describe("the barcode question", () => {
  const code = { id: "code", type: "barcode", title: "Code" };
  afterEach(() => vi.unstubAllGlobals());

  it("uses the host's scanner", async () => {
    const scanBarcode = vi.fn().mockResolvedValue({ text: "ABC-1", format: "qr_code" });
    const { target, view } = mount(survey(code), { scanBarcode });
    target.querySelector<HTMLButtonElement>(".kv-barcode-scan")!.click();
    await tick();
    expect(view.model.snapshot.answers.code).toEqual({ text: "ABC-1", format: "qr_code" });
  });

  it("reads a photo with the browser's BarcodeDetector", async () => {
    vi.stubGlobal("BarcodeDetector", class { detect = async () => [{ rawValue: "5901234123457", format: "ean_13" }]; });
    vi.stubGlobal("createImageBitmap", async () => ({}));
    const { target, view } = mount(survey(code));
    const photo = target.querySelector<HTMLInputElement>('.kv-barcode input[type="file"]')!;
    expect(photo.getAttribute("capture")).toBe("environment");
    Object.defineProperty(photo, "files", { value: [new File(["x"], "p.jpg", { type: "image/jpeg" })] });
    photo.dispatchEvent(new Event("change"));
    await tick();
    expect(view.model.snapshot.answers.code).toEqual({ text: "5901234123457", format: "ean_13" });
  });

  it("falls back to typing when nothing can scan, and says so when a scan finds nothing", async () => {
    const { target, view } = mount(survey(code));
    expect(target.querySelector(".kv-barcode-scan")).toBeNull();
    const input = target.querySelector<HTMLInputElement>(".kv-barcode-input")!;
    input.value = " 12345 ";
    input.dispatchEvent(new Event("input"));
    expect(view.model.snapshot.answers.code).toEqual({ text: "12345" });

    const none = mount(survey(code), { scanBarcode: async () => null });
    none.target.querySelector<HTMLButtonElement>(".kv-barcode-scan")!.click();
    await tick();
    expect(none.target.querySelector(".kv-barcode-status")!.textContent).toBe("No code was found. Type it instead.");
  });
});

describe("photo capture", () => {
  it("sets the camera on a file input", () => {
    const { target } = mount(survey({ id: "photo", type: "file", title: "Photo", capture: "environment", accept: ["image/*"] }));
    expect(target.querySelector('input[type="file"]')!.getAttribute("capture")).toBe("environment");
  });

  const tools = (width: number, height: number): ImageTools & { resized: [number, number, string][] } => {
    const resized: [number, number, string][] = [];
    return { resized, measure: async () => ({ width, height }), resize: async (_f, w, h, t) => (resized.push([w, h, t]), new Blob(["small"], { type: t })) };
  };
  const photo = (type = "image/jpeg", name = "big.jpg") => new File(["pixels"], name, { type });

  it("shrinks a photo wider than maxImageWidth, keeping the proportions", async () => {
    const t = tools(4000, 3000);
    const out = await downsizeImage(photo(), 1000, t);
    expect(t.resized).toEqual([[1000, 750, "image/jpeg"]]);
    expect(out.size).toBe(5);
    expect(out.name).toBe("big.jpg");
  });

  it("keeps a PNG a PNG, turns other formats into JPEG, and leaves small images and other files alone", async () => {
    const t = tools(2000, 1000);
    expect((await downsizeImage(photo("image/png", "a.png"), 500, t)).type).toBe("image/png");
    const webp = await downsizeImage(photo("image/webp", "a.webp"), 500, t);
    expect([webp.type, webp.name]).toEqual(["image/jpeg", "a.jpg"]);
    const small = photo();
    expect(await downsizeImage(small, 3000, t)).toBe(small);
    const pdf = photo("application/pdf", "a.pdf");
    expect(await downsizeImage(pdf, 100, t)).toBe(pdf);
    const broken = { measure: async () => Promise.reject(new Error("no decoder")), resize: async () => new Blob() };
    expect(await downsizeImage(small, 100, broken)).toBe(small);
  });

  it("is applied to chosen photos before upload", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 3000, height: 1500, close() {} }));
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(public width: number, public height: number) {}
        getContext() {
          return { drawImage() {} };
        }
        convertToBlob = async ({ type }: { type: string }) => new Blob(["tiny"], { type });
      },
    );
    const uploadFile = vi.fn(async (_s: string, _q: string, f: File) => ({ name: f.name, type: f.type, size: f.size, url: "https://x/f" }));
    const storage = { loadSurvey: async () => null, saveSurvey: async (s: never) => s, saveResponse: async () => ({}) as never, uploadFile };
    const { target } = mount(survey({ id: "photo", type: "file", title: "Photo", maxImageWidth: 800 }), { storage });
    const input = target.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [photo()], configurable: true });
    input.dispatchEvent(new Event("change"));
    await tick();
    await tick();
    expect(uploadFile).toHaveBeenCalledOnce();
    expect(uploadFile.mock.calls[0]![2].size).toBe(4);
    vi.unstubAllGlobals();
  });
});
