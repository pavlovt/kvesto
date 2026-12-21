/**
 * In-app targeting for Kvesto (M57). The host app tells `track`, `page` and `identify` what happens; the survey is
 * shown when a trigger in its `settings.targeting` matches, and the sample, frequency and waiting rules allow it.
 * Rules live in the surveys you pass in, or on a Kvesto server (`remote`), which evaluates them with `POST /targeting`.
 */
import {
  canShow,
  inSample,
  matchesAnyTrigger,
  mountSurvey,
  type CompletionResult,
  type CreateSurveyOptions,
  type RenderOptions,
  type ShowHistory,
  type Survey,
  type TargetingContext,
} from "@kvesto/core";

export type InterceptShowContext = {
  survey: Survey;
  /** Call when the respondent finished. */
  complete(): void;
  /** Call when the respondent closed it without finishing. */
  dismiss(): void;
  /** Call when the respondent chose "don't show again" (only offered when the survey's `allowNeverAgain` is set). */
  neverAgain(): void;
};

export type InterceptOptions = {
  /** Surveys with `settings.targeting`, evaluated in the browser. */
  surveys?: Survey[];
  /** Surveys kept on a Kvesto server: it decides which match, and the survey is loaded when it is to be shown. */
  remote?: { baseUrl: string; surveyIds: string[]; fetch?: typeof fetch; headers?: Record<string, string> };
  /** Who the user is. Without one the browser gets an id of its own, kept in `storage`. `identify` changes it. */
  user?: string;
  /** The user's segments. `identify` changes them. */
  segments?: string[];
  /** Where the show history is kept (key `kvesto-intercept:<user>`). Default `localStorage`. */
  storage?: Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;
  /** Wait this many days after any survey was shown before showing another, unless a survey's `overrideGlobalWait` is set. */
  globalWaitDays?: number;
  /** Options for the survey that is shown (storage, onComplete, locale, theme…). */
  surveyOptions?: (survey: Survey) => CreateSurveyOptions & RenderOptions;
  /** Show the survey yourself. Return a function that removes it. The default is a `<dialog>`. */
  show?: (ctx: InterceptShowContext) => (() => void) | void;
  /** The default dialog's own texts, for a page that isn't in English (the survey inside has its own locale). */
  dialogLabels?: { close?: string; neverAgain?: string };
  /** Where the default dialog goes. Default `document.body`. */
  container?: HTMLElement;
  now?: () => number;
};

export type Intercept = {
  /** The host app did something. Resolves once the surveys have been evaluated (a survey with a delay shows later). */
  track(event: string): Promise<void>;
  /** The page changed. `url` defaults to `location.href`. */
  page(url?: string): Promise<void>;
  /** The user signed in or their segments changed. */
  identify(user: string, segments?: string[]): Promise<void>;
  /**
   * Erase what was stored for the current user: which surveys were shown, when, and "don't show again" choices, plus
   * the browser's own id when there is no `user`. Surveys can be shown to them again afterwards.
   */
  forget(): void;
  /** Remove the survey that is showing, as if the respondent closed it. */
  dismiss(): void;
  /** Stop everything and remove what is showing. */
  destroy(): void;
};

type Stored = { firstSeenAt?: number; lastAnyAt?: number; surveys?: Record<string, ShowHistory> };
const DAY = 86_400_000;
const ANON_KEY = "kvesto-intercept:browser";

