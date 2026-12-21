/**
 * A static check for regular expressions that can take exponential or
 * superlinear time (ReDoS). Patterns in `pattern` validators come from survey
 * authors and run on the server and in browsers, on answers of up to 2000
 * characters, so the slow shapes are refused.
 *
 * The pattern is parsed into a tree (JavaScript syntax, with and without the
 * `u` flag) and checked twice:
 *
 * 1. By shape: backreferences, a repeated group that itself contains
 *    repetition or optionality, such as `(a+)+`, `(?:a?a?a?)+` or `(\w*\s?)*`,
 *    a repeated group with alternatives, such as `(a|a)+` or `(a|aa){30}`,
 *    adjacent unbounded quantifiers that can match the same character
 *    (`\d*\d*x`), and what the engine is slow to compile: more than a few
 *    anchors and word boundaries one after the other (`^`, `$`, `\b`), and
 *    with the u flag more than a few `.`, `[^…]` and `\p{…}` in a pattern that
 *    has a word boundary or the m flag. It errs on the side of refusing:
 *    `(a|b)+` is refused too (write `[ab]+`).
 * 2. By cost: an upper bound on the steps a backtracking matcher takes on the
 *    worst answer, counted from the places where it has a real choice (two
 *    ways on that can start with the same character). It refuses what the
 *    shapes miss: `a?a?a?…`, `(a|aa)(a|aa)…`, `.*a.*b.*c`.
 *
 * A pattern that isn't a valid regular expression is not this check's
 * business (`validatorProblem` reports it): the answer is null.
 */

/** Longest answer a pattern is run on: `MAX_PATTERN_ANSWER` in @kvesto/core's validators. */
const ANSWER = 2000;
/** Most steps (roughly: 30 ns each at worst) the worst answer may take. */
const BUDGET = 500_000;
/** A step of a plain repetition is this much of a step: it is a tight loop in the engine. */
const SCAN = 1 / 32;
/**
 * So many steps for every character of the answer are plain ones: the repetitions that run over it, and the one
 * character looked at where each could stop. More than that are the ways on behind a repetition (`[^]*a?a?a?…`),
 * and whole steps.
 */
const PLAIN = 32;
/** Longer patterns are refused unread (the schema allows 500 characters). */
const MAX_PATTERN = 2000;
/** Groups nested deeper than this are refused unread. */
const MAX_DEPTH = 100;
/**
 * Most assertions (`^`, `$`, `\b`, `\B`) on one way through a pattern. This one is not about the answer: V8
 * writes the code for what follows a word boundary twice, and with the m flag looks at what follows a `$` twice,
 * so with assertions that follow each other (`(?:\b)(?:\b)…`, `(?:$)(?:$)…a`; it only joins the bare `\b\b`) the
 * time and memory to compile the pattern double with each. Twenty boundaries take 3 s on any answer and with the m
 * flag end the process ("invalid size error"); forty `$` with the m flag take longer than anyone waits.
 */
const MAX_ASSERTIONS = 10;
/**
 * With the u flag the same limit takes more in, in a pattern that has a word boundary or the m flag. At a word
 * boundary, and with m at the start (it looks for the line the pattern can start on), V8 studies the next eight
 * characters the pattern can match; with u a set that has characters outside the BMP is a choice between ways to
 * write them in UTF-16, some of them with an assertion (half a pair is itself only when the other half doesn't
 * follow). The time to compile then grows with each such set and each assertion, on the first answer that has a
 * character outside Latin-1: `\b` and eight `[^\p{L}\p{N}]` take 1.5 s, eight `\P{L}` with m 1 s, eight
 * `(?:\p{L}|\P{L})` with m longer than anyone waits, ten boundaries and eight `.` with m 0.2 s. So each set that
 * has halves of pairs (`.`, `[^a]`, `\W`) counts as one, and each that has many ranges outside the BMP (`\p{L}`,
 * `[^\p{L}]`, a class of several such characters) as two.
 */
const WIDE = 2;
/** The engine writes a repetition of up to three rounds out, and of a longer one the first three before the loop. */
const WRITTEN_OUT = 3;

const BACKREFERENCE = "Backreferences are not allowed in patterns";
const NESTED = "Repetition inside repetition (like (a+)+) can make matching take forever";
const ALTERNATIVES =
  "A group with alternatives repeated (like (a|b)+) can make matching take forever; use a character class such as [ab]+";
const ADJACENT = "Adjacent unbounded quantifiers (like \\d*\\d*) can make matching take too long";
const AMBIGUOUS =
  "This pattern can match the same text in too many ways (like a?a?a?a? or .*a.*b.*c), which can make matching take too long";
