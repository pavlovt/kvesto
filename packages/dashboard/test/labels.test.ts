import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import { memoryStorage } from "@kvesto/core";
import { SurveyList, mountDashboard } from "../src/lib/index.js";
import { translate, translator } from "../src/lib/labels.js";
import { en, type DashboardLabels } from "../src/lib/locales/en.js";
import { de } from "../src/lib/locales/de.js";

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
async function open(labels?: Partial<DashboardLabels>) {
  const target = document.createElement("div");
  document.body.append(target);
  const dash = mountDashboard(target, { storage: memoryStorage(), ...(labels ? { labels } : {}) });
  await settle();
  return { target, dash };
}

describe("labels", () => {
  it("shows English without a labels prop", async () => {
    const { target, dash } = await open();
    expect(target.querySelector("h1")?.textContent).toBe("Surveys");
    expect(target.textContent).toContain("No surveys yet.");
    dash.destroy();
  });

  it("shows the texts of a labels object", async () => {
    const { target, dash } = await open(de);
    expect(target.querySelector("h1")?.textContent).toBe(de["dashboard.surveys"]);
    expect(target.textContent).toContain(de["surveys.empty"]);
    expect(target.textContent).not.toContain("No surveys yet.");
    dash.destroy();
  });

  it("falls back to English for a key the object lacks", async () => {
    const { "dashboard.surveys": _surveys, ...rest } = de;
    const { target, dash } = await open(rest);
    expect(target.querySelector("h1")?.textContent).toBe("Surveys");
    expect(target.textContent).toContain(de["surveys.empty"]);
    dash.destroy();
  });

  it("lets a component shown alone take its own labels", async () => {
    const target = document.createElement("div");
    document.body.append(target);
    const app = mount(SurveyList, { target, props: { storage: memoryStorage(), labels: de } });
    await settle();
    expect(target.textContent).toContain(de["surveys.empty"]);
    unmount(app);
    const again = document.createElement("div");
    document.body.append(again);
    const english = mount(SurveyList, { target: again, props: { storage: memoryStorage() } });
    await settle();
    expect(again.textContent).toContain("No surveys yet.");
    unmount(english);
  });

  it("has a German text for every English key, with the same placeholders", () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as (keyof DashboardLabels)[]) {
      expect(placeholders(de[key]), key).toEqual(placeholders(en[key]));
      expect(de[key].trim(), key).not.toBe("");
    }
  });

  it("fills placeholders and keeps unknown ones", () => {
    expect(translate("quota.progress", { name: "Cap", count: 3, limit: 5 })).toBe("Cap: 3 of 5");
    expect(translate("quota.progress", { name: "Cap" })).toBe("Cap: {count} of {limit}");
  });

  it("picks the plural form of the language", () => {
    expect(translate.plural("results.leaveOut", 1)).toBe("Leave out 1 flagged response");
    expect(translate.plural("results.leaveOut", 2)).toBe("Leave out 2 flagged responses");
    const german = translator(() => de);
    expect(german.plural("results.leaveOut", 1)).toBe(de["results.leaveOut_one"].replace("{n}", "1"));
    expect(german.plural("results.leaveOut", 2)).toBe(de["results.leaveOut_other"].replace("{n}", "2"));
    expect(translate.plural("results.count", 1, { count: 1 })).toBe("1 response");
    expect(translate.plural("results.count", 2, { count: 2 })).toBe("2 responses");
    // labels of a host from before the text had a form for one: its general form, not the English one
    expect(translator(() => ({ "results.count": "{count} отговора" })).plural("results.count", 1, { count: 1 })).toBe("1 отговора");
    expect(translator(() => ({ lang: "de" })).plural("results.leaveOut", 2)).toBe("Leave out 2 flagged responses");
  });
});
