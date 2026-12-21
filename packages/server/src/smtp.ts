/**
 * A small SMTP client for `createApp({ sendMail })`, so `kvesto-server` can send the response emails, invitations and
 * password resets itself (`KVESTO_SMTP_URL`). One connection per message: plain text mail, STARTTLS or implicit TLS,
 * AUTH PLAIN or LOGIN. No dependency; for a high volume or a mail API, pass your own `sendMail`.
 */
import { randomUUID } from "node:crypto";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect, type ConnectionOptions } from "node:tls";
import type { Mail, SendMail } from "./mail.js";

export interface SmtpOptions {
  host: string;
  /** Default 587 (465 with `secure`). */
  port?: number;
  /** TLS from the first byte (port 465). Otherwise the connection is upgraded with STARTTLS when the server offers it. */
  secure?: boolean;
  user?: string;
  password?: string;
  /** The sender, `kvesto@example.com` or `Kvesto <kvesto@example.com>`. */
  from: string;
  /** Allow signing in over a connection that is not encrypted (a server on the same machine is always allowed). */
  allowInsecureAuth?: boolean;
  /** Refuse to send anything unless the connection is encrypted (`smtps` or STARTTLS). Default false: STARTTLS is used when offered. */
  requireTls?: boolean;
  /** Give up when the server is silent for this many milliseconds. Default 20000. */
  timeoutMs?: number;
  /** Give up on the whole message (connect, sign-in, send) after this many milliseconds, however slowly the server drips. Default 60000. */
  deadlineMs?: number;
  /** Extra options for the TLS connection (a private CA, for example). */
  tls?: ConnectionOptions;
}

/**
 * The options in `smtp://user:password@host:587?from=Kvesto%20%3Ckvesto@example.com%3E` (STARTTLS) or
 * `smtps://user:password@host:465?from=…` (TLS from the start). `insecure=1` allows signing in without encryption; `tls=required` refuses to send unless the connection is encrypted.
 */
export function smtpOptionsFromUrl(value: string): SmtpOptions {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("KVESTO_SMTP_URL must be an address like smtp://user:password@host:587?from=kvesto@example.com");
  }
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:") throw new Error("KVESTO_SMTP_URL must start with smtp:// or smtps://");
  const from = url.searchParams.get("from");
  if (!from) throw new Error("KVESTO_SMTP_URL needs ?from=<the sender's address>");
  const secure = url.protocol === "smtps:";
  const tls = url.searchParams.get("tls");
  if (tls !== null && tls !== "required") throw new Error("KVESTO_SMTP_URL: tls can only be tls=required");
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port ? Number(url.port) : secure ? 465 : 587,
    secure,
    ...(url.username ? { user: decodeURIComponent(url.username), password: decodeURIComponent(url.password) } : {}),
    from,
    ...(url.searchParams.get("insecure") === "1" ? { allowInsecureAuth: true } : {}),
    ...(tls === "required" ? { requireTls: true } : {}),
  };
}

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1)$/i;
const ADDRESS = /^[^\s<>",;()]+@[^\s<>",;()]+$/;

/** `Name <a@b>` or `a@b`: the display name (if any) and the address. */
function parseSender(from: string): { name: string; address: string } {
  const named = /^(.*)<([^<>]+)>\s*$/.exec(from.trim());
  const address = (named ? named[2]! : from).trim();
  if (!ADDRESS.test(address)) throw new Error(`"${from}" is not a sender address`);
  return { name: named ? named[1]!.trim().replace(/^"|"$/g, "") : "", address };
}

/** A header value that is not plain ASCII, as an RFC 2047 encoded word. */
const word = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);

