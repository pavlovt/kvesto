// Pieces shared by the property panel and the section components next to it.

// Editing works on survey JSON as authored, which may be mid-edit, so fields are read loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = Record<string, any>;

export const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
/** Names separated by commas, as a list (or undefined when empty). */
export const nameList = (text: string) => {
  const names = [...new Set(text.split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_-]+$/.test(s)))];
  return names.length ? names : undefined;
};

// Tailwind classes for the panel's own elements (prefixed `kv:`; see editor.css).
export const labelClass = "kv:grid kv:grid-cols-[6.5rem_1fr] kv:gap-[0.4rem] kv:items-center kv:text-[0.9rem]";
export const checkClass = "kv:grid kv:grid-cols-[auto_1fr] kv:gap-[0.4rem] kv:items-center kv:text-[0.9rem]";
export const fieldClass = "kv:font-inherit kv:text-[0.9rem] kv:py-1 kv:px-[0.4rem] kv:min-w-0";
export const buttonClass = "kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer kv:[justify-self:start]";
export const h3Class = "kv:text-[1rem] kv:[margin:0.25rem_0]";
export const h4Class = "kv:text-[0.9rem] kv:[margin:0.5rem_0_0]";
export const hintClass = "kv:text-ui-muted kv:text-[0.85rem]";
export const errorClass = "kv:text-ui-danger kv:text-[0.85rem] kv:m-0";
