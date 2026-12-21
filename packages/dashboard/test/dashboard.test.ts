import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import { memoryStorage, registerQuestionType, unregisterQuestionType, type SurveyInput } from "@kvesto/core";
import { mountDashboard, mountSharedReport } from "../src/lib/index.js";

const survey: SurveyInput = {
  schemaVersion: 1,
  id: "feedback",
  title: "Feedback",
  pages: [
    {
      id: "p",
      elements: [
        { id: "nps", type: "rating", title: "Score", min: 1, max: 5 },
        { id: "role", type: "single-choice", title: "Role", choices: [{ value: "dev", label: "Developer" }, { value: "pm", label: "PM" }] },
      ],
    },
  ],
};

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

describe("mountDashboard", () => {
  it("lists surveys and opens a survey's results", async () => {
    const storage = memoryStorage();
    const saved = await storage.saveSurvey(survey as never);
    await storage.saveResponse(saved.id, { answers: { nps: 4, role: "dev" } });
    await storage.saveResponse(saved.id, { answers: { nps: 2, role: "dev" } });

    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage });
    await settle();
    const link = [...target.querySelectorAll("button")].find((b) => b.textContent === "Feedback")!;
    expect(link).toBeTruthy();
    expect(target.textContent).toContain("2");

    link.click();
    await settle();
    expect(target.querySelector("h1")?.textContent).toBe("Feedback");
    expect(target.textContent).toContain("Average: 3.0");
    expect(target.textContent).toContain("Developer");
    dash.destroy();
  });

  it("plays audio and video recordings, and never a link it can't trust", async () => {
    const storage = memoryStorage();
    const rec: SurveyInput = {
      schemaVersion: 1,
      id: "rec",
      title: "Recordings",
      pages: [{ id: "p", elements: [{ id: "voice", type: "recording", title: "Voice" }, { id: "clip", type: "recording", title: "Clip", media: "video" }] }],
    };
    const saved = await storage.saveSurvey(rec as never);
    await storage.saveResponse(saved.id, {
      answers: {
        voice: [{ name: "a.webm", type: "audio/webm", size: 10, url: "/surveys/rec/files/a.webm" }],
        clip: [{ name: "v.webm", type: "video/webm", size: 10, url: "/surveys/rec/files/v.webm" }],
      },
    });
    await storage.saveResponse(saved.id, { answers: { voice: [{ name: "bad.webm", type: "audio/webm", size: 10, url: "javascript:alert(1)" }] } });
    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage });
    await settle();
    [...target.querySelectorAll("button")].find((b) => b.textContent === "Recordings")!.click();
    await settle();
    const audio = [...target.querySelectorAll<HTMLAudioElement>("audio.kv-dash-player")];
    expect(audio.map((a) => [a.getAttribute("src"), a.getAttribute("preload"), a.hasAttribute("controls")])).toEqual([["/surveys/rec/files/a.webm", "none", true]]);
    expect(target.querySelector("video.kv-dash-player")?.getAttribute("src")).toBe("/surveys/rec/files/v.webm");
    expect(target.textContent).toContain("bad.webm");
    expect(target.innerHTML).not.toContain("javascript:");
    dash.destroy();
  });

  it("shows a respondent's files only from its own origins or safe data: URLs, and links without a referrer (M93)", async () => {
    const own = location.origin;
    const survey = { schemaVersion: 1, id: "up", title: "Uploads", pages: [{ id: "p", elements: [{ id: "f", type: "file", title: "Files", maxFiles: 20 }] }] };
    const file = (name: string, type: string, url: string) => ({ name, type, size: 1, url });
    const { mount, unmount } = await import("svelte");
    const { SurveyResults } = await import("../src/lib/index.js");
    // The summary shows a sample of a few files, so each one is shown on its own.
    const shown = (f: ReturnType<typeof file>, props: Record<string, unknown> = { api: { baseUrl: "https://api.example/kv" } }) => {
      const responses = [{ id: "1", surveyId: "up", createdAt: "", status: "complete", answers: { f: [f] } }];
      const target = document.createElement("div");
      const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: responses as never, ...props } });
      flushSync();
      const media = target.querySelector("img, audio, video");
      const link = target.querySelector<HTMLAnchorElement>("a[download]");
      const out = { media: media ? `${media.tagName.toLowerCase()} ${media.getAttribute("src")}` : null, rel: link?.getAttribute("rel") ?? null, html: target.innerHTML, text: target.textContent };
      unmount(view);
      return out;
    };
    // The server's own files, by path or on the page's or the API's origin, and base64 media.
    expect(shown(file("rel.png", "image/png", "/surveys/up/files/rel"))).toMatchObject({ media: "img /surveys/up/files/rel", rel: "noopener noreferrer" });
    expect(shown(file("own.png", "image/png", `${own}/surveys/up/files/own`)).media).toBe(`img ${own}/surveys/up/files/own`);
    expect(shown(file("api.webm", "audio/webm", "https://api.example/kv/surveys/up/files/api"))).toMatchObject({ media: "audio https://api.example/kv/surveys/up/files/api", rel: "noopener noreferrer" });
    expect(shown(file("data.png", "image/png", "data:image/png;base64,AA==")).media).toBe("img data:image/png;base64,AA==");
    // A PDF is a link, not media.
    expect(shown(file("doc.pdf", "application/pdf", "data:application/pdf;base64,AA=="))).toMatchObject({ media: null, rel: "noopener noreferrer" });
    // Anywhere else, or a data: URL holding a page or an SVG: the name only.
    for (const f of [
      file("track.png", "image/png", "https://evil.example/pixel.png"),
      file("pr.png", "image/png", "//evil.example/pixel.png"),
      file("bs.png", "image/png", "/\\evil.example/pixel.png"),
      file("svg.png", "image/png", "data:image/svg+xml;base64,PHN2Zy8+"),
      file("page.html", "text/html", "data:text/html;base64,PGI+eDwvYj4="),
      file("cdn.webm", "video/webm", "https://cdn.example/v.webm"),
    ]) {
      const out = shown(f);
      expect(out, f.url).toMatchObject({ media: null, rel: null });
      expect(out.html, f.url).not.toContain(f.url.slice(0, 12));
      expect(out.text, f.url).toContain(f.name);
    }
    // Without `api`, the API's origin is not the dashboard's; a host can allow more origins, and only those.
    expect(shown(file("api.webm", "audio/webm", "https://api.example/kv/surveys/up/files/api"), {}).media).toBeNull();
    const allowed = { allowedFileOrigins: ["https://cdn.example"] };
    expect(shown(file("cdn.webm", "video/webm", "https://cdn.example/v.webm"), allowed).media).toBe("video https://cdn.example/v.webm");
    expect(shown(file("track.png", "image/png", "https://evil.example/pixel.png"), allowed).media).toBeNull();
  });

  it("shows the research questions: shares, hotspots, card placement and MaxDiff scores", async () => {
    const storage = memoryStorage();
    const abc = [{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }, { value: "c", label: "Cherry" }];
    const research: SurveyInput = {
      schemaVersion: 1,
      id: "research",
      title: "Research",
      pages: [
        {
          id: "p",
          elements: [
            { id: "split", type: "constant-sum", title: "Split", choices: abc, total: 100 },
            { id: "spot", type: "hotspot", title: "Spot", image: "/p.png", alt: "Plan", regions: [{ shape: "rect", value: "room", label: "Room", x: 0, y: 0, width: 50, height: 50 }] },
            { id: "sort", type: "card-sort", title: "Sort", cards: abc, groups: [{ value: "g1", label: "Group one" }, { value: "g2", label: "Group two" }] },
            { id: "md", type: "maxdiff", title: "Best and worst", choices: abc, sets: 1, perSet: 3 },
          ],
        },
      ],
    };
    const saved = await storage.saveSurvey(research as never);
    await storage.saveResponse(saved.id, { answers: { split: { a: "60", b: "40" }, spot: "room", sort: { a: "g1", b: "g2" }, md: { "1": ["b", "c", "a"] } } });
    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage });
    await settle();
    [...target.querySelectorAll("button")].find((b) => b.textContent === "Research")!.click();
    await settle();
    const text = target.textContent ?? "";
    expect(text).toContain("Average share of the total");
    expect(text).toContain("Best-worst score");
    // Banana was best (1.00), Apple was shown but not picked (0), Cherry was worst (-1.00).
    expect(text).toMatch(/Banana\s*1\.00/);
    expect(text).toMatch(/Cherry\s*-1\.00/);
    expect([...target.querySelectorAll(".kv-dash-matrix thead th")].map((th) => th.textContent)).toEqual(expect.arrayContaining(["Group one", "Group two"]));
    dash.destroy();
  });

  it("shows location answers on the host's map and offers them as GeoJSON", async () => {
    const storage = memoryStorage();
    const field: SurveyInput = {
      schemaVersion: 1,
      id: "field",
      title: "Field",
      pages: [{ id: "p", elements: [{ id: "spot", type: "location", title: "Spot", mode: "point" }] }],
    };
    const saved = await storage.saveSurvey(field as never);
    await storage.saveResponse(saved.id, { answers: { spot: { type: "Point", coordinates: [23.3, 42.7], accuracy: 8 } } });
    await storage.saveResponse(saved.id, { answers: { spot: { type: "Point", coordinates: [24, 43] } } });
    const mounts: { mode: string; features: unknown[] }[] = [];
    const mapAdapter = { mount: (_el: HTMLElement, o: { mode: string; features?: unknown[] }) => (mounts.push({ mode: o.mode, features: o.features ?? [] }), { destroy() {} }) };

    const target = document.createElement("div");
    document.body.append(target);
    mountDashboard(target, { storage, surveyId: "field", mapAdapter });
    await settle();
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.mode).toBe("view");
    expect(mounts[0]!.features).toHaveLength(2);
    expect(target.querySelector(".kv-dash-export-geojson")).not.toBeNull();
    // Without a map the answers are listed as text.
    const plain = document.createElement("div");
    mountDashboard(plain, { storage, surveyId: "field" });
    await settle();
    expect(plain.textContent).toContain("42.70000, 23.30000");
    target.remove();
  });

  it("shows a missing survey as an error", async () => {
    const target = document.createElement("div");
    mountDashboard(target, { storage: memoryStorage(), surveyId: "nope" });
    await settle();
    expect(target.textContent).toContain('Survey "nope" not found.');
  });

  it("shows panel titles as group headings", async () => {
    const storage = memoryStorage();
    const grouped: SurveyInput = {
      schemaVersion: 1,
      id: "grouped",
      title: "Grouped",
      pages: [
        {
          id: "p",
          elements: [
            { id: "a", type: "boolean", title: "A" },
            {
              id: "g",
              type: "panel",
              title: "Group one",
              elements: [
                { id: "b", type: "boolean", title: "B" },
                { id: "c", type: "boolean", title: "C" },
              ],
            },
          ],
        },
      ],
    };
    await storage.saveSurvey(grouped as never);
    const target = document.createElement("div");
    mountDashboard(target, { storage, surveyId: "grouped" });
    await settle();
    const groups = [...target.querySelectorAll(".kv-dash-group")].map((g) => g.textContent);
    expect(groups).toEqual(["Group one"]);
  });

  it("shows grid questions as a table of column summaries", async () => {
    const storage = memoryStorage();
    const g: SurveyInput = {
      schemaVersion: 1,
      id: "g",
      title: "G",
      pages: [
        {
          id: "p",
          elements: [
            {
              id: "d",
              type: "grid",
              title: "Devices",
              rows: [{ value: "phone", label: "Phone" }],
              columns: [{ value: "years", label: "Years", cellType: "number" }],
            },
          ],
        },
      ],
    };
    await storage.saveSurvey(g as never);
    await storage.saveResponse("g", { answers: { d: { phone: { years: 2 } } } });
    await storage.saveResponse("g", { answers: { d: { phone: { years: 4 } } } });
    const target = document.createElement("div");
    mountDashboard(target, { storage, surveyId: "g" });
    await settle();
    expect(target.querySelector(".kv-dash-matrix tbody td")?.textContent).toBe("avg 3.0");
  });
});