const ASSERTIONS = "More than 10 anchors and word boundaries (^, $, \\b, \\B) one after the other can make matching take too long";
const SEARCH =
  "With the u flag, a pattern that has \\b, \\B or the m flag can have only a few of ., [^…], \\p{…} and anchors: more can make matching take too long";
const EVERY_LINE = "With the m flag this pattern is tried from every line, which can make matching take too long";
const UNCHECKED = "This pattern is too long or too complex to check";

// ── Sets of characters: sorted, separate ranges of code points, as [from, to, from, to, …] ──────────────────────────

type Chars = readonly number[];

const LAST = 0x10ffff;
/** Stands for the end of the answer in the sets of what may come next. */
const END = LAST + 1;
/** Shared by the options that can match nothing, so that two of them always count as a choice. */
const NOTHING = LAST + 2;

function sorted(pairs: number[]): number[] {
  const ranges: [number, number][] = [];
  for (let i = 0; i < pairs.length; i += 2) ranges.push([pairs[i]!, pairs[i + 1]!]);
  ranges.sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  for (const [from, to] of ranges) {
    const last = out.length - 1;
    if (last >= 0 && from <= out[last]! + 1) {
      if (to > out[last]!) out[last] = to;
    } else out.push(from, to);
  }
  return out;
}

function union(a: Chars, b: Chars): Chars {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const fromA = j >= b.length || (i < a.length && a[i]! <= b[j]!);
    const from = fromA ? a[i]! : b[j]!;
    const to = fromA ? a[i + 1]! : b[j + 1]!;
    if (fromA) i += 2;
    else j += 2;
    const last = out.length - 1;
    if (last >= 0 && from <= out[last]! + 1) {
      if (to > out[last]!) out[last] = to;
    } else out.push(from, to);
  }
  return out;
}

function complement(a: Chars): Chars {
  const out: number[] = [];
  let next = 0;
  for (let i = 0; i < a.length; i += 2) {
    if (a[i]! > next) out.push(next, a[i]! - 1);
    next = a[i + 1]! + 1;
  }
  if (next <= LAST) out.push(next, LAST);
  return out;
}

function overlaps(a: Chars, b: Chars): boolean {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i + 1]! < b[j]!) i += 2;
    else if (b[j + 1]! < a[i]!) j += 2;
    else return true;
  }
  return false;
}

function has(a: Chars, point: number): boolean {
  for (let i = 0; i < a.length && a[i]! <= point; i += 2) if (point <= a[i + 1]!) return true;
  return false;
}

/** Pairs that match each other with `iu` although neither is the other's upper or lower case. */
const FOLD_EXTRA = [0x390, 0x1fd3, 0x3b0, 0x1fe3, 0xfb05, 0xfb06];

/** For every character that has a case: the group of characters it is in (itself among them), filled on first use. */
let caseGroups: Map<number, number[]> | undefined;

/**
 * The groups of characters tied by case: two are tied when one is the other's upper or lower case, and a group is
 * everything tied through any number of steps. With `i` or `iu` a character only ever matches one of its group:
 * ϴ and ϑ match each other with `iu` because both are tied to θ, though neither is the other's upper or lower case.
 */
function groupsByCase(): Map<number, number[]> {
  if (caseGroups) return caseGroups;
  const groups = new Map<number, number[]>();
  const tie = (a: number, b: number): void => {
    const group = groups.get(a) ?? [a];
    const other = groups.get(b) ?? [b];
    groups.set(a, group);
    if (group === other) return;
    for (const point of other) {
      group.push(point);
      groups.set(point, group);
    }
  };
  const BLOCK = 1024;
  for (let start = 0; start <= LAST; start += BLOCK) {
    const points: number[] = [];
    for (let point = start; point < start + BLOCK; point++) points.push(point);
    // Most blocks have no letter with a case: they are the same in lower and in upper case.
    const block = String.fromCodePoint(...points);
    if (block.toLowerCase() === block && block.toUpperCase() === block) continue;
    for (const point of points) {
      const char = String.fromCodePoint(point);
      for (const other of [char.toLowerCase(), char.toUpperCase()]) {
        const code = other.codePointAt(0)!;
        if (other !== char && other.length === (code > 0xffff ? 2 : 1)) tie(point, code);
      }
    }
  }
  for (let i = 0; i < FOLD_EXTRA.length; i += 2) tie(FOLD_EXTRA[i]!, FOLD_EXTRA[i + 1]!);
  caseGroups = groups;
  return groups;
}

