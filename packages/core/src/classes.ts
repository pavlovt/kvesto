/**
 * Extra classes for the renderer's markup (M70). The renderer keeps its `kv-` class names, and a class map adds
 * classes of a UI kit (Tailwind utilities, shadcn/ui tokens, …) to every element that has one of them:
 * `{ "kv-title": "text-2xl font-semibold" }`. A key that is not a plain class name is a CSS selector, for the form
 * controls that have no class of their own: `{ ".kv-question input[type=text]": "rounded-md border" }`. An element that
 * gains or loses a `kv-` class or an `aria-invalid`, `disabled` or `hidden` attribute gains or loses the classes that go with it, so a kit can style
 * states too.
 */

/** Extra classes, as a space-separated string, by `kv-` class name or by CSS selector. */
export type ClassMap = Record<string, string>;

const tokens = (value: unknown) => (typeof value === "string" ? value.split(/\s+/).filter(Boolean) : []);

/** Adds the map's classes to `root` and everything in it now and later. Returns a function that stops it. */
export function applyClassMap(root: HTMLElement, map: ClassMap): () => void {
  const added = new WeakMap<Element, Set<string>>();
  const selectors = Object.keys(map).filter((k) => !/^[\w-]+$/.test(k));
  const decorate = (el: Element) => {
    const wanted = new Set<string>();
    for (const c of Array.from(el.classList)) for (const t of tokens(Object.hasOwn(map, c) ? map[c] : undefined)) wanted.add(t);
    // Selectors are matched against the element's own classes, so the ones this map added don't count.
    for (const sel of selectors) if (el.matches(sel)) for (const t of tokens(map[sel])) wanted.add(t);
    const before = added.get(el);
    // Classes this map added earlier for a `kv-` class the element no longer has.
    if (before) for (const t of before) if (!wanted.has(t)) el.classList.remove(t);
    for (const t of wanted) if (!el.classList.contains(t)) el.classList.add(t);
    if (wanted.size) added.set(el, wanted);
    else added.delete(el);
  };
  const all = (el: Element) => {
    decorate(el);
    for (const child of Array.from(el.querySelectorAll("*"))) decorate(child);
  };
  all(root);
  const Observer = root.ownerDocument.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  if (!Observer) return () => {};
  const observer = new Observer((records) => {
    for (const r of records) {
      if (r.type === "attributes") decorate(r.target as Element);
      else for (const n of Array.from(r.addedNodes)) if (n.nodeType === 1) all(n as Element);
    }
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-invalid", "aria-checked", "aria-pressed", "aria-expanded", "disabled", "hidden"] });
  return () => observer.disconnect();
}
