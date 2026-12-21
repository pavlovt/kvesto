/**
 * `regexRisk` must refuse every pattern that can be slow on an answer (ReDoS). The checks here: the ways around it
 * that the fourth audit found (S2), the ordinary survey patterns it must keep accepting, and a generated set of
 * patterns, each of which is either refused or compiled and run on hostile answers, the way the runner runs it, and
 * timed.
 */
import { describe, expect, it } from "vitest";
import { MAX_PATTERN_LENGTH, regexRisk, SurveySchema } from "../src/index.js";

/** As `compile` in @kvesto/core's validators: the whole answer must match. */
const compile = (pattern: string, flags: string): RegExp => new RegExp(`^(?:${pattern})$`, flags);

/** Longest answer a pattern is run on: `MAX_PATTERN_ANSWER` in @kvesto/core's validators. */
const ANSWER = 2000;

// ── Hostile answers ─────────────────────────────────────────────────────────────────────────────────────────────────

/** What the answers repeat: the characters the generated patterns are made of, alone and mixed. */
const WORDS = ["a", "b", "ab", "ba", "aab", "A", "aA", "1", " ", "a ", "\n", "a\n", "a-", "\u03f4", "\u03d1\u03f4", "k\u212a", "s\u017f"];
/** What they end with: first what makes the match fail late. */
const TAILS = ["!", "\n", ""];
/**
 * Their lengths. The short ones grow slowly, so that a pattern that takes twice as long with every character is
 * caught while it still takes a second and not a year; the long ones catch what grows with a power of the length.
 */
const LENGTHS = [10, 13, 16, 19, 22, 25, 28, 31, 34, 37, 40, 44, 48, 52, 56, 64, 72, 100, 250, 700, ANSWER];

/** How long one match takes, in ms. The best of three when it looks slow: a pause of the machine is no slow pattern. */
function time(re: RegExp, answer: string, limit: number): number {
  let took = Infinity;
  for (let run = 0; run < 3 && took > limit; run++) {
    const start = performance.now();
    re.test(answer);
    took = Math.min(took, performance.now() - start);
  }
  return took;
}

/**
 * How long the engine takes to get the pattern ready, in ms: it compiles it on the first match and again, to faster
 * code, on the second, and both once more for the first answer that has a character outside Latin-1. The engine
 * keeps what it has compiled, so every run wraps the pattern in one more group.
 */
function prepared(pattern: string, flags: string, limit: number): number {
  let took = Infinity;
  for (let run = 0; run < 3 && took > limit; run++) {
    const re = compile(`${"(?:".repeat(run + 1)}${pattern}${")".repeat(run + 1)}`, flags);
    const start = performance.now();
    re.test("a");
    re.test("a");
    re.test("\u03f4a");
    re.test("\u03f4a");
    took = Math.min(took, performance.now() - start);
  }
  return took;
}

/**
 * The longest time in ms the pattern takes on one hostile answer, and that answer. It stops at the first answer
 * that takes more than `limit`, and once the pattern has had `budget` ms in all (the patterns at the edge of what
 * the checker accepts take some ms on every answer).
 */
function slowest(pattern: string, flags: string, limit: number, budget = 200): { ms: number; on: string } {
  const re = compile(pattern, flags);
  const started = performance.now();
  let ms = 0;
  let on = "";
  for (const word of WORDS) {
    for (const tail of TAILS) {
      for (const length of LENGTHS) {
        const took = time(re, word.repeat(Math.max(1, Math.floor((length - tail.length) / word.length))) + tail, limit);
        if (took > ms) {
          ms = took;
          on = `${JSON.stringify(word)} × ${length} + ${JSON.stringify(tail)}`;
        }
        if (took > limit || performance.now() - started > budget) return { ms, on };
      }
    }
  }
  return { ms, on };
}

// ── Generated patterns ──────────────────────────────────────────────────────────────────────────────────────────────

