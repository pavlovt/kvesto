import { describe, expect, it } from "vitest";
import type { Context } from "hono";
import { anyAuthorize, type Authorize } from "../src/index.js";

const c = {} as Context;
const request = { action: "survey:delete" as const };
const signIn: Authorize = () => Response.json({ error: "Please sign in" }, { status: 401 });
const forbidden: Authorize = () => Response.json({ error: "This token may not survey:delete" }, { status: 403 });

describe("anyAuthorize", () => {
  it("allows a request one of the checks allows", async () => {
    expect(await anyAuthorize(signIn, () => true)(c, request)).toBe(true);
  });

  it("sends the 403 of the check that knew who asked, not another check's 401", async () => {
    const verdict = (await anyAuthorize(signIn, forbidden)(c, request)) as Response;
    expect(verdict.status).toBe(403);
    expect(((await verdict.json()) as { error: string }).error).toMatch(/may not/);
    expect(((await anyAuthorize(forbidden, signIn)(c, request)) as Response).status).toBe(403);
  });

  it("sends the first refusal when none is a 403", async () => {
    expect(((await anyAuthorize(signIn, signIn)(c, request)) as Response).status).toBe(401);
    expect(await anyAuthorize(() => false, signIn)(c, request)).toBe(false);
    expect(await anyAuthorize()(c, request)).toBe(false);
  });
});