describe("Other choices", () => {
  it("lists the texts typed into Other under the question's chart", async () => {
    const storage = memoryStorage();
    const s: SurveyInput = {
      schemaVersion: 1,
      id: "o",
      title: "O",
      pages: [{ id: "p", elements: [{ id: "tool", type: "single-choice", title: "Tool", choices: [{ value: "a", label: "A" }], other: {} }] }],
    };
    await storage.saveSurvey(s as never);
    await storage.saveResponse("o", { answers: { tool: "_other", "tool.other": "Pencil" } });
    await storage.saveResponse("o", { answers: { tool: "a" } });
    const target = document.createElement("div");
    mountDashboard(target, { storage, surveyId: "o" });
    await settle();
    expect([...target.querySelectorAll(".kv-other-texts li")].map((li) => li.textContent)).toEqual(["Pencil"]);
  });
});

describe("custom question types", () => {
  it("shows the summary a registered type produces", async () => {
    registerQuestionType({
      type: "x-mood",
      summarize: (_q, values) => ({ counts: [{ value: "happy", label: "Happy faces", count: values.filter((v) => v === "happy").length }] }),
    });
    const storage = memoryStorage();
    const saved = await storage.saveSurvey({
      schemaVersion: 1,
      id: "mood",
      title: "Mood",
      pages: [{ id: "p", elements: [{ id: "m", type: "x-mood", title: "Mood" }] }],
    } as never);
    await storage.saveResponse(saved.id, { answers: { m: "happy" } });
    await storage.saveResponse(saved.id, { answers: { m: "sad" } });
    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage, surveyId: "mood" });
    await settle();
    expect(target.textContent).toContain("Happy faces");
    dash.destroy();
    unregisterQuestionType("x-mood");
  });
});