/** Random numbers from a seed (mulberry32): a failure names the pattern, and the same run makes it again. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Generated {
  pattern: string;
  flags: string;
}

const FLAGS = ["", "", "", "i", "m", "s", "u", "iu", "ms", "imsu"];

function generator(seed: number): Record<"any" | "shaped" | "assertions" | "wide", () => Generated> {
  const rnd = random(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(rnd() * from.length)]!;

  // Anything: sequences, groups, alternatives, lookarounds and quantifiers over a few characters and classes.
  const ATOMS = [
    "a", "a", "a", "b", "b", "A", "1", " ", "[ab]", "[ab]", "[^b]", "[a-c]", ".", ".", "\\w", "\\w", "\\d", "\\s", "\\S", "[]", "[^]", "[^]",
    "\\p{L}", "\\u{61}", "[^\\d-a-z]", "[\\w-]", "\\b", "^", "$", "(?=a)", "(?!b)", "(?<=a)", "\\n", "[^\\W_]", "aa", "ab", "ba",
  ];
  const QUANTIFIERS = [
    "*", "*", "+", "+", "?", "?", "{2}", "{2}", "{3}", "{0,2}", "{1,3}", "{2,}", "{10}", "{30}", "{0,30}", "*?", "+?", "??", "{64}", "{65}", "{2000}",
  ];
  const OPENINGS = ["(", "(?:", "(?:", "(?=", "(?!", "(?<=", "(?<!"];
  /** Atoms a quantifier can follow as they are; the others are several characters, and get a group. */
  const WHOLE = /^(\\.|\\p\{L\}|\\u\{61\}|\[.*\]|\(.*\))$/s;
  const sequence = (depth: number): string => {
    let out = "";
    const parts = 1 + Math.floor(rnd() * 4);
    for (let i = 0; i < parts; i++) {
      let atom: string;
      if (depth < 3 && rnd() < 0.3) {
        let inner = sequence(depth + 1);
        if (rnd() < 0.45) inner += "|" + sequence(depth + 1) + (rnd() < 0.2 ? "|" + sequence(depth + 1) : "");
        atom = pick(OPENINGS.slice(0, rnd() < 0.08 ? 7 : 3)) + inner + ")";
      } else atom = pick(ATOMS);
      const quantifier = rnd() < 0.45 ? pick(QUANTIFIERS) : "";
      out += (quantifier && atom.length > 1 && !WHOLE.test(atom) ? `(?:${atom})` : atom) + quantifier;
    }
    return out;
  };

  // The shapes that are slow when a checker misses them: a choice under a count, or many choices in a row, behind
  // the things a checker can misread (an empty class, a class that reads as a range, an escape with braces, a
  // letter that matches another only when case is ignored).
  const CHARS = ["a", "[ab]", ".", "\\w", "[^]", "[^b]", "A", "\\p{L}", "[^\\d-b-z]", "\\S", "[a-c]", "\u03f4", "\u03d1", "k", "\u212a", "s", "\u017f"];
  const char = (): string => pick(CHARS);
  const shaped = (): string => {
    const count = pick([2, 3, 12, 20, 25, 30, 40, 64, 65, 100]);
    const quantifier = pick(["*", "+", `{${count}}`, `{0,${count}}`, `{${count},}`, "{2}", "?"]);
    const before = pick(["", "", "[]", "[^]", "[^]*", "\\p{L}", "\\u{61}", "[]|", "(?=a)", "\\b", "x{0}", "[\\d-a-z]"]);
    const after = pick(["", "", "$", "b", "!", "[]", "\\b", "c?"]);
    const body = pick([
      () => `${char()}|${char()}${char()}`,
      () => `${char()}|${char()}`,
      () => `${char()}${char()}|${char()}`,
      () => `${char()}?${char()}`,
      () => `${char()}${pick(["*", "+", "?", "{1,2}"])}`,
      () => `${char()}*${char()}*`,
      () => `${char()}|${char()}?`,
      () => `(?:${char()}|${char()}${char()})${pick(["", "{2}"])}`,
      () => `${char()}${char()}`,
      () => `${char()}|`,
      () => `(?=${char()}*)${char()}`,
    ])();
    const group = pick(["(", "(?:"]) + body + ")";
    return pick([
      () => before + group + quantifier + after,
      () => before + (group + pick(["", "?", "{2}"])).repeat(pick([2, 8, 16, 24, 30])) + after,
      () => before + (char() + "?").repeat(pick([4, 12, 20, 30])) + after,
      () => before + (char() + "*" + pick(["", "b", "1", " "])).repeat(pick([2, 3, 4, 5])) + after,
      () => before + `(${group}${pick(["{2}", "{3}", "+"])})${pick(["{2}", "{3}", "{8}"])}` + after,
      () => before + `((${group}{2}){2}){2}`.repeat(pick([1, 2, 3])) + after,
    ])();
  };

  // What takes no character, one after the other: the engine is slow to compile a row of some of them.
  const NOTHING = [
    "\\b", "\\b", "\\B", "^", "$", "$", "(?=a)", "(?!a)", "(?<=a)", "(?<!a)", "(?:)", "x{0}", "()", "[]?", "a?", "\\n?", "\\b|\\B", "\\b|", "^|$", "(?=\\b)", "\\b\\B",
  ];
  const assertions = (): string => {
    const kinds = [pick(NOTHING), pick(NOTHING), pick(NOTHING)].slice(0, 1 + Math.floor(rnd() * 3));
    const openings = [pick(["(?:", "(", "(?:", ""]), pick(["(?:", "(?:", ""])];
    const count = pick([3, 6, 9, 11, 12, 14, 16, 18]);
    let out = pick(["", "", "a", ".*"]);
    for (let i = 0; i < count; i++) {
      const kind = kinds[i % kinds.length]!;
      const opening = openings[i % openings.length]! || (kind.includes("|") ? "(?:" : "");
      out += (opening ? opening + kind + ")" : kind) + pick(["", "", "", "", "{2}", "?"]);
    }
    return out + pick(["", "", "a", ".*", "\\w+"]);
  };

  // Sets with characters outside the BMP, behind a word boundary or with the m flag: with the u flag the engine is
  // slow to compile a row of those too. No more than ten parts, so that a pattern let through takes seconds.
  const HALVES = [".", "[^a]", "\\W", "\\S", "\\D", "[^]", "[^\\u{1F600}]", "[\\ud800-\\udbff]", "\\u{1F600}", "[a\\u{1F600}]"];
  const RANGES = [
    "\\p{L}", "\\P{L}", "[^\\p{L}]", "[\\p{L}\\p{N}]", "[^\\p{L}\\p{N}]", "\\P{Cn}", "\\p{Lu}", "\\p{Emoji}", "[\\p{L}' -]",
    "[^\\u{10000}\\u{10800}\\u{11000}\\u{20000}]",
  ];
  const PLAIN = ["a", "\\w", "\\d", "[a-z]", "é", "\\s", "\\n", "ſ"];
  const HOLDS = ["\\b", "\\B", "^", "$", "(?:\\b)", "(?:$)", "(?=a)", "(?<=a)", "(?:\\b|\\B)", "(?!\\p{L})", "(?:)"];
  const wide = (): string => {
    const one = (): string => (rnd() < 0.35 ? pick(HALVES) : rnd() < 0.6 ? pick(RANGES) : pick(PLAIN));
    const part = (): string =>
      pick([
        () => pick(HOLDS),
        () => pick(HOLDS),
        one,
        one,
        one,
        () => one() + pick(["?", "+", "{2}", "{3}", "{4}", "{2,}", "{3,20}"]),
        () => `(?:${one()}|${one()})`,
        () => `(?:${one()}${one()})${pick(["", "?", "{2}", "{4}"])}`,
      ])();
    const repeated = rnd() < 0.4 ? part() : null;
    let out = "";
    for (let i = pick([2, 4, 6, 8, 9, 10]); i > 0; i--) out += repeated !== null && rnd() < 0.8 ? repeated : part();
    return out;
  };

  return {
    any: () => ({ pattern: sequence(0), flags: pick(FLAGS) }),
    shaped: () => ({ pattern: shaped(), flags: pick(FLAGS) }),
    assertions: () => ({ pattern: assertions(), flags: pick(FLAGS) }),
    wide: () => ({ pattern: wide(), flags: pick(["u", "u", "mu", "mu", "imsu", "imu", "iu", "m", ""]) }),
  };
}

