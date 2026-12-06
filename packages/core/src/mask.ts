/**
 * Input masks for text questions: what the respondent sees while typing, and the value that is stored.
 *
 * - `pattern` (`"99-999"`): `9` is a digit, `a` a letter, `*` a letter or digit, anything else a literal. The
 *   stored value is the typed characters without the literals (`"12345"`).
 * - `number` and `currency`: grouping and the decimal separator follow the locale; the stored value is a number.
 */
import type { Mask } from "@kvesto/schema";

type Slot = { lit: string } | { accepts: (ch: string) => boolean };

const SLOT: Record<string, (ch: string) => boolean> = {
  "9": (ch) => /^[0-9]$/.test(ch),
  a: (ch) => /^\p{L}$/u.test(ch),
  "*": (ch) => /^[\p{L}0-9]$/u.test(ch),
};

const slotsOf = (pattern: string): Slot[] => [...pattern].map((ch) => (SLOT[ch] ? { accepts: SLOT[ch] } : { lit: ch }));

/** How many characters a pattern takes (its `9`, `a` and `*`). */
export const patternLength = (pattern: string): number => slotsOf(pattern).filter((s) => "accepts" in s).length;

/**
 * Apply a pattern to what was typed or pasted. `display` is the text for the input, and `value` the typed
 * characters that count. Characters that don't fit are dropped, a literal is added when the next character needs
 * it, and typing a literal yourself is fine. Deleting works because a literal is only shown before a character.
 */
export function applyPattern(pattern: string, typed: string): { display: string; value: string } {
  const slots = slotsOf(pattern);
  let display = "";
  let value = "";
  let i = 0;
  let pos = 0;
  const chars = [...typed];
  while (pos < chars.length) {
    let j = i;
    let lit = "";
    while (j < slots.length && "lit" in slots[j]!) lit += (slots[j++] as { lit: string }).lit;
    if (j >= slots.length && !lit) break;
    const rest = chars.slice(pos).join("");
    if (lit && rest.startsWith(lit)) {
      // The text already holds the literal (it was masked before, or typed in full).
      display += lit;
      pos += [...lit].length;
      i = j;
      continue;
    }
    const ch = chars[pos++]!;
    const slot = slots[j] as { accepts: (c: string) => boolean } | undefined;
    if (slot && slot.accepts(ch)) {
      display += lit + ch;
      value += ch;
      i = j + 1;
    }
  }
  return { display, value };
}

/** Whether a stored value fills the pattern completely. */
export function matchesPattern(pattern: string, value: string): boolean {
  const accepts = slotsOf(pattern).filter((s): s is { accepts: (ch: string) => boolean } => "accepts" in s);
  const chars = [...value];
  return chars.length === accepts.length && chars.every((ch, k) => accepts[k]!.accepts(ch));
}

/** What the stored value of a pattern looks like again, for display: `"12345"` becomes `"12-345"`. */
export const maskPattern = (pattern: string, value: string): string => applyPattern(pattern, value).display;

function separators(locale: string | undefined): { group: string; decimal: string } {
  try {
    const parts = new Intl.NumberFormat(locale, { useGrouping: true }).formatToParts(11111.1);
    return { group: parts.find((p) => p.type === "group")?.value ?? ",", decimal: parts.find((p) => p.type === "decimal")?.value ?? "." };
  } catch {
    return { group: ",", decimal: "." };
  }
}

type NumberMask = Extract<Mask, { type: "number" | "currency" }>;
const decimalsOf = (mask: NumberMask) => mask.decimals ?? (mask.type === "currency" ? 2 : 0);
const groupsOf = (mask: NumberMask) => mask.type === "currency" || mask.thousands !== false;

/**
 * Read typed or pasted text as a number mask allows: digits, one decimal separator, a leading minus, at most
 * `decimals` decimals. `display` is the text for the input (grouped, and keeping a decimal separator just typed);
 * `value` is the number, or undefined while there is none.
 */
export function typedNumber(mask: NumberMask, typed: string, locale?: string): { display: string; value: number | undefined } {
  const { group, decimal } = separators(locale);
  const decimals = decimalsOf(mask);
  let text = typed.replace(/[\s  ]/g, "");
  // Where the group separator is also what people type for a decimal point ("." in German), a lone one is a group.
  if (group) text = text.split(group).join("");
  text = text.replace(decimal, ".");
  const negative = text.startsWith("-");
  text = text.replace(/[^0-9.]/g, "");
  const dot = text.indexOf(".");
  let int = (dot < 0 ? text : text.slice(0, dot)).replace(/^0+(?=\d)/, "");
  let frac = dot < 0 || decimals === 0 ? "" : text.slice(dot + 1).replace(/\./g, "").slice(0, decimals);
  if (!int && !frac && dot < 0) return { display: negative ? "-" : "", value: undefined };
  if (!int) int = "0";
  const grouped = groupsOf(mask) ? int.replace(/\B(?=(\d{3})+(?!\d))/g, group || ",") : int;
  const keepDot = dot >= 0 && decimals > 0;
  const display = `${negative ? "-" : ""}${grouped}${keepDot ? decimal + frac : ""}`;
  const value = Number(`${negative ? "-" : ""}${int}${frac ? `.${frac}` : ""}`);
  return { display, value: Number.isFinite(value) ? value : undefined };
}

/** A stored number as the input shows it, padded to the mask's decimals when `pad` is set. */
export function formatNumber(mask: NumberMask, value: number, locale?: string, pad = false): string {
  const decimals = decimalsOf(mask);
  try {
    return new Intl.NumberFormat(locale, { useGrouping: groupsOf(mask), minimumFractionDigits: pad ? decimals : 0, maximumFractionDigits: decimals }).format(value);
  } catch {
    return String(value);
  }
}

/** The currency's symbol in a locale (`€`), or its code when the runtime doesn't know it. */
export function currencySymbol(code: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency: code }).formatToParts(0).find((p) => p.type === "currency")?.value ?? code;
  } catch {
    return code;
  }
}

/** Whether a number has no more decimals than the mask allows. */
export function fitsDecimals(mask: NumberMask, value: number): boolean {
  const scale = 10 ** decimalsOf(mask);
  return Math.abs(value * scale - Math.round(value * scale)) < 1e-6;
}