/** `set` and every character that matches one of its characters when case is ignored (or more: never fewer). */
function fold(set: Chars): Chars {
  const groups = groupsByCase();
  const extra: number[] = [];
  const add = (group: readonly number[] | undefined): void => {
    if (group) for (const point of group) extra.push(point, point);
  };
  for (let i = 0; i < set.length; i += 2) {
    const from = set[i]!;
    const to = set[i + 1]!;
    if (to - from < groups.size) for (let point = from; point <= to; point++) add(groups.get(point));
    else for (const [point, group] of groups) if (point >= from && point <= to) add(group);
  }
  return extra.length ? sorted([...set, ...extra]) : set;
}

const ANY: Chars = [0, LAST];
const ANY_OR_END: Chars = [0, END];
const END_ONLY: Chars = [END, END];
/** The halves of the pairs that UTF-16 writes a character outside the BMP with. */
const SURROGATES: Chars = [0xd800, 0xdfff];
const LINE_ENDS: Chars = [0x0a, 0x0a, 0x0d, 0x0d, 0x2028, 0x2029];
const NOT_LINE_ENDS = complement(LINE_ENDS);
const DIGIT: Chars = [0x30, 0x39];
const WORD: Chars = [0x30, 0x39, 0x41, 0x5a, 0x5f, 0x5f, 0x61, 0x7a];
/** With `iu`, `\w` also matches the long s and the Kelvin sign. */
const WORD_FOLDED = sorted([...WORD, 0x17f, 0x17f, 0x212a, 0x212a]);
/** And `\W` has matched `s`, `S`, `k` and `K` in some engines. */
const NOT_WORD_FOLDED = sorted([...complement(WORD), 0x4b, 0x4b, 0x53, 0x53, 0x6b, 0x6b, 0x73, 0x73]);
const SPACE = sorted([
  0x09, 0x0d, 0x20, 0x20, 0xa0, 0xa0, 0x1680, 0x1680, 0x2000, 0x200a, 0x2028, 0x2029, 0x202f, 0x202f, 0x205f, 0x205f,
  0x3000, 0x3000, 0xfeff, 0xfeff,
]);

// ── The tree ────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Node {
  /** `char` matches one character of `first`; `empty` matches nothing (also `^`, `$`, `\b`); `look` is a lookaround. */
  kind: "char" | "empty" | "cat" | "alt" | "rep" | "look";
  /** The parts in order (`cat`), the options (`alt`), or the one node repeated or looked for (`rep`, `look`). */
  items: Node[];
  /** Can match without taking a character. */
  nullable: boolean;
  /** The fewest characters a match takes. */
  least: number;
  /** The characters a match can start with. */
  first: Chars;
  /** Contains a quantifier whose count varies (`?`, `*`, `+`, `{1,5}`, `{2,}`). */
  varies: boolean;
  /** Contains alternatives. */
  alternates: boolean;
  /** How often a `rep` repeats. */
  min: number;
  max: number;
}

const leaf = (set: Chars): Node => ({ kind: "char", items: [], nullable: false, least: 1, first: set, varies: false, alternates: false, min: 1, max: 1 });
const EMPTY: Node = { kind: "empty", items: [], nullable: true, least: 0, first: [], varies: false, alternates: false, min: 1, max: 1 };

function cat(parts: Node[]): Node {
  // A group that is not repeated is part of the sequence around it.
  const items: Node[] = [];
  for (const part of parts) {
    if (part.kind === "cat") items.push(...part.items);
    else if (part.kind !== "empty") items.push(part);
  }
  if (items.length === 0) return EMPTY;
  if (items.length === 1) return items[0]!;
  let nullable = true;
  let first: Chars = [];
  for (const item of items) {
    if (nullable) first = union(first, item.first);
    nullable &&= item.nullable;
  }
  return { kind: "cat", items, nullable, least: items.reduce((sum, i) => sum + i.least, 0), first, varies: items.some((i) => i.varies), alternates: items.some((i) => i.alternates), min: 1, max: 1 };
}

function alt(options: Node[]): Node {
  return {
    kind: "alt",
    items: options,
    nullable: options.some((o) => o.nullable),
    least: Math.min(...options.map((o) => o.least)),
    first: options.reduce<Chars>((all, o) => union(all, o.first), []),
    varies: options.some((o) => o.varies),
    alternates: true,
    min: 1,
    max: 1,
  };
}

