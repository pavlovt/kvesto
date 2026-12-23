import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, createSqliteDb, drizzleRepository, openAccess } from "../src/index.js";

afterEach(() => vi.restoreAllMocks());

describe("timers", () => {
  it("never waits longer than a timer can: Node would run it every millisecond", () => {
    const timers = vi.spyOn(globalThis, "setInterval");
    const month = 720 * 3600;
    createApp({ repository: drizzleRepository(createSqliteDb(":memory:")), authorize: openAccess, purgeEverySeconds: month, uploads: { sweepEverySeconds: month }, webhooks: { pollEverySeconds: month } });
    const delays = timers.mock.calls.map((call) => call[1]);
    for (const timer of timers.mock.results) clearInterval(timer.value as ReturnType<typeof setInterval>);
    // The webhook poll, the purge and the upload sweep.
    expect(delays).toEqual([2_147_483_647, 2_147_483_647, 2_147_483_647]);
  });
});
