/**
 * Live co-editing (M67): per survey, the order of the editors' changes and the last few of them, for
 * `POST /surveys/{id}/live` and its event stream. The state is kept in this process only: with several server
 * instances, send every request about one survey to the same instance (sticky sessions).
 *
 * Each channel has a random epoch, so a seq from before a restart (or before an idle channel was forgotten) is never
 * taken for one of this channel's: clients name where they are as `<epoch>:<seq>`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { LiveChange, SequencedChange, SurveyOp } from "@kvesto/core";

/** Where a client is: the channel's epoch (missing for a client that has none yet) and the last seq it has. */
export interface LivePosition {
  epoch?: string;
  seq: number;
}

/** `<epoch>:<seq>`, or a bare `<seq>`; undefined for anything else. */
export function parseLivePosition(value: string | undefined | null): LivePosition | undefined {
  const m = value ? /^(?:([A-Za-z0-9_-]{1,64}):)?(\d{1,15})$/.exec(value) : null;
  if (!m) return undefined;
  return m[1] === undefined ? { seq: Number(m[2]) } : { epoch: m[1], seq: Number(m[2]) };
}

/** The `clientId` of the changes the server makes itself (a saved survey, a rollback). */
export const SERVER_CLIENT_ID = "kvesto-server";

interface Channel {
  epoch: string;
  seq: number;
  /** The last changes, oldest first. */
  changes: SequencedChange[];
  /** `clientId` + `changeId` → seq, so a retried change is not applied twice. */
  seen: Map<string, number>;
  listeners: Set<(change: SequencedChange) => void>;
  /** Ends each listener's stream (see `close`). */
  closers: Set<() => void>;
  /** Changes are applied one at a time, in seq order. */
  queue: Promise<unknown>;
  touched: number;
}

/** A channel nobody listens to is forgotten after this long without changes. */
const IDLE_MS = 60 * 60 * 1000;

export function liveHub(options: { buffer?: number } = {}) {
  const size = options.buffer ?? 500;
  const channels = new Map<string, Channel>();
  let swept = Date.now();
  const channel = (surveyId: string): Channel => {
    const now = Date.now();
    if (now - swept > 60_000) {
      swept = now;
      for (const [id, ch] of channels) if (!ch.listeners.size && now - ch.touched > IDLE_MS) channels.delete(id);
    }
    let ch = channels.get(surveyId);
    if (!ch) channels.set(surveyId, (ch = { epoch: randomBytes(6).toString("base64url"), seq: 0, changes: [], seen: new Map(), listeners: new Set(), closers: new Set(), queue: Promise.resolve(), touched: now }));
    ch.touched = now;
    return ch;
  };

  /** Give a stored change its seq, keep it and send it to every listener. */
  const sequence = (ch: Channel, change: LiveChange): SequencedChange => {
    const sequenced: SequencedChange = { clientId: change.clientId, changeId: change.changeId, ops: change.ops, seq: ++ch.seq };
    ch.changes.push(sequenced);
    if (ch.changes.length > size) ch.changes.shift();
    ch.seen.set(`${change.clientId}\u0000${change.changeId}`, sequenced.seq);
    if (ch.seen.size > size * 4) ch.seen.delete(ch.seen.keys().next().value!);
    for (const listener of ch.listeners) listener(sequenced);
    return sequenced;
  };

  return {
    /**
     * Sequence a change: `apply` stores it (after the changes before it) and returns null, or returns why it was
     * refused, and then the change gets no seq. A change already sequenced returns its seq again without `apply`.
     */
    submit<R>(surveyId: string, change: LiveChange, apply: () => Promise<R | null>): Promise<{ seq: number } | { refused: R }> {
      const ch = channel(surveyId);
      const key = `${change.clientId}\u0000${change.changeId}`;
      const run = ch.queue.then(async (): Promise<{ seq: number } | { refused: R }> => {
        const known = ch.seen.get(key);
        if (known !== undefined) return { seq: known };
        const refused = await apply();
        if (refused !== null) return { refused };
        return { seq: sequence(ch, change).seq };
      });
      ch.queue = run.catch(() => undefined);
      return run;
    },
    /**
     * Store a change made outside the live channel (a saved survey, a rollback) between the live changes: `apply` runs
     * after every change sequenced so far is stored and before the next one is, and returns its result with the
     * operations it made to the draft, which every listener then gets as a change of `SERVER_CLIENT_ID`.
     */
    write<T>(surveyId: string, apply: () => Promise<{ result: T; ops: SurveyOp[] }>): Promise<T> {
      const ch = channel(surveyId);
      const run = ch.queue.then(async () => {
        const { result, ops } = await apply();
        if (ops.length) sequence(ch, { clientId: SERVER_CLIENT_ID, changeId: randomUUID(), ops });
        return result;
      });
      ch.queue = run.catch(() => undefined);
      return run;
    },
    /**
     * Start listening: the kept changes after `since` (none when it is undefined), or `reset` with where the channel is
     * when changes after `since` are no longer kept, or `since` is not from this channel's epoch (from before a
     * restart; a bare seq above 0 counts as that too).
     */
    listen(surveyId: string, since: LivePosition | undefined, listener: (change: SequencedChange) => void, onClose?: () => void): { backlog: SequencedChange[]; reset?: number; epoch: string; stop: () => void } {
      const ch = channel(surveyId);
      ch.listeners.add(listener);
      if (onClose) ch.closers.add(onClose);
      const stop = () => {
        ch.listeners.delete(listener);
        if (onClose) ch.closers.delete(onClose);
      };
      const epoch = ch.epoch;
      if (since === undefined) return { backlog: [], epoch, stop };
      if (since.epoch === undefined ? since.seq > 0 : since.epoch !== epoch) return { backlog: [], reset: ch.seq, epoch, stop };
      if (since.seq === ch.seq) return { backlog: [], epoch, stop };
      const oldest = ch.changes[0]?.seq ?? ch.seq + 1;
      if (since.seq > ch.seq || since.seq < oldest - 1) return { backlog: [], reset: ch.seq, epoch, stop };
      return { backlog: ch.changes.filter((c) => c.seq > since.seq), epoch, stop };
    },
    /**
     * Run `load` between changes (after every change sequenced so far is stored, before the next one is), and give
     * what it returned with the seq of the last change it can see.
     */
    read<T>(surveyId: string, load: () => Promise<T>): Promise<{ value: T; seq: number; epoch: string }> {
      const ch = channel(surveyId);
      const run = ch.queue.then(async () => ({ value: await load(), seq: ch.seq, epoch: ch.epoch }));
      ch.queue = run.catch(() => undefined);
      return run;
    },
    /**
     * Tell every listener that its stream is over (its `onClose`), for a server that is shutting down: an event stream
     * never ends by itself, and an open one keeps the server from closing.
     */
    close(): void {
      for (const ch of channels.values()) for (const end of [...ch.closers]) end();
    },
    /** How many listeners a survey has now. */
    listening: (surveyId: string) => channels.get(surveyId)?.listeners.size ?? 0,
    /** The seq of the last change of a survey (0 before the first). */
    seqOf: (surveyId: string) => channels.get(surveyId)?.seq ?? 0,
    /** The epoch of a survey's channel (made when it is first used). */
    epochOf: (surveyId: string) => channel(surveyId).epoch,
  };
}

export type LiveHub = ReturnType<typeof liveHub>;