/**
 * One character written in many ways, some of which are easy to misread: a class that looks like a range and is
 * none, escapes with braces and in octal, letters that match another letter only when case is ignored.
 */
const ONE = [
  "a", "b", "A", "1", " ", "-", "z", "k", "s", "\u212a", "\u017f", "\u03f4", "\u03d1", "\u03b8",
  "[ab]", "[^b]", "[a-c]", "[]", "[^]", ".", "\\w", "\\W", "\\d", "\\D", "\\s", "\\S", "\\n", "[^\\W_]", "[^\\S]", "[^\\D]",
  "[\\d-a-z]", "[^\\d-b-z]", "[a-\\d]", "[\\w-a]", "[+--]", "[\\b-\\n]", "\\p{L}", "\\P{L}", "[^\\p{L}]", "\\u{61}", "\\x61", "\\u0061", "\\141", "[\\141]", "\\u212a", "\\cJ",
];
/**
 * The characters to try them on: Latin, Greek and Cyrillic, the letter-like symbols (the Kelvin sign is one), and a
 * few from elsewhere.
 */
const POINTS = [[0, 0x52f], [0x1e00, 0x1fff], [0x2000, 0x214f], [0x3000, 0x3000], [0xfeff, 0xfeff], [0x10400, 0x1044f], [0x1f600, 0x1f600]].flatMap(
  ([from, to]) => Array.from({ length: to! - from! + 1 }, (_, i) => String.fromCodePoint(from! + i)),
);