export function createIntercept(options: InterceptOptions): Intercept {
  const now = options.now ?? Date.now;
  const store =
    options.storage ??
    (() => {
      try {
        // Reading `localStorage` throws in a sandboxed frame or when storage is blocked.
        return typeof localStorage !== "undefined" ? localStorage : undefined;
      } catch {
        return undefined;
      }
    })();
  let user = options.user;
  let segments = options.segments ?? [];
  let showing: { id: string; remove: () => void } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  /** Bumped when a new page or user makes an evaluation that is still waiting on the server out of date. */
  let epoch = 0;
  let memoryAnon = "";
  /** A new page or user: a survey waiting on `delaySeconds` was chosen for the old moment. */
  const cancelPending = () => {
    epoch++;
    clearTimeout(timer);
    timer = undefined;
  };

  const userId = () => {
    if (user) return user;
    if (memoryAnon) return memoryAnon;
    let anon: string | null | undefined;
    try {
      anon = store?.getItem(ANON_KEY);
    } catch {
      // Blocked storage: the id lasts for this page only.
    }
    if (!anon) {
      anon = (globalThis.crypto?.randomUUID?.() ?? `${now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9-]/g, "");
      try {
        store?.setItem(ANON_KEY, anon);
      } catch {
        // Storage full or blocked: see above.
      }
    }
    memoryAnon = anon;
    return anon;
  };
  const key = () => `kvesto-intercept:${userId()}`;
  const read = (): Stored => {
    try {
      return JSON.parse(store?.getItem(key()) ?? "{}") as Stored;
    } catch {
      return {};
    }
  };
  const write = (s: Stored) => {
    try {
      store?.setItem(key(), JSON.stringify(s));
    } catch {
      // Storage full or blocked: the caps just don't hold across page loads.
    }
  };
  const update = (id: string, change: (h: ShowHistory) => ShowHistory, extra: Partial<Stored> = {}) => {
    const s = read();
    write({ ...s, ...extra, surveys: { ...s.surveys, [id]: change(s.surveys?.[id] ?? {}) } });
  };

  /** The surveys whose rules match the moment, with their rules, in the order they were given. */
  async function matching(ctx: TargetingContext): Promise<Survey[]> {
    const found: Survey[] = (options.surveys ?? []).filter((s) => s.settings?.targeting && matchesAnyTrigger(s.settings.targeting, ctx));
    const remote = options.remote;
    if (remote?.surveyIds.length) {
      const doFetch = remote.fetch ?? globalThis.fetch.bind(globalThis);
      const base = remote.baseUrl.replace(/\/+$/, "");
      const headers = { "content-type": "application/json", accept: "application/json", ...remote.headers };
      try {
        const res = await doFetch(`${base}/targeting`, { method: "POST", headers, body: JSON.stringify({ surveyIds: remote.surveyIds, ...ctx, user: userId() }) });
        if (res.ok) {
          const { show } = (await res.json()) as { show: string[] };
          for (const id of show) {
            const got = await doFetch(`${base}/surveys/${encodeURIComponent(id)}`, { headers });
            if (got.ok) found.push((await got.json()) as Survey);
          }
        }
      } catch {
        // The server can't be reached: nothing is shown. An intercept must never break the host app.
      }
    }
    return found;
  }

  function remove() {
    clearTimeout(timer);
    timer = undefined;
    showing?.remove();
    showing = null;
  }

  function present(survey: Survey) {
    const id = survey.id;
    const rules = survey.settings!.targeting!;
    const at = now();
    const s = read();
    write({ ...s, firstSeenAt: s.firstSeenAt ?? at, lastAnyAt: at, surveys: { ...s.surveys, [id]: { ...s.surveys?.[id], shown: (s.surveys?.[id]?.shown ?? 0) + 1, lastShownAt: at } } });
    const close = () => {
      showing = null;
    };
    const ctx: InterceptShowContext = {
      survey,
      // The thank-you screen stays until the respondent closes the dialog; the survey is never shown to them again.
      complete: () => update(id, (h) => ({ ...h, neverAgain: true })),
      dismiss: () => stop(),
      neverAgain: () => {
        update(id, (h) => ({ ...h, neverAgain: true }));
        stop();
      },
    };
    const stop = () => {
      const current = showing;
      close();
      current?.remove();
    };
    const undo = (options.show ?? defaultShow(options, rules.allowNeverAgain === true))(ctx);
    showing = { id, remove: () => undo?.() };
  }

  async function evaluate(ctx: TargetingContext) {
    if (destroyed || showing || timer) return;
    // The first time anyone is seen starts the clock for `waitDays`.
    const first = read();
    if (first.firstSeenAt === undefined) write({ ...first, firstSeenAt: now() });
    const started = epoch;
    const candidates = await matching(ctx);
    // The wait is over: the intercept may have been destroyed, another evaluation may have shown a survey or started
    // a delay, or a new page or user may have replaced this moment.
    if (destroyed || showing || timer || epoch !== started) return;
    for (const survey of candidates) {
      const rules = survey.settings!.targeting!;
      const s = read();
      if (!inSample(rules.sample, userId(), survey.id)) continue;
      if (!canShow(rules, { ...s.surveys?.[survey.id], firstSeenAt: s.firstSeenAt }, now())) continue;
      if (!rules.overrideGlobalWait && options.globalWaitDays && s.lastAnyAt !== undefined && now() - s.lastAnyAt < options.globalWaitDays * DAY) continue;
      const delay = (rules.delaySeconds ?? 0) * 1000;
      if (delay > 0) {
        timer = setTimeout(() => {
          timer = undefined;
          // Something else may have been shown meanwhile, or the rules may no longer hold.
          if (!destroyed && !showing) present(survey);
        }, delay);
      } else {
        present(survey);
      }
      return; // one survey at a time
    }
  }

  const url = () => (typeof location !== "undefined" ? location.href : undefined);
  return {
    track: (event) => evaluate({ event, segments }),
    page: (to) => {
      cancelPending();
      return evaluate({ ...(to ?? url() ? { url: to ?? url()! } : {}), segments });
    },
    identify: (id, groups) => {
      cancelPending();
      user = id;
      segments = groups ?? segments;
      return evaluate({ segments });
    },
    forget: () => {
      const gone = key();
      const erase = (k: string) => {
        try {
          if (store?.removeItem) store.removeItem(k);
          else store?.setItem(k, "{}");
        } catch {
          // Blocked storage: nothing was kept.
        }
      };
      erase(gone);
      if (!user) {
        erase(ANON_KEY);
        memoryAnon = "";
      }
    },
    dismiss: remove,
    destroy: () => {
      destroyed = true;
      remove();
    },
  };
}

/** The default way to show a survey: a modal `<dialog>` with the survey, a close button and, if allowed, "Don't show again". */
function defaultShow(options: InterceptOptions, allowNeverAgain: boolean) {
  return (ctx: InterceptShowContext) => {
    const dialog = document.createElement("dialog");
    dialog.className = "kv-intercept";
    const host = document.createElement("div");
    const bar = document.createElement("div");
    bar.className = "kv-intercept-bar";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "kv-intercept-close";
    close.setAttribute("aria-label", options.dialogLabels?.close ?? "Close");
    close.textContent = "×";
    close.addEventListener("click", () => ctx.dismiss());
    bar.append(close);
    if (allowNeverAgain) {
      const never = document.createElement("button");
      never.type = "button";
      never.className = "kv-intercept-never";
      never.textContent = options.dialogLabels?.neverAgain ?? "Don't show again";
      never.addEventListener("click", () => ctx.neverAgain());
      bar.append(never);
    }
    dialog.append(bar, host);
    dialog.addEventListener("cancel", () => ctx.dismiss());
    (options.container ?? document.body).append(dialog);
    const own: CreateSurveyOptions & RenderOptions = options.surveyOptions?.(ctx.survey) ?? { survey: ctx.survey };
    const mounted = mountSurvey(host, {
      ...own,
      survey: ctx.survey,
      onComplete: async (result: CompletionResult) => {
        await own.onComplete?.(result);
        ctx.complete();
      },
    });
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    return () => {
      mounted.destroy();
      dialog.remove();
    };
  };
}
