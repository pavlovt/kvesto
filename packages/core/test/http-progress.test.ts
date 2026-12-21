import { describe, expect, it } from "vitest";
import { httpStorage } from "../src/index.js";

describe("httpStorage.loadProgress", () => {
  it("returns the meta of the saved response, so a resumed respondent keeps the seed", async () => {
    const fetch = (async () =>
      new Response(
        JSON.stringify({ id: "r", surveyId: "s", answers: { a: 1 }, meta: { seed: "abcd1234", progress: { pageIndex: 2, stepId: null } } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof globalThis.fetch;
    const draft = await httpStorage({ baseUrl: "https://api.test", fetch }).loadProgress!("s", "r.secret");
    expect(draft?.pageIndex).toBe(2);
    expect(draft?.meta?.seed).toBe("abcd1234");
  });
});