/** The characters of `POINTS` that `one` matches, as the engine has it; null when it is no pattern with these flags. */
function matched(one: string, flags: string): Set<string> | null {
  try {
    const re = compile(one, flags);
    return new Set(POINTS.filter((point) => re.test(point)));
  } catch {
    return null;
  }
}

/**
 * `count` choices between two of `ONE` in a row. Thirty of them are a billion ways through thirty characters that
 * both match, and one way when no character matches both, which is the only case in which the checker may accept
 * them.
 */
function choices(x: string, y: string, count = 30): string {
  const plain = `(?:${x}|${y})`.repeat(30);
  return plain.length <= MAX_PATTERN_LENGTH ? `(?:${x}|${y})`.repeat(count) : `(?:${x}|${y}){2}`.repeat(Math.ceil(count / 2));
}

/**
 * The longest time in ms that choices between `x` and `y` take on `character` repeated, with one character too
 * many. The engine refuses an answer shorter than the pattern at once, so it is the number of choices that grows
 * here, as slowly as the lengths in `slowest`.
 */
function slowestChoices(x: string, y: string, flags: string, character: string, limit: number): number {
  let ms = 0;
  for (const count of [12, 16, 20, 22, 24, 26, 28, 30]) {
    ms = Math.max(ms, time(compile(choices(x, y, count), flags), character.repeat(count) + "!", limit));
    if (ms > limit) break;
  }
  return ms;
}

/** As the schema sees it: a pattern the engine takes, of at most `MAX_PATTERN_LENGTH` characters. */
function usable({ pattern, flags }: Generated): boolean {
  if (pattern.length > MAX_PATTERN_LENGTH) return false;
  try {
    new RegExp(pattern, flags);
    return true;
  } catch {
    return false;
  }
}

// ── The tests ───────────────────────────────────────────────────────────────────────────────────────────────────────

