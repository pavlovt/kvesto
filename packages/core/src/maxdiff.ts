/**
 * The sets of a MaxDiff question (M55): `sets` lists of `perSet` different options. Each option is shown about
 * equally often (the options shown least so far come first), in an order that only the seed decides, so the same
 * seed always gives the same sets.
 */
import { seededOrder } from "./random.js";

export function maxdiffDesign(values: readonly string[], sets: number, perSet: number, seed: string): string[][] {
  const shown = new Map(values.map((v) => [v, 0]));
  const design: string[][] = [];
  for (let n = 1; n <= sets; n++) {
    // A seeded shuffle first, so options with the same count come in a different order each time.
    const byCount = seededOrder(values, `${seed}:maxdiff:${n}`).sort((a, b) => shown.get(a)! - shown.get(b)!);
    const set = byCount.slice(0, Math.min(perSet, values.length));
    for (const v of set) shown.set(v, shown.get(v)! + 1);
    // The order they appear in on the page.
    design.push(seededOrder(set, `${seed}:maxdiff:order:${n}`));
  }
  return design;
}
