/**
 * What the JSON tab may commit to the document. The document takes invalid surveys on purpose (mid-edit states, and
 * the schema's issues are shown, not enforced), but the panels walk `pages` and `elements` and key them by id: text
 * without them, or with an id used twice (a pasted question), would break them. Such text stays a draft in the JSON tab.
 */
import type { Translate } from "../labels.js";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Null when `json` can be committed: an object with pages and elements, each with an id, and no id used twice; else why not. */
export function validateDraft(json: unknown, t: Translate): string | null {
  if (!isObject(json)) return t("editor.draftNotObject");
  if (!Array.isArray(json.pages)) return t("editor.draftNoPages");
  const pageIds = new Set<string>();
  const elementIds = new Set<string>();
  const walk = (list: unknown[], at: string): string | null => {
    for (const [i, el] of list.entries()) {
      const path = `${at}.elements[${i}]`;
      if (!isObject(el) || typeof el.id !== "string") return t("editor.draftElement", { path });
      if (elementIds.has(el.id)) return t("editor.draftDuplicate", { id: el.id, path });
      elementIds.add(el.id);
      if (el.type === "panel") {
        if (!Array.isArray(el.elements)) return t("editor.draftContainer", { path });
        const inner = walk(el.elements, path);
        if (inner) return inner;
      }
    }
    return null;
  };
  for (const [i, page] of json.pages.entries()) {
    const path = `pages[${i}]`;
    if (!isObject(page) || typeof page.id !== "string" || !Array.isArray(page.elements)) return t("editor.draftContainer", { path });
    if (pageIds.has(page.id)) return t("editor.draftDuplicate", { id: page.id, path });
    pageIds.add(page.id);
    const inner = walk(page.elements, path);
    if (inner) return inner;
  }
  return null;
}
