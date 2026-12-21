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
 * Is this a link a file answer may carry: http(s), a base64 `data:` URL with a media type (what `fileToDataUrl`
 * makes), or a path on the same host? Anything else (such as `javascript:`, `data:text/html,…`, or `//other.host/…`
 * and `\…`, which browsers read as another host) is refused when answers are checked, and never shown as a link.
 */
export function isFileUrl(url: string): boolean {
  // Browsers drop tabs and line breaks anywhere in a URL and control characters before it: "java\nscript:" is a scheme.
  const clean = url.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "");
  // "//host", "/\host", "\\host" and "\path" all leave the page's host (a backslash is a slash to browsers).
  if (/^[/\\][/\\]|^\\/.test(clean)) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(clean);
  if (!scheme) return true;
  const name = scheme[1]!.toLowerCase();
  if (name === "data") return /^data:[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:;[^,;]*)*;base64,/i.test(clean);
  return name === "http" || name === "https";
}

/** What `downsizeImage` needs from the browser; tests pass their own. */
export interface ImageTools {
  measure(file: Blob): Promise<{ width: number; height: number }>;
  resize(file: Blob, width: number, height: number, type: string): Promise<Blob>;
}

const browserImageTools: ImageTools = {
  async measure(file) {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  },
  async resize(file, width, height, type) {
    const bitmap = await createImageBitmap(file);
    try {
      // Safari before 16.4, and some embedded WebKit builds, have no OffscreenCanvas.
      if (typeof OffscreenCanvas === "undefined") {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
        return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The image could not be encoded"))), type, 0.85));
      }
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
      return await canvas.convertToBlob({ type, quality: 0.85 });
    } finally {
      bitmap.close();
    }
  },
};

/**
 * A photo no wider than `maxWidth`: a wider image is shrunk in the browser (PNG stays PNG, anything else becomes
 * JPEG), so a phone's 12-megapixel picture isn't uploaded in full. Anything that isn't an image, is narrow enough,
 * or can't be decoded comes back unchanged.
 */
export async function downsizeImage(file: File, maxWidth: number, tools: ImageTools = browserImageTools): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return file;
  try {
    const { width, height } = await tools.measure(file);
    if (width <= maxWidth) return file;
    const type = file.type === "image/png" ? "image/png" : "image/jpeg";
    const blob = await tools.resize(file, maxWidth, Math.max(1, Math.round((height * maxWidth) / width)), type);
    const name = type === file.type ? file.name : file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, { type, lastModified: file.lastModified });
  } catch {
    return file;
  }
}
