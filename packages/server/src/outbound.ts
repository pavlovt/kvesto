/**
 * The one gate for every request the server makes to a URL someone else
 * chose (webhooks today, remote choice lists later). It stops server-side
 * request forgery: only http(s), HTTPS by default, and never an address
 * inside the network the server runs in (loopback, private, link-local,
 * cloud metadata), checked after DNS resolution and again before each
 * request, so a name that has started resolving elsewhere is caught.
 * `postGuarded` also checks the addresses its connection uses, so a resolver
 * that answers differently the second time (DNS rebinding) is caught too. A
 * request made another way, such as with `fetch`, resolves the name again and
 * has no such check.
 */
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

export interface OutboundOptions {
  /** Allow plain http URLs. Default false. */
  allowHttp?: boolean;
  /** Allow private, loopback and link-local addresses (local development and tests only). Default false. */
  allowPrivate?: boolean;
  /** Resolves a host name to addresses. Default: the system resolver. */
  resolve?: (host: string) => Promise<string[]>;
}

export class OutboundUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboundUrlError";
  }
}

const v4 = (ip: string) => ip.split(".").map(Number) as [number, number, number, number];

/** Is this IPv4 or IPv6 address one the server must never call? */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    const [a, b] = v4(ip);
    return (
      a === 0 || // "this" network
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local, cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) || // benchmarking
      a >= 224 // multicast and reserved
    );
  }
  if (family === 6) {
    const g = v6Groups(ip.replace(/^\[|\]$/g, ""));
    const embedded = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
    if (zeros(8)) return true; // ::
    if (zeros(7) && g[7] === 1) return true; // ::1
    // An IPv4 address inside the IPv6 one: mapped (::ffff:a.b.c.d, which the URL parser writes as ::ffff:7f00:1),
    // compatible (::a.b.c.d), NAT64 (64:ff9b::a.b.c.d) and 6to4 (2002:aabb:ccdd::). Check the IPv4 part.
    if (zeros(5) && g[5] === 0xffff) return isPrivateAddress(embedded(g[6]!, g[7]!));
    if (zeros(6)) return isPrivateAddress(embedded(g[6]!, g[7]!));
    if (g[0] === 0x64 && g[1] === 0xff9b) return isPrivateAddress(embedded(g[6]!, g[7]!));
    if (g[0] === 0x2002) return isPrivateAddress(embedded(g[1]!, g[2]!));
    const top = g[0]!;
    return (
      (top & 0xfe00) === 0xfc00 || // unique local fc00::/7
      (top & 0xffc0) === 0xfe80 || // link-local fe80::/10
      (top & 0xff00) === 0xff00 || // multicast
      (top === 0x2001 && g[1] === 0xdb8) || // documentation
      (top === 0x2001 && g[1] === 0) || // Teredo 2001::/32
      (top === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) || // discard-only 100::/64
      (top & 0xffc0) === 0xfec0 // deprecated site-local fec0::/10
    );
  }
  return true;
}

/** The eight 16-bit groups of a valid IPv6 address (`::` expanded, a dotted IPv4 tail turned into two groups). */
function v6Groups(ip: string): number[] {
  let s = ip.toLowerCase().replace(/%.*$/, "");
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number) as [number, number, number, number];
    s = `${s.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, rest] = s.split("::") as [string, string | undefined];
  const parse = (part: string) => (part ? part.split(":").map((x) => parseInt(x, 16)) : []);
  const left = parse(head);
  const right = rest === undefined ? [] : parse(rest);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

const systemResolve = async (host: string) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

const PRIVATE = "That address is inside a private network";

/** The DNS lookup a guarded connection uses: it resolves the name itself and refuses what the guard would refuse. */
function checkedLookup(options: OutboundOptions): LookupFunction {
  return (host, { all }, callback) => {
    (options.resolve ?? systemResolve)(host).then(
      (addresses) => {
        const refused = !addresses.length
          ? `Could not resolve ${host}`
          : !options.allowPrivate && addresses.some(isPrivateAddress)
            ? PRIVATE
            : null;
        if (refused) return callback(new OutboundUrlError(refused), []);
        const found = addresses.map((address) => ({ address, family: isIP(address) }));
        if (all) callback(null, found);
        else callback(null, found[0]!.address, found[0]!.family);
      },
      (e) => callback(e as NodeJS.ErrnoException, []),
    );
  };
}

/**
 * POST to a URL that passed `guardOutboundUrl`, and return the status. The connection resolves the name itself, so
 * what it gets is checked again there. Redirects are not followed.
 */
export function postGuarded(
  url: URL,
  { headers, body, signal }: { headers: Record<string, string>; body: string; signal: AbortSignal },
  options: OutboundOptions = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === "http:" ? httpRequest : httpsRequest;
    // `agent: false`: a new connection every time, never one that something else opened without the check.
    const req = request(url, { method: "POST", headers, signal, lookup: checkedLookup(options), agent: false }, (res) => {
      res.on("error", () => {});
      // Only the status matters: drop the connection rather than read whatever else the receiver sends.
      const status = res.statusCode ?? 0;
      res.destroy();
      resolve(status);
    });
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * GET a URL that passed `guardOutboundUrl`, with the same check on the connection as `postGuarded`, and return the
 * status and the body as text. Redirects are not followed. Reading stops, and the connection is closed, as soon as
 * the body passes `maxBytes`: the call then fails with "too large".
 */
export function getGuarded(
  url: URL,
  { headers, signal, maxBytes }: { headers: Record<string, string>; signal: AbortSignal; maxBytes: number },
  options: OutboundOptions = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === "http:" ? httpRequest : httpsRequest;
    const req = request(url, { method: "GET", headers, signal, lookup: checkedLookup(options), agent: false }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("error", reject);
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(new Error("The source's answer is too large"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

/** Read a response body as text, giving up when it passes `maxBytes`. */
export async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("The source's answer is too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Check a URL before calling it. Throws an `OutboundUrlError` saying why it
 * is refused; returns the parsed URL otherwise.
 */
export async function guardOutboundUrl(raw: string, options: OutboundOptions = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundUrlError("Not a URL");
  }
  if (url.protocol !== "https:" && !(options.allowHttp && url.protocol === "http:")) {
    throw new OutboundUrlError(options.allowHttp ? "Only http and https URLs are allowed" : "Only https URLs are allowed");
  }
  if (url.username || url.password) throw new OutboundUrlError("URLs with credentials are not allowed");
  if (options.allowPrivate) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new OutboundUrlError("That host is not reachable from outside");
  }
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await (options.resolve ?? systemResolve)(host);
  } catch {
    throw new OutboundUrlError(`Could not resolve ${host}`);
  }
  if (!addresses.length) throw new OutboundUrlError(`Could not resolve ${host}`);
  // Every address must be public: a name with one private address could be steered to it.
  if (addresses.some(isPrivateAddress)) throw new OutboundUrlError(PRIVATE);
  return url;
}
