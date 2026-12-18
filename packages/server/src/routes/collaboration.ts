import type { OpenAPIHono } from "@hono/zod-openapi";
import { applyOps, surveyLimitIssues, SurveySchema, type LiveChange, type SequencedChange } from "@kvesto/core";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { parseLivePosition } from "../live.js";
import { roleOf, userOf } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** Event streams one survey may have at a time, and changes one of them may have waiting to be sent. */
const LIVE_MAX_STREAMS = 100;
const LIVE_MAX_WAITING = 1000;

/** Comments on elements and live co-editing. */
export function registerCollaboration(app: OpenAPIHono, ctx: AppContext): void {
  const { options, repo, live, authorize, guard, missingFunctions } = ctx;
  // ── Comments on elements (M67): for editors, like drafts (survey:read is public, for respondents). Changing the text
  // or deleting is for the author or a workspace owner (a request with no user, such as an admin key's, may too). ──
  guard("GET", "/surveys/:id/comments", "survey:write");
  guard("POST", "/surveys/:id/comments", "survey:write");
  guard("PATCH", "/surveys/:id/comments/:commentId", "survey:write");
  guard("DELETE", "/surveys/:id/comments/:commentId", "survey:write");
  const NO_COMMENTS = { error: "This repository doesn't store comments" };
  const mayChangeComment = (c: Context, comment: { authorId: string | null }) => {
    const user = userOf(c);
    return !user || comment.authorId === user.id || roleOf(c) === "owner";
  };
  app.openapi(routes.listComments, async (c) => {
    if (!repo.listComments) return c.json(NO_COMMENTS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json({ comments: await repo.listComments(id) }, 200);
  });
  app.openapi(routes.addComment, async (c) => {
    if (!repo.addComment || !repo.getComment) return c.json(NO_COMMENTS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const body = c.req.valid("json");
    if (body.parentId && !(await repo.getComment(id, body.parentId))) {
      return c.json({ error: "Invalid comment", issues: [{ path: ["parentId"], message: `No comment "${body.parentId}"` }] }, 400);
    }
    const user = userOf(c);
    const comment = await repo.addComment(id, body, user ? { id: user.id, name: user.name ?? user.email } : undefined);
    return c.json(comment, 201);
  });
  app.openapi(routes.updateComment, async (c) => {
    if (!repo.updateComment || !repo.getComment) return c.json(NO_COMMENTS, 501);
    const { id, commentId } = c.req.valid("param");
    const found = await repo.getComment(id, commentId);
    if (!found) return c.json({ error: "No such comment" }, 404);
    const patch = c.req.valid("json");
    if (patch.text !== undefined && patch.text !== found.text && !mayChangeComment(c, found)) return c.json({ error: "Only the author can change a comment's text" }, 403);
    return c.json(await repo.updateComment(id, commentId, patch), 200);
  });
  app.openapi(routes.deleteComment, async (c) => {
    if (!repo.removeComment || !repo.getComment) return c.json(NO_COMMENTS, 501);
    const { id, commentId } = c.req.valid("param");
    const found = await repo.getComment(id, commentId);
    if (!found) return c.json({ error: "No such comment" }, 404);
    if (!mayChangeComment(c, found)) return c.json({ error: "Only the author can delete a comment" }, 403);
    await repo.removeComment(id, commentId);
    return c.body(null, 204);
  });

  // ── Live co-editing (M67): changes in one order per survey, kept in this process (see `liveHub`) ──
  guard("POST", "/surveys/:id/live", "survey:write");
  // The stream shows the draft as it is edited: for editors too.
  guard("GET", "/surveys/:id/live", "survey:write");
  app.openapi(routes.sendLiveChange, async (c) => {
    const { id } = c.req.valid("param");
    const change = c.req.valid("json") as LiveChange;
    const result = await live.submit(id, change, async () => {
      const current = await (repo.loadDraft ?? repo.loadSurvey)(id);
      if (!current) return { status: 404 as const, body: { error: "Survey not found" } };
      const next = applyOps(current, change.ops);
      const invalid = (issues: { path: (string | number)[]; message: string }[]) => ({ status: 422 as const, body: { error: "The survey would not be valid after this change", issues } });
      const limits = surveyLimitIssues(next, options.limits?.survey);
      if (limits.length) return invalid(limits);
      const parsed = SurveySchema.safeParse(next);
      if (!parsed.success) return invalid(parsed.error.issues.map((i) => ({ path: i.path.filter((p): p is string | number => typeof p !== "symbol"), message: i.message })));
      if (parsed.data.id !== id) return invalid([{ path: ["id"], message: `Expected "${id}"` }]);
      const bad = missingFunctions(parsed.data);
      if (bad) return invalid(bad.issues);
      await repo.saveSurvey(parsed.data);
      return null;
    });
    if ("refused" in result) return c.json(result.refused.body as never, result.refused.status);
    return c.json(result, 200);
  });
  app.openapi(routes.liveChanges, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    // Every stream is a connection held open: far more than a survey has editors is a mistake or an attack.
    if (live.listening(id) >= LIVE_MAX_STREAMS) return c.json({ error: "Too many editors follow this survey; try again shortly" }, 429, { "retry-after": "30" });
    // A reconnecting EventSource names the last change it got (`<epoch>:<seq>`, the event id): it wins over `since`.
    const since = parseLivePosition(c.req.header("last-event-id")) ?? parseLivePosition(c.req.valid("query").since);
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      let chain: Promise<unknown> = Promise.resolve();
      let finish!: () => void;
      const closed = new Promise<void>((resolve) => (finish = resolve));
      // A reader too slow for the changes is cut off instead of having them pile up here: it reconnects and gets what
      // it missed, or a reset.
      let waiting = 0;
      const write = (send: () => Promise<unknown>) => {
        if (++waiting > LIVE_MAX_WAITING) return finish();
        chain = chain
          .then(send)
          .catch(() => finish())
          .finally(() => waiting--);
      };
      let epoch = "";
      const sendChange = (change: SequencedChange) => write(() => stream.writeSSE({ event: "change", data: JSON.stringify(change), id: `${epoch}:${change.seq}` }));
      const sub = live.listen(id, since, sendChange, () => finish());
      epoch = sub.epoch;
      if (sub.reset !== undefined) write(() => stream.writeSSE({ event: "reset", data: JSON.stringify({ seq: sub.reset, epoch }), id: `${epoch}:${sub.reset}` }));
      sub.backlog.forEach(sendChange);
      stream.onAbort(finish);
      c.req.raw.signal.addEventListener("abort", () => finish());
      // With each keep-alive the access is checked again: someone removed from the workspace, disabled or signed out
      // stops seeing the draft within that time, not when they close the tab.
      const heartbeat = setInterval(() => {
        write(() => stream.write(": keep-alive\n\n"));
        void Promise.resolve(authorize(c, { action: "survey:write", surveyId: id })).then(
          (verdict) => verdict !== true && finish(),
          () => finish(),
        );
      }, 25_000);
      await closed;
      clearInterval(heartbeat);
      sub.stop();
    }) as never;
  });
}
