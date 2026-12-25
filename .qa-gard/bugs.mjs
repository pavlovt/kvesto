// The seeded bugs of measure.yml: for each, the fixed code as it is built and the code from before the fix. The test
// copy gets the old code as it loads (start.mjs); nothing on disk changes. Text that is no longer in the build stops
// the start, because a run without its bug would count as a bug that was not noticed.
export const BUGS = {
  "text-threshold": [["core/dist/logic.js", "if (na !== null && nb !== null)", "if (false)"]],
  "pattern-one-line": [["core/dist/validators.js", 're = flags.includes("m")', "re = false"]],
  "reached-not-shown": [["core/dist/summary-stream.js", "if (repeat ? logic.visiblePanels.has(repeat) : logic.visibleQuestions.has(id))", "if (true)"]],
  "approval-kept": [["server/dist/reviews.js", 'review.status === "rejected" || review.status === "in-review")', 'review.status === "rejected" || review.status === "in-review" || review.status === "approved")']],
  "suppressed-size": [["core/dist/report.js", "return { ...head, suppressed: true,", "return { ...head, base, suppressed: true,"]],
};

/** What to replace in which file for the bug named, or nothing without a name. */
export function editsOf(bug) {
  if (!bug) return [];
  if (!Object.hasOwn(BUGS, bug)) throw new Error(`KVESTO_SEEDED_BUG: there is no bug "${bug}" (${Object.keys(BUGS).join(", ")})`);
  return BUGS[bug].map(([file, fixed, old]) => ({ file, fixed, old }));
}

/** The source of the file at `path` (or `file:` URL) with the bug in it, or null when the bug is elsewhere. */
export function withBug(edits, path, source) {
  const mine = edits.filter((e) => path.replaceAll("\\", "/").endsWith(`packages/${e.file}`));
  if (!mine.length) return null;
  return mine.reduce((code, e) => {
    if (code.split(e.fixed).length !== 2) throw new Error(`${e.file} does not have this once, so the bug can't be put back: ${e.fixed}`);
    return code.replace(e.fixed, () => e.old);
  }, source);
}
