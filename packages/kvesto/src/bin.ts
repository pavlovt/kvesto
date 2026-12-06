#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { run } from "./cli.js";

const code = await run(process.argv.slice(2), {
  readFile: (path) => readFileSync(path, "utf8"),
  writeFile: (path, data) => writeFileSync(path, data),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  async serve() {
    // The server is optional: a variable specifier keeps bundlers and the type checker from needing it.
    const name = "@kvesto/server/serve";
    try {
      await import(name);
    } catch (e) {
      if ((e as { code?: string }).code === "ERR_MODULE_NOT_FOUND" && String((e as Error).message).includes("@kvesto/server")) {
        throw new Error("`kvesto serve` needs the server: npm install @kvesto/server");
      }
      throw e;
    }
  },
});
// `serve` keeps the process alive on its own; the other commands end here.
if (process.argv[2] !== "serve" || code !== 0) process.exitCode = code;
