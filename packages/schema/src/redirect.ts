/** A host a survey may send respondents to: lower case, with an optional `*.` in front and an optional port. */
export const REDIRECT_HOST_PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/;

/** The host (with the port, if any) of an absolute http(s) URL written before any `{placeholder}`, or null. */
export function redirectHostOf(url: string): string | null {
  const m = /^https?:\/\/([^/?#{}\s@\\%]+)(?:[/?#]|$)/i.exec(url);
  return m ? m[1]!.toLowerCase() : null;
}

/** Whether `host` is one of the allowed hosts: the same host, or a subdomain for an entry like `*.example.com`. */
export function redirectHostAllowed(host: string, allowed: readonly string[] | undefined): boolean {
  const h = host.toLowerCase();
  return (allowed ?? []).some((a) => {
    const entry = a.toLowerCase();
    return entry.startsWith("*.") ? h.endsWith(entry.slice(1)) && h.length > entry.length - 1 : h === entry;
  });
}
