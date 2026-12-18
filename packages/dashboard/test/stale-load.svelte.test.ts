import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it } from "vitest";
import { memoryStorage, type SurveyInput } from "@kvesto/core";
import { SurveyResults } from "../src/lib/index.js";

const survey = (id: string, title: string): SurveyInput => ({
  schemaVersion: 1,
  id,
  title,
  pages: [{ id: "p", elements: [{ id: "q", type: "text", title: "Q" }] }],
});

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};

describe("SurveyResults", () => {
  it("shows the survey asked for last, also when an earlier one arrives after it", async () => {
    const memory = memoryStorage();
    await memory.saveSurvey(survey("slow", "Slow survey") as never);
    await memory.saveSurvey(survey("fast", "Fast survey") as never);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const storage = {
      ...memory,
      listResponses: async (id: string) => {
        if (id === "slow") await held;
        return memory.listResponses!(id);
      },
    };

    const target = document.createElement("div");
    const props = $state({ storage, surveyId: "slow" });
    const view = mount(SurveyResults, { target, props });
    await settle();
    props.surveyId = "fast";
    await settle();
    expect(target.textContent).toContain("Fast survey");

    release();
    await settle();
    expect(target.textContent).toContain("Fast survey");
    expect(target.textContent).not.toContain("Slow survey");
    unmount(view);
  });
});
