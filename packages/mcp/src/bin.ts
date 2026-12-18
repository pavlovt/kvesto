#!/usr/bin/env node
// `kvesto-mcp`: the MCP server over stdio. Messages are one JSON object per line; logs go to stderr only.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createMcpServer } from "./index.js";

const url = process.env.KVESTO_URL;
const token = process.env.KVESTO_TOKEN;
if (process.argv.includes("--help") || !url || !token) {
  console.error(
    "kvesto-mcp: a Model Context Protocol server for Kvesto, over stdio.\n\n" +
      "Set KVESTO_URL (the server's address) and KVESTO_TOKEN (a scoped API token).\n" +
      "A viewer token reads only; an editor token can also create, edit and publish surveys.\n" +
      "Pass --read-only (or set KVESTO_MCP_READ_ONLY=1) to leave out the tools that create, update or publish.",
  );
  process.exit(process.argv.includes("--help") ? 0 : 2);
}

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const readOnly = process.argv.includes("--read-only") || process.env.KVESTO_MCP_READ_ONLY === "1";
const server = createMcpServer({ url, token, version, readOnly });
const pending = new Set<Promise<void>>();

createInterface({ input: process.stdin, crlfDelay: Infinity })
  .on("line", (line) => {
    const job = server
      .handleLine(line)
      .then((out) => {
        if (out) process.stdout.write(`${out}\n`);
      })
      .catch((e: unknown) => console.error("kvesto-mcp:", e))
      .finally(() => pending.delete(job));
    pending.add(job);
  })
  .on("close", () => {
    void Promise.all(pending).then(() => process.exit(0));
  });