function rep(body: Node, min: number, max: number): Node {
  if (max === 0) return EMPTY;
  return { kind: "rep", items: [body], nullable: min === 0 || body.nullable, least: min === 0 ? 0 : min * body.least, first: body.first, varies: body.varies || min !== max, alternates: body.alternates, min, max };
}

/**
 * A lookaround takes no characters, but it runs wherever the match gets to, so anything before it that could also
 * go another way counts as a choice: its `first` is everything.
 */
const look = (body: Node): Node => ({ kind: "look", items: [body], nullable: true, least: 0, first: ANY_OR_END, varies: body.varies, alternates: body.alternates, min: 1, max: 1 });

/** A lookbehind matches backwards: the same tree, read from the right. */
function reversed(node: Node): Node {
  if (node.kind === "cat") return cat(node.items.map(reversed).reverse());
  if (node.kind === "alt") return alt(node.items.map(reversed));
  if (node.kind === "rep") return rep(reversed(node.items[0]!), node.min, node.max);
  return node;
}

// ── The parser ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Thrown for syntax this parser doesn't know: the pattern is refused. */
class Unknown extends Error {}

/**
 * `\d`, `\W`, `\p{L}`…: `set` has every character it can match, `exact` is false when it may have more (a class
 * that leaves them out, such as `[^\p{L}]`, is then read as leaving out nothing).
 */
interface Escaped {
  set: Chars;
  exact: boolean;
}

interface Parsed {
  root: Node;
  backreference: boolean;
  /** Some part of the pattern can match a line break. */
  crossesLines: boolean;
  /**
   * The most assertions (`^`, `$`, `\b`, `\B`) on one way through the pattern: of alternatives the one with the
   * most, and each counted once for every round of the repetitions it is in.
   */
  assertions: number;
  /**
   * What the u flag makes slow to compile behind a word boundary or with the m flag (see `WIDE`): the sets with
   * halves of pairs and, twice, those with many ranges outside the BMP, of all alternatives, each counted for the
   * rounds the engine writes out.
   */
  wide: number;
  /** The pattern has a word boundary (`\b`, `\B`). */
  boundary: boolean;
}

const isDigit = (c: string | undefined): c is string => c !== undefined && c.length === 1 && c >= "0" && c <= "9";
const isOctal = (c: string | undefined): c is string => isDigit(c) && c <= "7";
const isHex = (c: string | undefined): c is string => c !== undefined && /^[0-9a-fA-F]$/.test(c);

/**
 * The tree of a pattern the engine accepts. `unicode` is the `u` flag (it changes what `\p{…}`, `\u{…}`, a lone
 * `{` and a character outside the BMP mean), `ignoreCase` the `i` flag and `dotAll` the `s` flag.
 */