describe("localized surveys", () => {
  it("shows titles and labels in the chosen locale", async () => {
    const storage = memoryStorage();
    const saved = await storage.saveSurvey({
      schemaVersion: 1,
      id: "multi",
      title: { en: "Feedback", de: "Rückmeldung" },
      pages: [{ id: "p", elements: [{ id: "c", type: "single-choice", title: { en: "Colour", de: "Farbe" }, choices: [{ value: "r", label: { en: "Red", de: "Rot" } }] }] }],
    } as never);
    await storage.saveResponse(saved.id, { answers: { c: "r" } });
    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage, surveyId: "multi", locale: "de" });
    await settle();
    expect(target.querySelector("h1")?.textContent).toBe("Rückmeldung");
    expect(target.textContent).toContain("Farbe");
    expect(target.textContent).toContain("Rot");
    dash.destroy();
  });
});

describe("partial responses", () => {
  it("shows the completion rate and drop-off, and leaves partials out of the results unless asked", async () => {
    const survey = {
      schemaVersion: 1,
      id: "funnel",
      title: "Funnel",
      pages: [{ id: "p", elements: [{ id: "a", type: "rating", title: "First", min: 1, max: 5 }, { id: "b", type: "rating", title: "Second", min: 1, max: 5 }] }],
    };
    const responses = [
      { id: "1", surveyId: "funnel", createdAt: "", status: "complete", answers: { a: 5, b: 5 } },
      { id: "2", surveyId: "funnel", createdAt: "", status: "partial", answers: { a: 1 } },
      { id: "3", surveyId: "funnel", createdAt: "", status: "partial", answers: {} },
    ];
    const { mount } = await import("svelte");
    const { SurveyResults } = await import("../src/lib/index.js");
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: responses as never } });
    flushSync();
    expect(target.textContent).toContain("1 responses");
    expect(target.textContent).toContain("1 of 3 started responses were completed (33%)");
    expect([...target.querySelectorAll(".kv-dash-dropoff .kv-dash-num")].map((n) => n.textContent)).toEqual(["2", "1"]);
    const toggle = target.querySelector<HTMLInputElement>(".kv-dash-toggle input")!;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(target.textContent).toContain("3 responses");
    const { unmount } = await import("svelte");
    unmount(view);
  });
});

