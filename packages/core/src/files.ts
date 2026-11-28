import type { FileAnswer } from "@kvesto/schema";

/** Encode a file as a base64 `data:` URL answer. Works in browsers, Node 20+, Bun and Deno. */
export async function fileToDataUrl(file: Blob & { name?: string }): Promise<FileAnswer> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const type = file.type || "application/octet-stream";
  return {
    name: file.name || "file",
    type: file.type,
    size: file.size,
    url: `data:${type};base64,${btoa(binary)}`,
  };
}

/**
 * Is this a link a file answer may carry: http(s), a `data:` URL, or a relative address? Anything else (such as
 * `javascript:`) is refused when answers are checked, and never shown as a link.
 */
export function isFileUrl(url: string): boolean {
  // Browsers drop tabs and line breaks anywhere in a URL and control characters before it: "java\nscript:" is a scheme.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, ""));
  return !scheme || ["http", "https", "data"].includes(scheme[1]!.toLowerCase());
}