function parse(pattern: string, unicode: boolean, ignoreCase: boolean, dotAll: boolean): Parsed {
  const src = unicode ? Array.from(pattern) : pattern.split("");
  let at = 0;
  let depth = 0;
  let backreference = false;
  let crossesLines = false;
  let assertions = 0;
  let wide = 0;
  let boundary = false;
  /** A `\p{…}` was read since the last set was made: that set is one of many ranges. */
  let property = false;

  const char = (set: Chars): Node => {
    if (overlaps(set, LINE_ENDS)) crossesLines = true;
    if (unicode) {
      let outside = 0;
      for (let i = 0; i < set.length; i += 2) if (set[i + 1]! > 0xffff) outside++;
      if (property || outside > 1) wide += WIDE;
      else if (overlaps(set, SURROGATES)) wide++;
      property = false;
    }
    return leaf(set);
  };
  const one = (code: number): Node => char(ignoreCase ? fold([code, code]) : [code, code]);
  const codeOf = (c: string): number => c.codePointAt(0)!;

  /** `digits` hexadecimal digits at `at`, or -1 (and nothing taken) when they aren't there. */
  const hex = (digits: number): number => {
    let value = 0;
    for (let i = 0; i < digits; i++) {
      const c = src[at + i];
      if (!isHex(c)) return -1;
      value = value * 16 + parseInt(c, 16);
    }
    at += digits;
    return value;
  };

  /** What follows a backslash: a character, a set, or null for what takes no character (`\b`, a backreference). */
  const escape = (inClass: boolean): number | Escaped | null => {
    const c = src[at++];
    if (c === undefined) throw new Unknown();
    switch (c) {
      case "d":
        return { set: DIGIT, exact: true };
      case "D":
        return { set: complement(DIGIT), exact: true };
      case "s":
        return { set: SPACE, exact: true };
      case "S":
        return { set: complement(SPACE), exact: true };
      case "w":
        return ignoreCase ? { set: WORD_FOLDED, exact: false } : { set: WORD, exact: true };
      case "W":
        return ignoreCase ? { set: NOT_WORD_FOLDED, exact: false } : { set: complement(WORD), exact: true };
      case "t":
        return 0x09;
      case "n":
        return 0x0a;
      case "v":
        return 0x0b;
      case "f":
        return 0x0c;
      case "r":
        return 0x0d;
      case "b":
        if (inClass) return 0x08;
        assertions++;
        boundary = true;
        return null;
      case "B":
        if (inClass) break;
        assertions++;
        boundary = true;
        return null;
      case "p":
      case "P": {
        if (!unicode) break;
        const end = src.indexOf("}", at);
        if (src[at] !== "{" || end < 0) throw new Unknown();
        at = end + 1;
        property = true;
        return { set: ANY, exact: false };
      }
      case "k":
        // Without a named group and without `u` this is a plain k, but refusing it too costs nothing.
        if (!inClass && src[at] === "<") {
          backreference = true;
          return null;
        }
        break;
      case "c": {
        const next = src[at];
        if (next !== undefined && (/^[A-Za-z]$/.test(next) || (inClass && !unicode && /^[0-9_]$/.test(next)))) {
          at++;
          return codeOf(next) % 32;
        }
        // Not a control escape: a backslash, and the c is read again as itself.
        at--;
        return 0x5c;
      }
      case "x": {
        const value = hex(2);
        if (value >= 0) return value;
        break;
      }
      case "u": {
        if (unicode && src[at] === "{") {
          let end = at + 1;
          while (isHex(src[end])) end++;
          if (end === at + 1 || src[end] !== "}") throw new Unknown();
          const value = parseInt(src.slice(at + 1, end).join(""), 16);
          at = end + 1;
          return Math.min(value, LAST);
        }
        const value = hex(4);
        if (value < 0) break;
        if (unicode && value >= 0xd800 && value <= 0xdbff && src[at] === "\\" && src[at + 1] === "u") {
          // Two escapes that make one character outside the BMP.
          const before = at;
          at += 2;
          const low = hex(4);
          if (low >= 0xdc00 && low <= 0xdfff) return 0x10000 + ((value - 0xd800) << 10) + (low - 0xdc00);
          at = before;
        }
        return value;
      }
      default: {
        if (!isDigit(c)) break;
        if (!inClass && c !== "0") {
          while (isDigit(src[at])) at++;
          backreference = true;
          return null;
        }
        if (unicode || c > "7") return c === "0" ? 0 : codeOf(c);
        // An octal escape (without `u`): up to three digits, \377 at most.
        let value = Number(c);
        if (isOctal(src[at])) {
          value = value * 8 + Number(src[at++]);
          if (value < 32 && isOctal(src[at])) value = value * 8 + Number(src[at++]);
        }
        return value;
      }
    }
    // Any other escaped character is itself.
    return codeOf(c);
  };

  /** A character class; `at` is after its `[`. In JavaScript `[]` matches nothing and `[^]` anything. */
  const charClass = (): Node => {
    const negated = src[at] === "^";
    if (negated) at++;
    const ranges: number[] = [];
    const sets: Escaped[] = [];
    const member = (): number | Escaped => {
      const c = src[at++]!;
      if (c !== "\\") return codeOf(c);
      const escaped = escape(true);
      if (escaped === null) throw new Unknown();
      return escaped;
    };
    for (;;) {
      const c = src[at];
      if (c === undefined) throw new Unknown();
      if (c === "]") {
        at++;
        break;
      }
      const from = member();
      // A hyphen between two members takes both, whatever they are: what follows them starts anew.
      let to: number | Escaped | null = null;
      if (src[at] === "-" && src[at + 1] !== undefined && src[at + 1] !== "]") {
        at++;
        to = member();
      }
      if (typeof from === "number" && typeof to === "number") {
        ranges.push(Math.min(from, to), Math.max(from, to));
        continue;
      }
      // `[a-\d]` and `[\d-a-z]` (without `u`) are no ranges: an a, a hyphen and the digits; the digits, a hyphen,
      // an a, a hyphen and a z.
      if (to !== null) ranges.push(0x2d, 0x2d);
      for (const part of to === null ? [from] : [from, to]) {
        if (typeof part === "number") ranges.push(part, part);
        else sets.push(part);
      }
    }
    let set: Chars = sorted(ranges);
    if (negated) {
      // What it leaves out must be certain: the ranges as written (ignoring case only takes more out).
      if (sets.some((s) => !s.exact)) return char(ANY);
      for (const s of sets) set = union(set, s.set);
      return char(complement(set));
    }
    if (ignoreCase) set = fold(set);
    for (const s of sets) set = union(set, s.set);
    return char(set);
  };

  /** A group; `at` is after its `(`. */
  const group = (): Node => {
    if (++depth > MAX_DEPTH) throw new Unknown();
    let lookaround = false;
    let behind = false;
    if (src[at] === "?") {
      const next = src[at + 1];
      if (next === ":") at += 2;
      else if (next === "=" || next === "!") {
        at += 2;
        lookaround = true;
      } else if (next === "<" && (src[at + 2] === "=" || src[at + 2] === "!")) {
        at += 3;
        lookaround = behind = true;
      } else if (next === "<") {
        const end = src.indexOf(">", at);
        if (end < 0) throw new Unknown();
        at = end + 1;
      } else throw new Unknown(); // inline flags, such as (?i:…)
    }
    const body = alternatives();
    if (src[at++] !== ")") throw new Unknown();
    depth--;
    return lookaround ? look(behind ? reversed(body) : body) : body;
  };

  const atom = (): Node => {
    const c = src[at++]!;
    switch (c) {
      case "(":
        return group();
      case "[":
        return charClass();
      case ".":
        return char(dotAll ? ANY : NOT_LINE_ENDS);
      case "^":
      case "$":
        assertions++;
        return EMPTY;
      case "\\": {
        const escaped = escape(false);
        return escaped === null ? EMPTY : typeof escaped === "number" ? one(escaped) : char(escaped.set);
      }
      case "*":
      case "+":
      case "?":
        throw new Unknown();
    }
    // Anything else is itself: without `u` also a `{` that starts no quantifier, a `}` and a `]`.
    return one(codeOf(c));
  };

  /** The quantifier at `at`, as [min, max], or null: `{` is one only as `{n}`, `{n,}` or `{n,m}`. */
  const quantifier = (): [number, number] | null => {
    const c = src[at];
    let min = 0;
    let max = Infinity;
    if (c === "*" || c === "+" || c === "?") {
      if (c === "+") min = 1;
      if (c === "?") max = 1;
      at++;
    } else if (c === "{") {
      let i = at + 1;
      const number = (): number => {
        const start = i;
        while (isDigit(src[i])) i++;
        return i > start ? Number(src.slice(start, i).join("")) : -1;
      };
      min = number();
      if (min < 0) return null;
      max = min;
      if (src[i] === ",") {
        i++;
        const most = number();
        max = most < 0 ? Infinity : most;
      }
      if (src[i] !== "}") return null;
      at = i + 1;
    } else return null;
    // Lazy or greedy, the matcher tries the same ways on an answer that doesn't match.
    if (src[at] === "?") at++;
    return [min, max];
  };

  const sequence = (): Node => {
    const items: Node[] = [];
    while (at < src.length && src[at] !== "|" && src[at] !== ")") {
      const before = assertions;
      const wideBefore = wide;
      const item = atom();
      const count = quantifier();
      if (count) {
        // Each round has its own assertions: the engine may write a repetition out, round by round.
        assertions = before + (assertions - before) * (count[1] === Infinity ? count[0] + 1 : count[1]);
        const written = count[1] <= WRITTEN_OUT ? count[1] : Math.min(count[0], WRITTEN_OUT) + 1;
        wide = wideBefore + (wide - wideBefore) * written;
      }
      items.push(count ? rep(item, count[0], count[1]) : item);
    }
    return cat(items);
  };

  function alternatives(): Node {
    const before = assertions;
    const options = [sequence()];
    let most = assertions;
    while (src[at] === "|") {
      at++;
      // The alternatives are different ways through the pattern: the one with the most assertions counts.
      assertions = before;
      options.push(sequence());
      most = Math.max(most, assertions);
    }
    assertions = most;
    return options.length === 1 ? options[0]! : alt(options);
  }

  const root = alternatives();
  if (at < src.length) throw new Unknown();
  return { root, backreference, crossesLines, assertions, wide, boundary };
}