describe("dashboard theme", () => {
  it("starts with the given theme and can be switched", async () => {
    const target = document.createElement("div");
    const dash = mountDashboard(target, { storage: memoryStorage(), theme: "auto" });
    await settle();
    const root = target.querySelector(".kv-dashboard")!;
    expect(root.getAttribute("data-kv-ui-theme")).toBe("auto");
    const pick = target.querySelector<HTMLSelectElement>(".kv-dash-ui-theme")!;
    pick.value = "dark";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(root.getAttribute("data-kv-ui-theme")).toBe("dark");
    dash.destroy();
  });

  it("remembers the chosen theme after a reload", async () => {
    localStorage.clear();
    const target = document.createElement("div");
    const first = mountDashboard(target, { storage: memoryStorage() });
    await settle();
    const pick = target.querySelector<HTMLSelectElement>(".kv-dash-ui-theme")!;
    pick.value = "dark";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    first.destroy();
    const second = mountDashboard(target, { storage: memoryStorage() });
    await settle();
    expect(target.querySelector(".kv-dashboard")!.getAttribute("data-kv-ui-theme")).toBe("dark");
    second.destroy();
    localStorage.clear();
  });
});

describe("quiz scores", () => {
  it("shows the average, pass rate and score distribution", async () => {
    const survey = { schemaVersion: 1, id: "q", title: "Q", settings: { quiz: { passMark: 0.5 } }, pages: [{ id: "p", elements: [{ id: "a", type: "text", title: "A", correctAnswer: "x" }] }] };
    const responses = [1, 0, 1].map((score, i) => ({ id: String(i), surveyId: "q", createdAt: "", answers: {}, meta: { quiz: { score, max: 1, passed: score === 1 } } }));
    const { mount, unmount } = await import("svelte");
    const { SurveyResults } = await import("../src/lib/index.js");
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: responses as never } });
    flushSync();
    expect(target.querySelector(".kv-dash-scores")!.textContent).toContain("Average 67% over 3 scored responses, 67% passed.");
    unmount(view);
  });
});

