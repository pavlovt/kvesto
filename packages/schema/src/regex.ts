/**
 * A static check for regular expressions that can take exponential or
 * superlinear time (ReDoS): a repeated group that itself contains repetition
 * or optionality, such as `(a+)+`, `(?:a?a?a?)+` or `(\w*\s?)*`, a group with
 * alternatives repeated a varying number of times, such as `(a|a)+`, adjacent
 * unbounded quantifiers (`\d*\d*x`), and backreferences. Patterns in `pattern`
 * validators come from survey authors and run on the server, so these shapes
 * are refused. It errs on the side of refusing: `(a|b)+` is refused too
 * (write `[ab]+`).
 */

/** Why the pattern is risky, or null when it is fine. */
export function regexRisk(pattern: string): string | null {
  if (/\\[1-9]|\\k</.test(pattern)) return "Backreferences are not allowed in patterns";
  // For each open group: whether it contains a varying quantifier, whether it contains alternatives,
  // and whether the previous atom in that group had an unbounded quantifier.
  const stack: boolean[] = [];
  const alternatives: boolean[] = [];
  const prevUnboundedStack: (string | null)[] = [];
  let lastGroupRepeats = false;
  let lastGroupAlternates = false;
  let lastWasGroup = false;
  let prevAtomUnbounded: string | null = null;
  let currAtomUnbounded: string | null = null;
  let currAtomKind = "other";
  /**
   * The quantifier at i: its length (0 for none), whether it repeats more than once (`*`, `+`, `{2}`, `{1,5}`…),
   * whether the count varies (`?`, `*`, `+`, `{1,5}`, `{2,}`), and whether the upper bound is unbounded (`*`, `+`, `{m,}`).
   * A fixed count like `{2}` inside a group can't backtrack; any repetition of a group that contains a varying one can.
   */
  const quantifierAt = (i: number): { length: number; repeats: boolean; varies: boolean; unbounded: boolean } => {
    const c = pattern[i];
    if (c === "*" || c === "+") {
      const lazy = pattern[i + 1] === "?" ? 1 : 0;
      return { length: 1 + lazy, repeats: true, varies: true, unbounded: true };
    }
    if (c === "?") {
      const lazy = pattern[i + 1] === "?" ? 1 : 0;
      return { length: 1 + lazy, repeats: false, varies: true, unbounded: false };
    }
    if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}\??/.exec(pattern.slice(i));
      if (!m) return { length: 0, repeats: false, varies: false, unbounded: false };
      const min = Number(m[1]);
      const max = m[2] === undefined ? min : m[3] === "" ? Infinity : Number(m[3]);
      return { length: m[0].length, repeats: max > 1, varies: max > min, unbounded: max === Infinity };
    }
    return { length: 0, repeats: false, varies: false, unbounded: false };
  };
  const startAtom = (kind: string) => {
    prevAtomUnbounded = currAtomUnbounded;
    currAtomUnbounded = null;
    currAtomKind = kind;
  };
  const mayOverlap = (a: string, b: string) => a === "other" || b === "other" || a === b;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") {
      const next = pattern[i + 1] ?? "";
      // Character-class escapes (\d, \w, \s, \D, \W, \S, \p, \P) can overlap; escaped punctuation/literals only match themselves.
      const kind = /^[dwsDWSpP]$/.test(next) ? "other" : `lit:${next}`;
      startAtom(kind);
      i++;
      lastWasGroup = false;
      continue;
    }
    if (c === "[") {
      startAtom("other");
      // Skip the character class.
      i++;
      if (pattern[i] === "^") i++;
      if (pattern[i] === "]") i++;
      while (i < pattern.length && pattern[i] !== "]") i += pattern[i] === "\\" ? 2 : 1;
      lastWasGroup = false;
      continue;
    }
    if (c === "(") {
      startAtom("other");
      stack.push(false);
      alternatives.push(false);
      prevUnboundedStack.push(prevAtomUnbounded);
      prevAtomUnbounded = null;
      currAtomUnbounded = null;
      // Skip group headers like (?:, (?=, (?!, (?<=, (?<!, (?<name> so `?` isn't misread as a quantifier.
      if (pattern[i + 1] === "?") {
        const header = /^\?(?:[:=!]|<[=!]|\<[A-Za-z0-9_]+>)/.exec(pattern.slice(i + 1));
        if (header) i += header[0].length;
      }
      lastWasGroup = false;
      continue;
    }
    if (c === ")") {
      lastGroupRepeats = stack.pop() ?? false;
      lastGroupAlternates = alternatives.pop() ?? false;
      prevAtomUnbounded = prevUnboundedStack.pop() ?? null;
      currAtomUnbounded = null;
      currAtomKind = "other";
      // A group that contains repetition (or alternatives) makes the group around it contain them too.
      if (lastGroupRepeats && stack.length) stack[stack.length - 1] = true;
      if (lastGroupAlternates && alternatives.length) alternatives[alternatives.length - 1] = true;
      lastWasGroup = true;
      continue;
    }
    if (c === "|") {
      if (alternatives.length) alternatives[alternatives.length - 1] = true;
      prevAtomUnbounded = null;
      currAtomUnbounded = null;
      lastWasGroup = false;
      continue;
    }
    const q = quantifierAt(i);
    if (q.length) {
      if (q.repeats && lastWasGroup && lastGroupRepeats) return "Repetition inside repetition (like (a+)+) can make matching take forever";
      if (q.repeats && q.varies && lastWasGroup && lastGroupAlternates) {
        return "A group with alternatives repeated (like (a|b)+) can make matching take forever; use a character class such as [ab]+";
      }
      if (q.unbounded && prevAtomUnbounded !== null && mayOverlap(prevAtomUnbounded, currAtomKind)) {
        return "Adjacent unbounded quantifiers (like \\d*\\d*) can make matching take too long";
      }
      if (q.varies && stack.length) stack[stack.length - 1] = true;
      if (q.unbounded) currAtomUnbounded = currAtomKind;
      i += q.length - 1;
      lastWasGroup = false;
      continue;
    }
    startAtom(c === "." ? "other" : `lit:${c}`);
    lastWasGroup = false;
  }
  return null;
}