// ── The check by shape ──────────────────────────────────────────────────────────────────────────────────────────────

function shapeRisk(node: Node): string | null {
  if (node.kind === "cat") {
    // The first characters of the unbounded repetitions that the one at hand follows directly.
    let open: Chars = [];
    for (const item of node.items) {
      const risk = shapeRisk(item);
      if (risk) return risk;
      const unbounded = item.kind === "rep" && item.max === Infinity;
      if (unbounded && overlaps(open, item.first)) return ADJACENT;
      if (unbounded) open = item.nullable ? union(open, item.first) : item.first;
      // Something optional that could match the same character keeps them adjacent (`\d*\d?\d*`).
      else if (!item.nullable || !overlaps(open, item.first)) open = [];
    }
    return null;
  }
  for (const item of node.items) {
    const risk = shapeRisk(item);
    if (risk) return risk;
  }
  if (node.kind === "rep" && node.max > 1) {
    const body = node.items[0]!;
    // A fixed count of a fixed body can't backtrack; any repetition of a body that varies can.
    if (body.varies) return NESTED;
    // `(x|y){2}` is two choices; more of them multiply.
    if (body.alternates && (node.min !== node.max || node.max > 2)) return ALTERNATIVES;
  }
  return null;
}

// ── The check by cost ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A count of steps as a polynomial in the length of the answer: [constant, × length, × length², anything higher].
 */
