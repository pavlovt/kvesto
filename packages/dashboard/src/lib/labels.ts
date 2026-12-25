import { getContext, setContext } from "svelte";
import { en, type LabelKey, type DashboardLabels } from "./locales/en.js";

type Own = Partial<DashboardLabels> | undefined;
type Params = Record<string, string | number>;
/** The keys that have an `_one` form, without the suffix. The general form is `_other`, or the key itself. */
type PluralKey = LabelKey extends infer K ? (K extends `${infer B}_one` ? B : never) : never;

/** `t(key, params)` looks a text up (English when the labels lack it) and fills its `{name}` placeholders. */
export type Translate = ((key: LabelKey, params?: Params) => string) & {
  /** The form of a text that fits `n` in the labels' language; `{n}` is filled in automatically. */
  plural(key: PluralKey, n: number, params?: Params): string;
};

const KEY = Symbol("kv-dashboard-labels");
const english = en as Record<string, string>;

const fill = (text: string, params?: Params) =>
  params ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole)) : text;

function pluralRule(lang: string, n: number) {
  try {
    return new Intl.PluralRules(lang).select(n);
  } catch {
    return new Intl.PluralRules("en").select(n); // not a language tag
  }
}

export function translator(get: () => Own): Translate {
  const t = ((key, params) => fill(get()?.[key] ?? en[key], params)) as Translate;
  t.plural = (key, n, params) => {
    const own = get() as Record<string, string | undefined> | undefined;
    const text =
      own?.[`${key}_${pluralRule(own?.lang ?? "en", n)}`] ?? own?.[`${key}_other`] ?? own?.[key] ?? english[`${key}_${pluralRule("en", n)}`] ?? english[`${key}_other`] ?? english[key] ?? key;
    return fill(text, { n, ...params });
  };
  return t;
}

/** English, for the defaults of helpers that take a translator as an optional last parameter. */
export const translate: Translate = translator(() => undefined);

/**
 * Call once at the top of every component's `<script>`. Pass `() => labels` where the component has the prop;
 * a component without its own labels uses those of the component it is shown in.
 */
export function useLabels(own?: () => Own): Translate {
  const inherited = getContext<(() => Own) | undefined>(KEY);
  const get = () => own?.() ?? inherited?.();
  setContext(KEY, get);
  return translator(get);
}
