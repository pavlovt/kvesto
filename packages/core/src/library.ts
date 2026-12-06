/**
 * The question library: questions and panels saved to reuse in other surveys. A library lives with a storage
 * (`SurveyStorage.listLibrary` and friends), per workspace on the server.
 */
import type { ElementInput } from "@kvesto/schema";

export interface LibraryItem {
  id: string;
  name: string;
  /** A question or a panel (with its questions), without conditions that point at other questions. */
  element: ElementInput;
  createdAt: string;
  createdBy?: string;
}

export interface LibraryStorage {
  listLibrary(): Promise<LibraryItem[]>;
  saveLibraryItem(input: { name: string; element: ElementInput }): Promise<LibraryItem>;
  deleteLibraryItem(id: string): Promise<void>;
}

/** The keys that hold a condition: they refer to other questions, which a survey that reuses the element may not have. */
const LOGIC_KEYS = ["visibleIf", "requiredIf", "enableIf", "resetIf"] as const;

/** A copy of an element for the library: conditions are removed (also inside a panel), as they point at questions of the survey it came from. */
export function libraryElement<E extends ElementInput>(element: E): E {
  const copy = structuredClone(element) as Record<string, unknown>;
  const clean = (el: Record<string, unknown>) => {
    for (const key of LOGIC_KEYS) delete el[key];
    if (Array.isArray(el.elements)) for (const child of el.elements as Record<string, unknown>[]) clean(child);
  };
  clean(copy);
  return copy as E;
}