type Steps = readonly [number, number, number, number];

const NONE: Steps = [0, 0, 0, 0];
const ONCE: Steps = [1, 0, 0, 0];
const LENGTH: Steps = [0, 1, 0, 0];
const FOREVER: Steps = [0, 0, 0, Infinity];

const plus = (a: Steps, b: Steps): Steps => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];
const larger = (a: Steps, b: Steps): Steps => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
function times(a: Steps, b: Steps): Steps {
  const out = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      // Not 0 × Infinity.
      if (a[i]! > 0 && b[j]! > 0) out[Math.min(3, i + j)]! += a[i]! * b[j]!;
    }
  }
  return out as unknown as Steps;
}
const isOnce = (a: Steps): boolean => a[0] === 1 && a[1] === 0 && a[2] === 0 && a[3] === 0;

/**
 * What matching `node` costs when it starts at one place in the answer: `ways` is how many times the matcher can
 * get past it (each time, what follows is tried again), `work` the steps spent inside it.
 */
interface Cost {
  ways: Steps;
  work: Steps;
}

/**
 * The steps the whole pattern can take from one start, and whether the matcher has a real choice anywhere.
 *
 * A choice is real when two ways on can start with the same character; otherwise the next character decides, the
 * wrong way stops at once, and backtracking costs nothing. So the bound multiplies only at real choices: an option
 * or an optional part gives a few ways on, an unbounded repetition as many as the answer is long, and a repetition
 * of something that itself has several ways on has them over and over (unbounded: without end).
 */
