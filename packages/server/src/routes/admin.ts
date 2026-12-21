import type { OpenAPIHono } from "@hono/zod-openapi";
import { ROLE_ACTIONS, beyondCallingToken, newToken, tokenOf, type TokenStore } from "../tokens.js";
import { roleOf, userOf, workspaceOf } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** The audit log and API tokens. */
export function registerAdmin(app: OpenAPIHono, ctx: AppContext): void {
  const { repo, auditStore } = ctx;
  app.openapi(routes.capabilities, (c) =>
    c.json({ challenge: Boolean(ctx.options.verifyChallenge), mail: Boolean(ctx.options.sendMail), messages: Boolean(ctx.options.sendMessage ?? ctx.options.sendMail) }, 200),
  );
  const NO_AUDIT = { error: "This repository has no audit log" };
  app.openapi(routes.listAudit, async (c) => {
    if (!auditStore) return c.json(NO_AUDIT, 501);
    const { limit, ...filter } = c.req.valid("query");
    const items = await auditStore.listAudit({ ...filter, limit });
    return c.json({ items, ...(items.length === limit ? { nextAfter: items.at(-1)!.seq } : {}) }, 200);
  });
  app.openapi(routes.exportAudit, async (c) => {
    if (!auditStore) return c.json(NO_AUDIT, 501);
    const filter = c.req.valid("query");
    const cols = ["seq", "at", "actor", "action", "method", "path", "surveyId", "status", "ip", "requestId", "hash"] as const;
    const cell = (v: unknown) => {
      const s = v === null || v === undefined ? "" : String(v);
      // Defuse spreadsheet formulas, then quote.
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const encoder = new TextEncoder();
    let after = 0;
    let started = false;
    // Sent as a stream, a page of the log at a time, as the responses export is (audit G3, M93).
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!started) {
          started = true;
          controller.enqueue(encoder.encode(`${cols.join(",")}\r\n`));
        }
        const page = await auditStore.listAudit({ ...filter, after, limit: 1000 });
        controller.enqueue(encoder.encode(page.map((e) => `${cols.map((k) => cell(e[k])).join(",")}\r\n`).join("")));
        if (page.length < 1000) return controller.close();
        after = page.at(-1)!.seq;
      },
    });
    return c.body(body, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="audit.csv"' });
  });

  // ── API tokens, when the repository stores them (the Drizzle one does) ──
  const tokenStore = "createToken" in repo ? (repo as unknown as TokenStore) : null;
  const NO_TOKENS = { error: "This repository doesn't store tokens" };
  app.openapi(routes.createToken, async (c) => {
    if (!tokenStore) return c.json(NO_TOKENS, 501);
    const { name, role, actions, surveyIds, expiresInDays } = c.req.valid("json");
    const caller = tokenOf(c);
    const days = expiresInDays ?? 90;
    let expiresAt = days ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
    // Unasked, a token made with a token gets the default lifetime or what is left of the caller's, whichever is shorter.
    if (expiresInDays === undefined && caller?.expiresAt && expiresAt && Date.parse(caller.expiresAt) < Date.parse(expiresAt)) expiresAt = caller.expiresAt;
    // A token never does more than the person who makes it (their role in the workspace), and belongs to them.
    const mine = roleOf(c);
    const wanted = actions ?? ROLE_ACTIONS[role ?? "viewer"];
    if (mine && wanted.some((a) => !ROLE_ACTIONS[mine].includes(a))) return c.json({ error: "A token can't do more than your own role" }, 403);
    // Nor more than the token that makes it: no more actions or surveys, and no longer life (audit S6a).
    const beyond = caller ? beyondCallingToken(caller, { actions: wanted, surveyIds, expiresAt }) : null;
    if (beyond) return c.json({ error: beyond }, 403);
    // A site-level token (outside any workspace) keeps its maker too, so it ends with their role (audit S6b); only a
    // token made with an admin key has none.
    const owner = userOf(c);
    const inWorkspace = workspaceOf(c);
    const { token, record } = newToken({ name, role, actions, surveyIds, expiresAt, ...(owner ? { userId: owner.id, workspaceId: inWorkspace ?? null } : {}) });
    await tokenStore.createToken(record);
    const { hash: _h, ...shown } = record;
    return c.json({ ...shown, token }, 201);
  });
  app.openapi(routes.listTokens, async (c) => {
    if (!tokenStore) return c.json(NO_TOKENS, 501);
    return c.json({ items: await tokenStore.listTokens(workspaceOf(c)) }, 200);
  });
  app.openapi(routes.revokeToken, async (c) => {
    if (!tokenStore) return c.json(NO_TOKENS, 501);
    return (await tokenStore.revokeToken(c.req.valid("param").tokenId, new Date().toISOString(), workspaceOf(c)))
      ? c.body(null, 204)
      : c.json({ error: "No such token" }, 404);
  });
}