describe("regexRisk: the ways around it of the fourth audit (S2)", () => {
  it.each([
    // `[]` and `[^]` are whole classes in JavaScript: what follows them is read as usual.
    ["[^](a+)+", ""],
    ["[](a+)+", ""],
    ["[^](a+)+$", ""],
    ["[]|(a+)+", ""],
    ["[^]]](a+)+", ""],
    // A fixed count of a group with alternatives multiplies the ways as well as a varying one.
    ["(a|aa){30}", ""],
    ["(?:a|aa){3}", ""],
    ["(a|aa){2}(a|aa){2}(a|aa){2}(a|aa){2}(a|aa){2}(a|aa){2}(a|aa){2}(a|aa){2}(a|aa){2}(a|aa){2}", ""],
    ["((((a|aa){2}){2}){2}){2}((((a|aa){2}){2}){2}){2}", ""],
    // `\p{L}` and `\u{…}` are one atom each with the u flag.
    ["\\p{L}*\\p{L}*x", "u"],
    ["(\\p{L}+)+", "u"],
    ["(?:\\p{L}|\\p{Lu}){30}", "u"],
    ["\\u{61}*\\u{61}*x", "u"],
    ["(\\u{61}+)+", "u"],
    // … and without it `\p{L}+` is `p{L}+` and `\u{61}` is 61 times u, as the engine reads them.
    ["(\\p{L}+)+", ""],
    ["(\\u{2,})+", ""],
  ])("refuses %s with the flags '%s'", (pattern, flags) => {
    expect(regexRisk(pattern, flags)).not.toBeNull();
  });

  it.each([
    ["\\p{L}+", "u"],
    ["\\p{L}{2,}", "u"],
    ["[\\p{L}\\p{M}' -]{2,50}", "u"],
    ["\\p{Lu}\\p{Ll}+ \\p{Lu}\\p{Ll}+", "u"],
    ["\\u{1F600}+", "u"],
    ["\\p{L}+", ""],
    ["\\u{61}", ""],
    ["[]", ""],
    ["[^]*", ""],
    ["[^]]+", ""],
    ["(a|aa){2}", ""],
  ])("accepts %s with the flags '%s'", (pattern, flags) => {
    expect(regexRisk(pattern, flags)).toBeNull();
  });
});

describe("regexRisk: what the engine reads differently from how it looks", () => {
  it.each([
    // `[\d-a-z]` is the digits, a hyphen, an a, a hyphen and a z: not the letters a to z.
    ["[^\\d-a-z]*b*x", ""],
    ["(?:kK|[^\\d-b-z]){2}".repeat(20), ""],
    ["[\\d-a]*-*x", ""],
    // With i a letter also matches its other case, and with iu what folds to the same letter.
    ["a*A*x", "i"],
    ["(?:a|A)".repeat(30), "i"],
    ["(?:k|\\u212a)".repeat(30), "iu"],
    ["(?:s|\\u017f)".repeat(30), "iu"],
    ["(?:\\u03f4|\\u03d1)".repeat(30), "iu"],
    ["\\u03f4*\\u03d1*x", "iu"],
    ["(?:\\u01c4|\\u01c5)".repeat(30), "i"],
    ["[a-z]*\\u212a*x", "iu"],
    // With m the match is tried from every line; with s the dot takes the line breaks too.
    ["[^]*a[^]*", "m"],
    [".*a.*", "ms"],
    // Lookarounds are run wherever the match gets to.
    ["(?=(a+)+b)a*", ""],
    ["(?<=(a|aa){30})b", ""],
  ])("refuses %s with the flags '%s'", (pattern, flags) => {
    expect(regexRisk(pattern, flags)).not.toBeNull();
  });

  it.each([
    ["(?:a|A)".repeat(30), ""],
    ["a*A*x", ""],
    ["[^\\d-a-z]*-*x", ""],
    ["[^\\W_]+@[^\\W_]+", ""],
    [".*a.*", "m"],
  ])("accepts %s with the flags '%s'", (pattern, flags) => {
    expect(regexRisk(pattern, flags)).toBeNull();
  });

  it("counts the choices behind a repetition as whole steps", () => {
    // 1024 ways on, tried from every character of the answer: millions of steps, 25 to 125 ms.
    expect(regexRisk("[^]*" + "a?".repeat(11) + "\\b")).not.toBeNull();
    expect(regexRisk("[^]*" + "\\p{L}?".repeat(12) + "\\b", "iu")).not.toBeNull();
    expect(regexRisk("[^]*a?a?a?a?")).toBeNull();
    // The naive e-mail pattern grows with the cube of the length: 0.6 s on "@.@.@.…".
    expect(regexRisk("\\S+@\\S+\\.\\S+")).not.toBeNull();
    expect(regexRisk(".+@.+")).toBeNull();
  });
});