function steps(root: Node): { total: Steps; choice: boolean } {
  let choice = false;

  /** `next` is what can come after `node`: the characters, and END. */
  const cost = (node: Node, next: Chars): Cost => {
    switch (node.kind) {
      case "char":
        return { ways: ONCE, work: ONCE };
      case "empty":
        return { ways: ONCE, work: NONE };
      case "look": {
        // Matched on its own, once per arrival, and never backtracked into.
        const inner = cost(node.items[0]!, END_ONLY);
        return { ways: ONCE, work: plus(plus(inner.work, inner.ways), ONCE) };
      }
      case "cat": {
        let ways = ONCE;
        let work = NONE;
        let after = next;
        for (let i = node.items.length - 1; i >= 0; i--) {
          const item = node.items[i]!;
          const c = cost(item, after);
          work = plus(c.work, times(c.ways, work));
          ways = times(c.ways, ways);
          after = item.nullable ? union(item.first, after) : item.first;
        }
        return { ways, work };
      }
      case "alt": {
        const costs = node.items.map((option) => cost(option, next));
        // What each option can go on with; one that matches nothing goes on with what comes after.
        const starts = node.items.map((option) => (option.nullable ? union(union(option.first, next), [NOTHING, NOTHING]) : option.first));
        let seen: Chars = [];
        let clash = false;
        for (const set of starts) {
          if (overlaps(seen, set)) clash = true;
          seen = union(seen, set);
        }
        let ways = NONE;
        let work = NONE;
        if (!clash) {
          for (const c of costs) {
            ways = larger(ways, c.ways);
            work = larger(work, c.work);
          }
        } else {
          choice = true;
          // For one next character, only the options that can start with it go on: take the worst character.
          const points = new Set<number>();
          for (const set of starts) for (let i = 0; i < set.length; i += 2) points.add(set[i]!);
          for (const point of points) {
            let waysHere = NONE;
            let workHere = NONE;
            starts.forEach((set, i) => {
              if (!has(set, point)) return;
              waysHere = plus(waysHere, costs[i]!.ways);
              workHere = plus(workHere, costs[i]!.work);
            });
            ways = larger(ways, waysHere);
            work = larger(work, workHere);
          }
        }
        return { ways, work: plus(work, [node.items.length, 0, 0, 0]) };
      }
      case "rep": {
        const body = node.items[0]!;
        const inner = cost(body, node.max > 1 ? union(body.first, next) : next);
        // A round of nothing (`(?:)*`) still counts as a step.
        const round = inner.work.some((n) => n > 0) ? inner.work : ONCE;
        // Once more, or go on: a choice when both can start with the same character.
        const again = node.min < node.max && (body.nullable || overlaps(body.first, next));
        if (again) choice = true;
        const single = isOnce(inner.ways);
        if (node.max === Infinity) {
          if (!single) return { ways: FOREVER, work: FOREVER };
          // A round takes at least `least` characters, so there are that many fewer rounds.
          return { ways: again ? LENGTH : ONCE, work: times([0, 1 / Math.max(1, body.least), 0, 0], round) };
        }
        // No more rounds than characters, unless a round can match nothing.
        const most = body.nullable ? node.max : Math.min(node.max, ANSWER);
        if (single) {
          const exits = Math.min(most - Math.min(node.min, most), ANSWER) + 1;
          return { ways: again ? [exits, 0, 0, 0] : ONCE, work: times([most, 0, 0, 0], round) };
        }
        // Every round multiplies the ways: 64 rounds of two ways are already far too many.
        if (most > 64) return { ways: FOREVER, work: FOREVER };
        let power = ONCE;
        let rounds = NONE;
        let exits = NONE;
        for (let k = 0; k < most; k++) {
          if (k >= node.min) exits = plus(exits, power);
          rounds = plus(rounds, power);
          power = times(power, inner.ways);
        }
        return { ways: again ? plus(exits, power) : power, work: times(rounds, round) };
      }
    }
  };

  const whole = cost(root, END_ONLY);
  return { total: plus(whole.work, whole.ways), choice };
}

/** The steps as one number, for an answer of the longest length. */
function weigh(total: Steps, choice: boolean, everyLine: boolean, crossesLines: boolean): number {
  if (total[3] > 0) return Infinity;
  // The steps for every character of the answer: the plain ones, and above them the whole ones.
  const each = Math.min(total[1], PLAIN) * SCAN + Math.max(0, total[1] - PLAIN);
  const scans = each * ANSWER + total[2] * ANSWER * ANSWER * SCAN;
  if (!everyLine) return total[0] + scans;
  // With the m flag the match is tried from every line start. When no part can match a line break, each try stays
  // within its line: the scans add up to those of one long line, and only the choices repeat.
  if (crossesLines) return (total[0] + scans) * ANSWER;
  return (choice ? total[0] * ANSWER : total[0]) + scans;
}

/**
 * Why the pattern is risky, or null when it is fine (or not a regular expression at all).
 *
 * `flags` are the flags it will run with, as for `new RegExp` (a validator's `i`, `m`, `s`, `u`): they change
 * what the pattern matches, and so what is slow (`a*A*x` with `i`, `\p{L}*\p{L}*x` with `u`, `.*a.*` with `m` and `s`).
 */
export function regexRisk(pattern: string, flags = ""): string | null {
  if (pattern.length > MAX_PATTERN || flags.includes("v")) return UNCHECKED;
  const unicode = flags.includes("u");
  try {
    new RegExp(pattern, unicode ? "u" : "");
  } catch {
    return null;
  }
  try {
    const { root, backreference, crossesLines, assertions, wide, boundary } = parse(
      pattern,
      unicode,
      flags.includes("i"),
      flags.includes("s"),
    );
    if (backreference) return BACKREFERENCE;
    if (assertions > MAX_ASSERTIONS) return ASSERTIONS;
    if (wide > 0 && (boundary || flags.includes("m")) && assertions + wide > MAX_ASSERTIONS) return SEARCH;
    const shape = shapeRisk(root);
    if (shape) return shape;
    const { total, choice } = steps(root);
    if (weigh(total, choice, false, crossesLines) > BUDGET) return AMBIGUOUS;
    if (flags.includes("m") && weigh(total, choice, true, crossesLines) > BUDGET) return EVERY_LINE;
    return null;
  } catch {
    // Syntax the engine takes and this parser doesn't know, or a tree too deep to walk.
    return UNCHECKED;
  }
}
