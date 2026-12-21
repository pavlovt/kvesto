/**
 * What a response remembers of which of its answers were personal (`pii`) when it was stored: the pure helpers the two
 * repositories share (the record's merge, the paths of a stored definition, and the per-survey union of what every
 * stored version of a survey ever held as personal, which stands in for the record on rows stored before it existed).
 */
import { piiPaths } from "@kvesto/core";
import type { Survey } from "@kvesto/schema";
import { sealedPaths, type Encryption } from "./encryption.js";

/** The sorted union of path lists; `null` and `undefined` are empty lists. */
export const mergeKeys = (...lists: (Iterable<string> | null | undefined)[]): string[] => [...new Set(lists.flatMap((l) => [...(l ?? [])]))].sort();

/**
 * The personal paths of a stored definition. A definition that can't be walked gives none and is logged, never thrown:
 * a damaged old version must not stop a response from being read.
 */
export function pathsOfDefinition(definition: unknown): string[] {
  if (!definition || typeof definition !== "object") return [];
  try {
    return piiPaths(definition as Survey);
  } catch (e) {
    console.error("[kvesto] a stored survey definition could not be read for its personal answers", e);
    return [];
  }
}

/**
 * What a stored response is known to have held that was personal: its own record, or for a row with none (stored before
 * the record existed) `legacy`, plus what is sealed in it, which was personal when it was written.
 */
export const knownKeys = (enc: Encryption | null, row: { piiKeys: string[] | null; answers: Record<string, unknown> | null }, legacy: Iterable<string>): string[] =>
  mergeKeys(row.piiKeys ?? legacy, enc ? sealedPaths(enc, row.answers) : []);

/** Where `legacyPaths` reads from. */
export interface LegacySource {
  /**
   * `null` when there is no such survey. Otherwise `stamp` is `v<version>@<when it was published>` once a version is
   * published, and `null` before (the draft is then the whole history).
   */
  head(surveyId: string): Promise<{ stamp: string | null } | null>;
  /** The draft (`surveys.definition`). */
  draft(surveyId: string): Promise<unknown>;
  /** The definition of every stored version. */
  versions(surveyId: string): Promise<unknown[]>;
}

/** How many surveys' unions are kept. */
const LEGACY_CACHE = 100;

/**
 * For a response with no record: every path that was personal in any stored version of its survey, or in the draft
 * while the survey has never been published. Versions never change, so a published survey's union is kept (per survey,
 * by the published version and when it was made: a publish always makes a new one, and a survey deleted and made again
 * has a different time). A draft is read each time it is needed, which is only for rows with no record.
 */
export function legacyPathsReader(source: LegacySource): (surveyId: string) => Promise<ReadonlySet<string>> {
  const kept = new Map<string, { stamp: string; paths: ReadonlySet<string> }>();
  return async (surveyId) => {
    const head = await source.head(surveyId);
    if (!head) return new Set();
    if (head.stamp === null) return new Set(pathsOfDefinition(await source.draft(surveyId)));
    const hit = kept.get(surveyId);
    if (hit?.stamp === head.stamp) return hit.paths;
    const paths: ReadonlySet<string> = new Set((await source.versions(surveyId)).flatMap(pathsOfDefinition));
    kept.delete(surveyId);
    if (kept.size >= LEGACY_CACHE) kept.delete(kept.keys().next().value!);
    kept.set(surveyId, { stamp: head.stamp, paths });
    return paths;
  };
}