describe("regexRisk: what the engine is slow to compile", () => {
  // V8 writes the code after a word boundary twice, and with the m flag looks twice at what follows a `$`: a row
  // of them takes twice as long with each, on any answer, and can end the process. With the u flag it also takes
  // long over sets with characters outside the BMP, behind a word boundary or with the m flag.
  it.each([
    ["\\b" + "[^\\p{L}\\p{N}]".repeat(8), "u"],
    ["\\P{L}".repeat(8), "mu"],
    ["\\p{L}{2}".repeat(4), "mu"],
    ["(?:\\p{L}|\\P{L})".repeat(8), "imsu"],
    ["(?:.|\\W)".repeat(8), "imsu"],
    ["(?:\\b)".repeat(10) + ".".repeat(8), "imsu"],
    ["(?:\\b.)".repeat(10), "imsu"],
    ["(?:\\b)".repeat(8) + "\\P{L}".repeat(5), "mu"],
    ["\\P{L}\\P{L}(?:\\b|\\B)" + "\\P{L}".repeat(8), "u"],
    ["[^\\u{10000}\\u{10800}\\u{11000}\\u{20000}]".repeat(8), "mu"],
    ["\\b\\p{L}+\\b \\b\\p{L}+\\b \\b\\p{L}+\\b", "u"],
    ["(?:\\b)".repeat(20), ""],
    ["(?:\\b)".repeat(20), "m"],
    ["(?:\\B)".repeat(11), "u"],
    ["(?:\\b)\\b".repeat(8), ""],
    ["\\b(?:)".repeat(11), ""],
    ["\\bx{0}".repeat(11), ""],
    ["(?:\\b)(?:^)".repeat(6), "m"],
    ["(?:$)".repeat(30) + "\\w+", "m"],
    ["($)".repeat(11) + "a", "m"],
    ["(?:$\\n?)".repeat(11) + "a", "m"],
    ["(?:^|$|\\b)".repeat(11) + "a", ""],
    ["(?:\\b[a-z]{3}\\b){6}", ""],
    ["(?:(?:\\b){2}){2}(?:(?:\\b){2}){2}(?:\\B){3}", ""],
    ["(?=\\b\\b\\b\\b\\b\\b)(?<=\\b\\b\\b\\b\\b\\b)", ""],
  ])("refuses %s with the flags '%s'", (pattern, flags) => {
    expect(regexRisk(pattern, flags)).not.toBeNull();
  });

  it.each([
    ["\\bfoo\\b", ""],
    ["\\b\\w+\\b \\b\\w+\\b \\b\\w+\\b", ""],
    ["^foo$|^bar$|^baz$|^qux$|^quux$|^quuux$", ""],
    ["^\\w+$\\n^\\w+$\\n^\\w+$", "m"],
    ["(?=^.{8,}$)(?=.*\\d)(?=.*[a-z]).*", ""],
    ["(?:\\b[a-z]{3}\\b){5}", ""],
    ["(?:\\b)".repeat(10), "m"],
    ["(?:\\b){0}".repeat(30), ""],
    ["[\\b]{30}", ""],
    ["\\p{L}".repeat(40), "u"],
    ["[^\\p{L}\\p{N}]".repeat(16), "iu"],
    ["\\b\\p{L}+\\b", "u"],
    ["\\b\\p{Lu}\\p{Ll}+\\b", "u"],
    ["[\\p{L}\\p{M}' -]{2,60}", "mu"],
    ["\\p{Lu}\\p{Ll}{1,30}", "mu"],
    ["^.{3,50}$", "mu"],
    ["\\b" + ".".repeat(8), "u"],
    ["\\b" + "\\w".repeat(40), "imsu"],
  ])("accepts %s with the flags '%s'", (pattern, flags) => {
    expect(regexRisk(pattern, flags)).toBeNull();
    expect(prepared(pattern, flags, 100)).toBeLessThan(100);
  });
});

