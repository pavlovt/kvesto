import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const t = (f: string) => fileURLToPath(new URL(`../templates/${f}`, import.meta.url));

describe("library serve.mjs", () => {
  it("serves / and index files, stays inside public/, survives bad escapes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "serve-"));
    mkdirSync(join(dir, "public"));
    writeFileSync(join(dir, "public", "index.html"), "home");
    writeFileSync(join(dir, "secret.txt"), "secret");
    const port = 18000 + Math.floor(Math.random() * 1000);
    const child = spawn(process.execPath, [t("library/scripts/serve.mjs")], { cwd: dir, env: { ...process.env, PORT: String(port) } });
    try {
      await new Promise((ok) => child.stdout.once("data", ok));
      const get = async (p: string) => {
        const r = await fetch(`http://127.0.0.1:${port}${p}`);
        return [r.status, await r.text()] as const;
      };
      expect(await get("/")).toEqual([200, "home"]);
      expect((await get("/..%5Csecret.txt"))[0]).toBe(404);
      expect((await get("/..%2Fsecret.txt"))[0]).toBe(404);
      expect((await get("/%"))[0]).toBe(400);
      expect((await get("/"))[0]).toBe(200); // still alive after /%
      expect(readFileSync(t("library/scripts/serve.mjs"), "utf8")).toContain('"127.0.0.1"');
    } finally {
      const exited = new Promise((ok) => child.once("exit", ok));
      child.kill();
      await exited;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("other templates", () => {
  it("the Postgres compose file publishes the port on localhost only", () => {
    expect(readFileSync(t("features/postgres/docker-compose.yml"), "utf8")).toContain('"127.0.0.1:5432:5432"');
  });
  it("the admin page keeps the key in sessionStorage and never sends Bearer null", () => {
    const js = readFileSync(t("embed/src/admin.js"), "utf8");
    expect(js).not.toContain("localStorage.");
    expect(js).toContain("sessionStorage.setItem");
    expect(js).toMatch(/key \? \{ authorization/);
  });
});
