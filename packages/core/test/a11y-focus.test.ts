// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createSurvey, migrateSurvey, renderSurvey } from "../src/index.js";

const abc = [{ value: "a", label: "Apple" }, { value: "b", label: "Banana" }];

describe("rating ends and error links (M93)", () => {
  it("exposes the rating's end labels to a screen reader", () => {
    const target = document.createElement("main");
    document.body.append(target);
    const survey = migrateSurvey({ schemaVersion: 1, id: "s", title: "S", pages: [{ id: "p", elements: [{ id: "r", type: "rating", title: "R", min: 1, max: 5, lowLabel: "Poor", highLabel: "Excellent" }] }] });
    renderSurvey(target, createSurvey({ survey }));
    const ends = target.querySelector(".kv-rating-ends")!;
    expect(ends.getAttribute("aria-hidden")).toBeNull();
    const group = target.querySelector(".kv-rating")!;
    const ref = group.getAttribute("aria-describedby")!;
    expect(ref).toBeTruthy();
    expect(target.ownerDocument.getElementById(ref)!.textContent).toContain("Excellent");
    target.remove();
  });

  it("an error link focuses the first control of ranking, hotspot, location and signature questions", () => {
    const target = document.createElement("main");
    document.body.append(target);
    const survey = migrateSurvey({
      schemaVersion: 1, id: "s", title: "S",
      pages: [{ id: "p", elements: [
        { id: "rank", type: "ranking", title: "Rank", required: true, choices: abc },
        { id: "spot", type: "hotspot", title: "Spot", required: true, image: "/plan.png", alt: "A plan", regions: [{ shape: "rect", value: "r", label: "Room", x: 10, y: 10, width: 20, height: 20 }] },
        { id: "loc", type: "location", title: "Where", required: true },
        { id: "sig", type: "signature", title: "Sign", required: true },
      ] }],
    });
    renderSurvey(target, createSurvey({ survey }));
    target.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    const links = [...target.querySelectorAll<HTMLAnchorElement>(".kv-error-summary a")];
    expect(links).toHaveLength(4);
    for (const link of links) {
      const box = target.querySelector<HTMLElement>(`[data-key="${link.textContent!.startsWith("Rank") ? "rank" : link.textContent!.startsWith("Spot") ? "spot" : link.textContent!.startsWith("Where") ? "loc" : "sig"}"]`)!;
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      expect([box.getAttribute("data-key"), box.contains(document.activeElement) && document.activeElement !== box, box.innerHTML.slice(0,400)]).toMatchObject([expect.anything(), true, expect.anything()]);
      const id = link.getAttribute("href")!.slice(1);
      expect(id).not.toBe("");
      expect(document.getElementById(id)).toBeTruthy();
    }
    target.remove();
  });
});