describe("regexRisk: ordinary survey patterns stay accepted", () => {
  it.each([
    ["[A-Z]{2}\\d{4}", ""],
    ["\\d{3}-\\d{4}", ""],
    ["[^@\\s]+@[^@\\s]+", ""],
    ["[^@\\s]+@[^@\\s]+\\.[^@\\s]+", ""],
    ["[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}", ""],
    [".+@.+", ""],
    ["(ab|cd)?x", ""],
    ["(foo)+", ""],
    ["(?:[0-9]{2}){3}", ""],
    ["(?:https?://)?example\\.com", ""],
    ["https?://\\S+", ""],
    ["^[A-Z]{3}$", ""],
    ["^\\+?\\d{7,15}$", ""],
    ["\\+?[0-9 ()-]{7,20}", ""],
    ["\\d{3}[- ]?\\d{3}[- ]?\\d{4}", ""],
    ["\\(\\d{3}\\) \\d{3}-\\d{4}", ""],
    ["\\d{4}-\\d{2}-\\d{2}", ""],
    ["\\d{1,2}/\\d{1,2}/\\d{4}", ""],
    ["\\d{2}:\\d{2}(:\\d{2})?", ""],
    ["([01]\\d|2[0-3]):[0-5]\\d", ""],
    ["[A-Z]{1,2}\\d[A-Z\\d]? ?\\d[A-Z]{2}", "i"],
    ["\\d{5}(-\\d{4})?", ""],
    ["#?([0-9a-f]{3}|[0-9a-f]{6})", "i"],
    ["[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}", "i"],
    ["[A-Z]{2}\\d{2}[A-Z0-9]{11,30}", ""],
    ["\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}", ""],
    ["[a-z0-9_-]{3,16}", ""],
    ["[^\\W_]+", ""],
    ["\\d+(\\.\\d{1,2})?", ""],
    ["-?\\d+(?:[.,]\\d+)?", ""],
    ["[1-9]\\d{0,2}(,\\d{3})?", ""],
    ["(yes|no|maybe)", "i"],
    ["[A-Z][a-z]+ [A-Z][a-z]+", ""],
    ["[a-zA-Z]+(?: [a-zA-Z]+)?", ""],
    ["[\u0410-\u042f\u0430-\u044f]+", "i"],
    ["\\p{L}+", "u"],
    ["(?=.*\\d)(?=.*[a-z])(?=.*[A-Z]).{8,}", ""],
    [".*\\d.*", ""],
    [".*a.*b", ""],
    ["\\s*\\S.*", ""],
    ["\\s*\\d+\\s*", ""],
    ["[^<>]*", ""],
    ["[\\s\\S]*", ""],
    [".{1,100}", ""],
    ["[a-z ]+", "im"],
    ["[A-Z]+\\d*", "m"],
  ])("accepts %s with the flags '%s'", (pattern, flags) => {
    expect(regexRisk(pattern, flags)).toBeNull();
    expect(prepared(pattern, flags, 100)).toBeLessThan(100);
    expect(slowest(pattern, flags, 100).ms).toBeLessThan(100);
  });
});

describe("regexRisk in the schema", () => {
  const survey = (pattern: string, flags?: string) => ({
    schemaVersion: 1,
    id: "r",
    title: "R",
    pages: [{ id: "p", elements: [{ id: "t", type: "text", title: "T", validators: [{ type: "pattern", pattern, ...(flags !== undefined ? { flags } : {}) }] }] }],
  });

  it("refuses the audit's patterns", () => {
    for (const pattern of ["[^](a+)+", "[](a+)+", "(a|aa){30}"]) expect(SurveySchema.safeParse(survey(pattern)).success, pattern).toBe(false);
    expect(SurveySchema.safeParse(survey("[^]*")).success).toBe(true);
  });

  it("checks the pattern with the validator's flags", () => {
    const thirty = "(?:a|A)".repeat(30);
    expect(SurveySchema.safeParse(survey(thirty)).success).toBe(true);
    const ignoringCase = SurveySchema.safeParse(survey(thirty, "i"));
    expect(ignoringCase.success).toBe(false);
    expect(ignoringCase.error?.issues[0]?.path).toEqual(["pages", 0, "elements", 0, "validators", 0, "pattern"]);

    expect(SurveySchema.safeParse(survey("\\p{L}*\\p{L}*x")).success).toBe(true);
    expect(SurveySchema.safeParse(survey("\\p{L}*\\p{L}*x", "u")).success).toBe(false);
    expect(SurveySchema.safeParse(survey("\\p{L}{2,}", "u")).success).toBe(true);

    expect(SurveySchema.safeParse(survey("[^]*a[^]*")).success).toBe(true);
    expect(SurveySchema.safeParse(survey("[^]*a[^]*", "m")).success).toBe(false);
  });

  it("reports flags that are no flags, and does not throw on them", () => {
    expect(SurveySchema.safeParse(survey("[a-z]+", "x")).success).toBe(false);
    expect(SurveySchema.safeParse(survey("[a-z]+", "v")).success).toBe(false);
    expect(SurveySchema.safeParse(survey("[a-z]+", 5 as unknown as string)).success).toBe(false);
    expect(SurveySchema.safeParse(survey("(a+)+", "x")).success).toBe(false);
  });
});