describe("table view and filters", () => {
  const survey = {
    schemaVersion: 1,
    id: "t",
    title: "T",
    pages: [
      {
        id: "p",
        elements: [
          { id: "role", type: "single-choice", title: "Role", choices: [{ value: "dev", label: "Developer" }, { value: "pm", label: "Manager" }] },
          { id: "m", type: "matrix", title: "Rate", rows: [{ value: "speed", label: "Speed" }], columns: [{ value: "good", label: "Good" }, { value: "bad", label: "Bad" }] },
        ],
      },
    ],
  };
  const responses = [
    { id: "1", surveyId: "t", createdAt: "2026-01-05T10:00:00.000Z", answers: { role: "dev", m: { speed: "good" } } },
    { id: "2", surveyId: "t", createdAt: "2026-02-05T10:00:00.000Z", answers: { role: "pm", m: { speed: "bad" } } },
    { id: "3", surveyId: "t", createdAt: "2026-03-05T10:00:00.000Z", answers: { role: "dev" } },
  ];
  const mountResults = async () => {
    const { mount } = await import("svelte");
    const { SurveyResults } = await import("../src/lib/index.js");
    const target = document.createElement("div");
    const view = mount(SurveyResults, { target, props: { survey: survey as never, responses: responses as never } });
    flushSync();
    return { target, view };
  };
  const pick = (el: HTMLSelectElement | HTMLInputElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
  };

  it("shows a table with flattened columns, sorts it, and filters the summary and the table", async () => {
    const { target, view } = await mountResults();
    [...target.querySelectorAll<HTMLButtonElement>(".kv-dash-views button")].find((b) => b.textContent === "Table")!.click();
    flushSync();
    const headers = [...target.querySelectorAll(".kv-dash-table thead th")].map((th) => th.textContent);
    expect(headers).toEqual(["Open", "Submitted", "Role", "Rate: Speed"]);
    const firstCol = () => [...target.querySelectorAll(".kv-dash-table tbody tr td:nth-child(3)")].map((td) => td.textContent);
    expect(firstCol()).toEqual(["Developer", "Manager", "Developer"]);
    target.querySelectorAll<HTMLButtonElement>(".kv-dash-table thead th button")[1]!.click(); // Role
    flushSync();
    expect(firstCol()).toEqual(["Developer", "Developer", "Manager"]);

    pick(target.querySelector<HTMLSelectElement>('[aria-label="Question to filter by"]')!, "role");
    pick(target.querySelector<HTMLSelectElement>('[aria-label="Answer to filter by"]')!, "dev");
    expect(target.textContent).toContain("2 responses");
    pick(target.querySelectorAll<HTMLInputElement>('.kv-dash-filters input[type="date"]')[0]!, "2026-02-01");
    expect(target.textContent).toContain("1 responses");
    // One response on its own.
    target.querySelector<HTMLButtonElement>(".kv-dash-open")!.click();
    flushSync();
    expect(target.querySelector(".kv-dash-detail dl")!.textContent).toContain("Role Developer");
    // Downloads build a file from the filtered responses.
    const created: Blob[] = [];
    URL.createObjectURL = ((b: Blob) => (created.push(b), "blob:x")) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => {};
    [...target.querySelectorAll<HTMLButtonElement>(".kv-dash-exports button")].find((b) => b.textContent === "CSV")!.click();
    expect(await created[0]!.text()).toContain("Developer");
    [...target.querySelectorAll<HTMLButtonElement>(".kv-dash-exports button")].find((b) => b.textContent === "Excel")!.click();
    expect(created[1]!.type).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const { unmount } = await import("svelte");
    unmount(view);
  });
});

