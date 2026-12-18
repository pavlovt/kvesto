/**
 * Live co-editing (M67): keeps a SurveyDocument in step with other editors through a SyncAdapter.
 *
 * Every local edit (a command, undo or redo) is sent as the operations it made. The server puts every editor's
 * changes in one order and echoes them to all; each editor applies them in that order to its confirmed copy (`base`)
 * and shows that copy with its own changes that aren't confirmed yet replayed on top. So all editors end with the
 * same survey once every change has arrived.
 *
 * One change is on its way at a time: the edits made meanwhile are sent together as the next change once the server
 * stored the one before (a POST that overtook an earlier one would otherwise be stored first). An adapter whose `send`
 * returns nothing (no promise) is taken to keep its changes in order itself, and gets each change at once. Edits that
 * wait are kept short: an edit to the fields its predecessor edited becomes part of it (typing is one operation, not
 * one per keystroke), and a change that would hold more than `MAX_LIVE_OPS` operations, which the server refuses, is
 * followed by another. Only a single edit of more operations than that is still sent whole.
 *
 * Undo history stays local: undo and redo only revert or repeat this editor's own commands, sent as the difference
 * they make, so they don't wipe other editors' changes.
 */
import { applyOps, diffSurvey, MAX_LIVE_OPS, type LiveChange, type SequencedChange, type SurveyInput, type SurveyOp, type SyncAdapter } from "@kvesto/core";
import type { SurveyDocument } from "./document.js";

/**
 * "live" while changes reach the server; "reconnecting" while a change can't (it is kept and sent again);
 * "out-of-sync" once the server said this editor fell behind: collaboration has stopped.
 */
export type LiveStatus = "live" | "reconnecting" | "out-of-sync";

export interface CollaborateOptions {
  /** Names this editor session in its changes. Default: a random id. */
  clientId?: string;
  /**
   * The editor fell too far behind the server (or the server restarted). Collaboration stops here: later edits stay
   * local. Reload the survey (e.g. with `loadDraft`) and call `collaborate` again with a fresh adapter.
   */
  onReset?: () => void;
  /** The connection's state changed (see `LiveStatus`). */
  onStatus?: (status: LiveStatus) => void;
  /** The server refused a change (a 4xx such as 422): it was dropped, and the editor shows what everyone else has. */
  onRefused?: (error: unknown) => void;
}

function randomId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  return c?.randomUUID ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Add an edit's operations to those waiting. One that sets fields of the page or element the last operation set
 * fields of, or the survey field it set, is merged into it: the result is the same and the order is kept.
 */
function addOps(ops: SurveyOp[], more: SurveyOp[]): void {
  for (const op of more) {
    const last = ops.at(-1);
    if (last?.op === "survey" && op.op === "survey" && last.key === op.key) ops[ops.length - 1] = op;
    else if (last && (op.op === "element" || op.op === "page") && last.op === op.op && last.id === op.id) {
      const props = { ...last.props, ...op.props };
      for (const k of op.unset ?? []) delete props[k];
      const unset = [...new Set([...(last.unset ?? []).filter((k) => !(k in op.props)), ...(op.unset ?? [])])];
      ops[ops.length - 1] = { op: op.op, id: op.id, props, ...(unset.length ? { unset } : {}) };
    } else ops.push(op);
  }
}

/** A refusal is final; anything else (no network, a 5xx, a timeout, too many requests) is worth sending again. */
function refused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/** Share a document's edits through `adapter` and show everyone else's. Returns a function that stops. */
export function collaborate(doc: SurveyDocument, adapter: SyncAdapter, options: CollaborateOptions = {}): () => void {
  const clientId = options.clientId ?? randomId();
  let base: SurveyInput = doc.survey;
  /** Our changes the server hasn't echoed yet, oldest first. */
  let pending: LiveChange[] = [];
  /** The change on its way to the server, and those waiting for it (the last of `pending`): the newest collects the edits made meanwhile. */
  let sending: LiveChange | null = null;
  const waiting: LiveChange[] = [];
  let counter = 0;
  let stopped = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let status: LiveStatus = "live";

  const setStatus = (next: LiveStatus) => {
    if (next === status) return;
    status = next;
    options.onStatus?.(next);
  };
  const show = () => doc.receive(pending.reduce((s, c) => applyOps(s, c.ops), base));

  const attempt = (change: LiveChange) => {
    if (stopped) return;
    let result: void | Promise<unknown>;
    try {
      result = adapter.send(change);
    } catch (e) {
      result = Promise.reject(e);
    }
    if (!result || typeof (result as Promise<unknown>).then !== "function") return sent(change);
    (result as Promise<unknown>).then(
      () => sent(change),
      (error: unknown) => {
        if (stopped || sending !== change) return;
        if (refused(error)) {
          // A change the server refused never comes back: drop it, so the editor shows what everyone else has.
          pending = pending.filter((c) => c !== change);
          sending = null;
          show();
          options.onRefused?.(error);
          return pump();
        }
        setStatus("reconnecting");
        const wait = Math.min(30_000, 1_000 * 2 ** failures++);
        retry = setTimeout(() => attempt(change), wait);
      },
    );
  };
  const sent = (change: LiveChange) => {
    if (stopped || sending !== change) return;
    sending = null;
    failures = 0;
    setStatus("live");
    pump();
  };
  const pump = () => {
    if (stopped || sending || !waiting.length) return;
    sending = waiting.shift()!;
    attempt(sending);
  };

  const stopEdits = doc.onEdit((before, after) => {
    const ops = diffSurvey(before, after);
    if (!ops.length) return;
    // An edit of more operations than a change may hold goes in several, in order.
    for (let i = 0; i < ops.length; i += MAX_LIVE_OPS) {
      const part = ops.slice(i, i + MAX_LIVE_OPS);
      let last = waiting.at(-1);
      if (!last || last.ops.length + part.length > MAX_LIVE_OPS) {
        last = { clientId, changeId: `${++counter}`, ops: [] };
        waiting.push(last);
        pending.push(last);
      }
      addOps(last.ops, part);
    }
    pump();
  });

  const stop = () => {
    stopped = true;
    clearTimeout(retry);
    stopEdits();
    stopChanges?.();
  };

  let stopChanges: (() => void) | undefined;
  stopChanges = adapter.subscribe(
    (change: SequencedChange) => {
      if (stopped) return;
      base = applyOps(base, change.ops);
      const mine = change.clientId === clientId ? pending.findIndex((c) => c.changeId === change.changeId) : -1;
      if (mine >= 0) pending.splice(mine, 1);
      // The oldest of our own changes coming back changes nothing on screen.
      if (mine === 0) return;
      show();
    },
    () => {
      // Everything after this point would apply to a survey the server no longer has: stop, keep edits local.
      if (stopped) return;
      stop();
      setStatus("out-of-sync");
      options.onReset?.();
    },
    (up: boolean) => {
      // The stream dropped, or is back; a change still waiting for the server keeps the status "reconnecting".
      if (stopped || status === "out-of-sync") return;
      setStatus(up && !sending ? "live" : "reconnecting");
    },
  );
  if (stopped) stopChanges();

  return stop;
}