describe("regexRisk on generated patterns", () => {
  /** An accepted pattern may take this long (ms) on one answer; the checker's own budget is some 15 ms. */
  const LIMIT = 250;

  it("the hostile answers do find a slow pattern", () => {
    // The audit's three, run: the time grows four times with every two characters.
    for (const pattern of ["(a+)+", "[^](a+)+", "(a|aa){30}"]) expect(slowest(pattern, "", 10).ms, pattern).toBeGreaterThan(10);
    // … and so do thirty choices between two characters that are the same one for the engine.
    expect(slowestChoices("a", "[ab]", "", "a", 10)).toBeGreaterThan(10);
    expect(slowestChoices("[^\\d-b-z]", "k", "", "k", 10)).toBeGreaterThan(10);
    expect(slowestChoices("\\u03f4", "\\u03d1", "iu", "\u03f4", 10)).toBeGreaterThan(10);
    expect(slowestChoices("a", "b", "", "a", 10)).toBeLessThan(10);
    // … and thirteen word boundaries in a row are slow before any answer is looked at, and so are, with the u flag,
    // seven sets of letters behind one.
    expect(prepared("(?:\\b)".repeat(13), "m", 5)).toBeGreaterThan(5);
    expect(prepared("\\b" + "\\P{L}".repeat(7), "u", 5)).toBeGreaterThan(5);
  });

  it("thirty choices between two characters are refused when one character matches both", () => {
    const accepted: string[] = [];
    let refused = 0;
    let apart = 0;
    for (const flags of ["", "i", "u", "iu"]) {
      const sets = new Map(ONE.map((one) => [one, matched(one, flags)]));
      for (const x of ONE) {
        for (const y of ONE) {
          const [inX, inY] = [sets.get(x), sets.get(y)];
          if (!inX || !inY) continue;
          const both = [...inX].find((point) => inY.has(point));
          const risk = regexRisk(choices(x, y), flags);
          if (both === undefined) apart += risk === null ? 1 : 0;
          else if (risk === null) accepted.push(`${x} and ${y} with the flags '${flags}' both match ${JSON.stringify(both)}`);
          else refused++;
        }
      }
    }
    expect(accepted).toEqual([]);
    // Enough of both, or the test checks nothing: pairs to refuse, and pairs with nothing in common that are accepted.
    expect(refused).toBeGreaterThan(1000);
    expect(apart).toBeGreaterThan(1000);
  });

  it("no pattern is accepted and slow", { timeout: 300_000 }, () => {
    const { any, shaped, assertions, wide } = generator(20261220);
    const slow: string[] = [];
    let accepted = 0;
    let refused = 0;
    for (let i = 0; i < 4000 && slow.length < 5; i++) {
      const made = [any, shaped, assertions, wide][i % 4]!();
      if (!usable(made)) continue;
      if (regexRisk(made.pattern, made.flags) !== null) {
        refused++;
        continue;
      }
      accepted++;
      const ready = prepared(made.pattern, made.flags, LIMIT);
      if (ready > LIMIT) {
        slow.push(`/${made.pattern}/${made.flags} took ${Math.round(ready)} ms to compile`);
        continue;
      }
      const { ms, on } = slowest(made.pattern, made.flags, LIMIT);
      if (ms > LIMIT) slow.push(`/${made.pattern}/${made.flags} took ${Math.round(ms)} ms on ${on}`);
    }
    expect(slow).toEqual([]);
    // Enough of both, or the test checks nothing.
    expect(accepted).toBeGreaterThan(400);
    expect(refused).toBeGreaterThan(400);
  });
});