describe("analysis view (M59)", () => {
  it("cross-tabulates two questions and shows the funnel and time spent", async () => {
    const storage = memoryStorage();
    const saved = await storage.saveSurvey(survey as never);
    for (let i = 0; i < 6; i++) await storage.saveResponse(saved.id, { answers: { nps: i % 2 ? 5 : 1, role: i % 2 ? "dev" : "pm" }, meta: { timings: { p: 10 + i } } });
    const target = document.createElement("div");
    mountDashboard(target, { storage, surveyId: saved.id });
    await settle();
    [...target.querySelectorAll("button")].find((b) => b.textContent === "Analysis")!.click();
    await settle();
    expect(target.querySelector(".kv-dash-funnel")?.textContent).toContain("6 reached");
    expect(target.querySelector(".kv-dash-timing")?.textContent).toContain("Page");
    const pick = (label: string, value: string) => {
      const select = target.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    pick("Rows", "role");
    pick("Columns", "nps");
    await settle();
    expect(target.querySelector(".kv-dash-base")?.textContent).toContain("Base: 6");
    expect(target.querySelector(".kv-dash-chi")?.textContent).toContain("Chi-square");
  });
});

describe("shared reports (M61)", () => {
  it("creates a link from the current view and revokes it", async () => {
    const storage = memoryStorage();
    const saved = await storage.saveSurvey(survey as never);
    await storage.saveResponse(saved.id, { answers: { nps: 4, role: "dev" } });
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const list: { id: string; name: string; expiresAt: null; createdAt: string; revokedAt: string | null }[] = [];
    const fetchMock = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      const method = init.method ?? "GET";
      calls.push({ method, path, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (method === "POST") {
        list.push({ id: "r1", name: "Weekly", expiresAt: null, createdAt: "2026-01-01", revokedAt: null });
        return new Response(JSON.stringify({ id: "r1", token: "kvr_abc_def" }), { status: 201, headers: { "content-type": "application/json" } });
      }
      if (method === "DELETE") {
        list[0]!.revokedAt = "2026-01-02";
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ items: list }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const target = document.createElement("div");
    mountDashboard(target, { storage, surveyId: saved.id, api: { baseUrl: "http://k.test", fetch: fetchMock } });
    await settle();
    target.querySelector<HTMLButtonElement>(".kv-dash-share-open")!.click();
    await settle();
    const name = target.querySelector<HTMLInputElement>('input[aria-label="Report name"]')!;
    name.value = "Weekly";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    target.querySelector<HTMLButtonElement>(".kv-dash-share-create")!.click();
    await settle();
    expect(target.querySelector(".kv-dash-share-link")?.textContent).toContain("http://k.test/app#report=kvr_abc_def");
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe("/surveys/feedback/reports");
    expect(post.body).toMatchObject({ name: "Weekly", config: { status: "complete", funnel: true, timing: true } });
    target.querySelector<HTMLButtonElement>(".kv-dash-share-revoke")!.click();
    await settle();
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/surveys/feedback/reports/r1")).toBe(true);
    expect(target.querySelector(".kv-dash-share-item")?.textContent).toContain("(revoked)");
  });

  it("shows a report as counts and hides what is under the minimum", async () => {
    const report = {
      survey: { id: "s", title: "Poll" },
      minimum: 5,
      base: 9,
      suppressed: false,
      hiddenQuestions: 1,
      questions: [{ id: "team", title: "Team", type: "single-choice", answered: 9, counts: [{ value: "a", label: "A", count: 7 }, { value: "b", label: "B", count: null }] }],
      crossTabs: [{ row: "team", column: "mood", hidden: true }],
    };
    const fetchMock = (async (_url: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer kvr_x");
      return new Response(JSON.stringify(report), { status: 200 });
    }) as unknown as typeof fetch;
    const target = document.createElement("div");
    mountSharedReport(target, { baseUrl: "http://k.test", token: "kvr_x", fetch: fetchMock });
    await settle();
    expect(target.querySelector("h1")?.textContent).toBe("Poll");
    expect([...target.querySelectorAll(".kv-dash-num")].map((e) => e.textContent)).toEqual(["7", "hidden"]);
    expect(target.textContent).toContain("is not shown: too few responses");
    const bad = document.createElement("div");
    mountSharedReport(bad, { baseUrl: "http://k.test", token: "kvr_x", fetch: (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch });
    await settle();
    expect(bad.textContent).toContain("not valid any more");
  });
});

describe("quality flags (M79)", () => {
  it("offers to leave out flagged responses, and shows a response's flags", async () => {
    const storage = memoryStorage();
    const saved = await storage.saveSurvey(survey as never);
    await storage.saveResponse(saved.id, { answers: { nps: 4, role: "dev" } });
    await storage.saveResponse(saved.id, { answers: { nps: 1, role: "pm" }, meta: { quality: { flags: ["speeder"] } } });
    const target = document.createElement("div");
    mountDashboard(target, { storage, surveyId: saved.id });
    await settle();
    expect(target.textContent).toContain("2 responses");
    const toggle = target.querySelector<HTMLInputElement>(".kv-dash-leave-out")!;
    expect(target.querySelector(".kv-dash-toggle")!.textContent).toContain("Leave out 1 flagged response");
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(target.textContent).toContain("1 responses");
    expect(target.textContent).toContain("Developer");
    const pm = [...target.querySelectorAll(".kv-dash-bar-row")].find((r) => r.textContent?.includes("PM"))!;
    expect(pm.querySelector(".kv-dash-num")!.textContent).toBe("0");
  });
});

describe("statistical exports (M62)", () => {
  it("downloads SPSS, Stata and R files of the shown responses", async () => {
    const storage = memoryStorage();
    const saved = await storage.saveSurvey(survey as never);
    await storage.saveResponse(saved.id, { answers: { nps: 4, role: "dev" } });
    const downloads: string[] = [];
    const original = URL.createObjectURL;
    URL.createObjectURL = ((blob: Blob) => (downloads.push(`${blob.size > 0}`), "blob:x")) as typeof URL.createObjectURL;
    const names: string[] = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      names.push(this.download);
    };
    try {
      const target = document.createElement("div");
      mountDashboard(target, { storage, surveyId: saved.id });
      await settle();
      for (const cls of [".kv-dash-export-sav", ".kv-dash-export-dta", ".kv-dash-export-r"]) target.querySelector<HTMLButtonElement>(cls)!.click();
      expect(names).toEqual(["feedback.sav", "feedback.dta", "feedback.csv", "feedback.R"]);
      expect(downloads.every((d) => d === "true")).toBe(true);
    } finally {
      URL.createObjectURL = original;
      HTMLAnchorElement.prototype.click = click;
    }
  });
});

describe("open text analysis (M60)", () => {
  const textSurvey: SurveyInput = {
    schemaVersion: 1,
    id: "talk",
    title: "Talk",
    pages: [{ id: "p", elements: [{ id: "why", type: "comment", title: "Why" }, { id: "email", type: "text", title: "Email", pii: true }] }],
  };

  it("shows the most used words and phrases, and runs the host's analysis on request", async () => {
    const storage = memoryStorage();
    const saved = await storage.saveSurvey(textSurvey as never);
    for (const why of ["Great support team", "Great support", "Slow delivery"]) await storage.saveResponse(saved.id, { answers: { why, email: "a@b.io" } });
    const seen: string[][] = [];
    const analyzeText = async (texts: string[]) => (seen.push(texts), { sentiment: { positive: 2, neutral: 0, negative: 1 }, topics: [{ label: "support", count: 2 }] });
    const target = document.createElement("div");
    mountDashboard(target, { storage, surveyId: saved.id, analyzeText });
    await settle();
    [...target.querySelectorAll("button")].find((b) => b.textContent === "Analysis")!.click();
    await settle();
    expect([...target.querySelectorAll(".kv-dash-word")].map((e) => e.textContent).slice(0, 2)).toEqual(["great (2)", "support (2)"]);
    expect([...target.querySelectorAll(".kv-dash-phrase")].map((e) => e.textContent)).toEqual(["great support (2)"]);
    // The personal-data question is not offered.
    expect([...target.querySelectorAll('select[aria-label="Text question"] option')].map((o) => o.textContent)).toEqual(["Why"]);
    target.querySelector<HTMLButtonElement>(".kv-dash-analyse")!.click();
    await settle();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(3);
    expect(target.querySelector(".kv-dash-sentiment")!.textContent).toBe("Positive 2, neutral 0, negative 1");
    expect(target.querySelector(".kv-dash-topics")!.textContent).toContain("support (2)");
  });
});