/** The message as it goes on the wire, with CRLF line ends and a base64 body (so no line can end the message early). */
export function smtpMessage(mail: Mail, from: string, now = new Date()): string {
  const sender = parseSender(from);
  if (!ADDRESS.test(mail.to)) throw new Error(`"${mail.to}" is not an email address`);
  const body = Buffer.from(mail.text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
  const name = sender.name ? `${/^[\x20-\x7e]*$/.test(sender.name) ? `"${sender.name.replace(/(["\\])/g, "\\$1")}"` : word(sender.name)} ` : "";
  return [
    `From: ${name}<${sender.address}>`,
    `To: <${mail.to}>`,
    `Subject: ${word(mail.subject.replace(/[\r\n]+/g, " "))}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@${sender.address.split("@")[1]}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
    "",
  ].join("\r\n");
}

interface Reply {
  code: number;
  lines: string[];
}

/** The most a server may send without ending a line, and the most lines or replies it may queue up. */
const MAX_LINE = 8192;
const MAX_LINES = 200;

/** The server's side of one conversation, read reply by reply. */
class Session {
  private buffer = "";
  private replies: Reply[] = [];
  private pending: { resolve: (r: Reply) => void; reject: (e: Error) => void } | null = null;
  private failure: Error | null = null;
  private partial: string[] = [];

  constructor(public socket: Socket, private timeoutMs: number) {
    this.attach(socket);
  }

  /** Reads from this socket from now on (it changes once, when STARTTLS wraps it). */
  attach(socket: Socket): void {
    this.socket = socket;
    this.buffer = "";
    socket.setTimeout(this.timeoutMs, () => socket.destroy(new Error("The mail server did not answer in time")));
    socket.on("data", (chunk) => {
      this.buffer += chunk.toString("utf8");
      let end: number;
      while ((end = this.buffer.indexOf("\r\n")) >= 0) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        this.partial.push(line);
        // `250-more` continues, `250 last` ends the reply.
        if (/^\d{3}( |$)/.test(line)) {
          const reply = { code: Number(line.slice(0, 3)), lines: this.partial.map((l) => l.slice(4)) };
          this.partial = [];
          if (this.pending) {
            const p = this.pending;
            this.pending = null;
            p.resolve(reply);
          } else this.replies.push(reply);
        }
      }
      if (this.buffer.length > MAX_LINE || this.partial.length > MAX_LINES || this.replies.length > MAX_LINES) {
        socket.destroy(new Error("The mail server sent too long an answer"));
      }
    });
    const fail = (e: Error) => {
      this.failure ??= e;
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        p.reject(e);
      }
    };
    socket.on("error", fail);
    socket.on("close", () => fail(new Error("The mail server closed the connection")));
  }

  read(): Promise<Reply> {
    const ready = this.replies.shift();
    if (ready) return Promise.resolve(ready);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => (this.pending = { resolve, reject }));
  }

  /** Sends a line (if any), and returns the reply, which must start with one of the digits given. */
  async command(line: string | null, ok: number[]): Promise<Reply> {
    if (line !== null) this.socket.write(`${line}\r\n`);
    const reply = await this.read();
    if (!ok.includes(reply.code)) throw new Error(`The mail server answered ${reply.code} ${reply.lines.join(" ").slice(0, 200)}`);
    return reply;
  }
}

/** Sends mail through an SMTP server. Throws when it can't (the server logs that and goes on). */
export function smtpMailer(options: SmtpOptions): SendMail {
  const secure = options.secure ?? false;
  const port = options.port ?? (secure ? 465 : 587);
  const timeoutMs = options.timeoutMs ?? 20_000;
  const deadlineMs = options.deadlineMs ?? 60_000;
  const sender = parseSender(options.from);
  return async (mail) => {
    const data = smtpMessage(mail, options.from);
    const tlsOptions = (socket?: Socket): ConnectionOptions => ({ host: options.host, port, servername: LOOPBACK.test(options.host) || /^[\d.:]+$/.test(options.host) ? undefined : options.host, ...(socket ? { socket } : {}), ...options.tls });
    const first = secure ? tlsConnect(tlsOptions()) : netConnect({ host: options.host, port });
    const session = new Session(first, timeoutMs);
    // One clock for the whole message: the idle timeout alone never fires on a server that answers a byte at a time.
    const deadline = setTimeout(() => session.socket.destroy(new Error("The mail could not be sent in time")), deadlineMs);
    try {
      await session.command(null, [220]);
      const ehlo = async () => session.command(`EHLO ${LOOPBACK.test(options.host) ? "localhost" : "kvesto"}`, [250]);
      let features = (await ehlo()).lines.map((l) => l.toUpperCase());
      let encrypted = secure;
      if (!secure && features.includes("STARTTLS")) {
        await session.command("STARTTLS", [220]);
        // The TLS socket reads the plain one itself from here on.
        first.removeAllListeners("data");
        first.removeAllListeners("close");
        first.setTimeout(0);
        const upgraded = tlsConnect(tlsOptions(first));
        session.attach(upgraded);
        encrypted = true;
        features = (await ehlo()).lines.map((l) => l.toUpperCase());
      }
      if (options.requireTls && !encrypted) throw new Error("The mail server does not offer STARTTLS and tls=required is set, so nothing is sent");
      if (options.user) {
        if (!encrypted && !options.allowInsecureAuth && !LOOPBACK.test(options.host)) throw new Error("The mail server does not offer STARTTLS, so the password is not sent (add ?insecure=1 to send it anyway)");
        // Some servers write `AUTH=PLAIN LOGIN` (old clients), often next to `AUTH PLAIN LOGIN`: read both.
        const mechanisms = features.filter((f) => /^AUTH[ =]/.test(f)).flatMap((f) => f.slice(5).split(/[ =]/)).filter(Boolean);
        if (mechanisms.includes("PLAIN") || mechanisms.length === 0) {
          await session.command(`AUTH PLAIN ${Buffer.from(`\0${options.user}\0${options.password ?? ""}`, "utf8").toString("base64")}`, [235]);
        } else if (mechanisms.includes("LOGIN")) {
          await session.command("AUTH LOGIN", [334]);
          await session.command(Buffer.from(options.user, "utf8").toString("base64"), [334]);
          await session.command(Buffer.from(options.password ?? "", "utf8").toString("base64"), [235]);
        } else throw new Error(`The mail server offers no sign-in this client knows (${mechanisms.join(", ")})`);
      }
      await session.command(`MAIL FROM:<${sender.address}>`, [250]);
      await session.command(`RCPT TO:<${mail.to}>`, [250, 251]);
      await session.command("DATA", [354]);
      // No line of the message starts with a dot (the body is base64), but the rule is cheap to keep.
      await session.command(`${data.replace(/^\./gm, "..")}.`, [250]);
      await session.command("QUIT", [221]).catch(() => undefined);
    } finally {
      clearTimeout(deadline);
      session.socket.destroy();
    }
  };
}
