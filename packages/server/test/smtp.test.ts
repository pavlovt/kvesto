import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { smtpMailer, smtpMessage, smtpOptionsFromUrl } from "../src/smtp.js";

interface Fake {
  port: number;
  commands: string[];
  message: string;
  close(): void;
}

/** An SMTP server that answers like a real one, and keeps what it was told. `tls` makes it offer STARTTLS. */
async function fakeSmtp(options: { tls?: { key: string; cert: string }; auth?: "PLAIN" | "LOGIN"; authEquals?: boolean; noPlain?: boolean; flood?: boolean; drip?: boolean; refuse?: string } = {}): Promise<Fake> {
  const fake: Fake = { port: 0, commands: [], message: "", close: () => server.close() };
  const server = createServer((raw) => {
    let socket: Socket = raw;
    let data = false;
    let loginStep = 0;
    let buffer = "";
    const reply = (text: string) => socket.write(text + "\r\n");
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let end: number;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === ".") {
            data = false;
            reply("250 queued");
          } else fake.message += line.replace(/^\.\./, ".") + "\r\n";
          continue;
        }
        fake.commands.push(line);
        if (loginStep === 1) { loginStep = 2; reply("334 UGFzc3dvcmQ6"); }
        else if (loginStep === 2) { loginStep = 0; reply("235 ok"); }
        else if (/^EHLO/i.test(line)) {
          reply("250-mail.test");
          if (options.tls && !(socket instanceof TLSSocket)) reply("250-STARTTLS");
          if (options.auth) reply(`250-AUTH${options.authEquals ? "=" : " "}${options.auth}`);
          reply("250 8BITMIME");
        } else if (/^STARTTLS/i.test(line)) {
          reply("220 go ahead");
          raw.removeAllListeners("data");
          socket = new TLSSocket(raw, { isServer: true, key: options.tls!.key, cert: options.tls!.cert });
          socket.on("data", onData);
        } else if (/^AUTH PLAIN/i.test(line)) reply(options.noPlain ? "504 no PLAIN" : "235 ok");
        else if (/^AUTH LOGIN/i.test(line)) { loginStep = 1; reply("334 VXNlcm5hbWU6"); }
        else if (/^MAIL FROM/i.test(line)) reply("250 ok");
        else if (/^RCPT TO/i.test(line)) reply(options.refuse ?? "250 ok");
        else if (/^DATA/i.test(line)) { data = true; reply("354 go on"); }
        else if (/^QUIT/i.test(line)) { reply("221 bye"); socket.end(); }
        else reply("500 what");
      }
    };
    raw.on("data", onData);
    raw.on("error", () => undefined);
    if (options.flood) raw.write("x".repeat(100_000));
    else if (options.drip) {
      const timer = setInterval(() => raw.write("2"), 40);
      raw.on("close", () => clearInterval(timer));
    } else raw.write("220 mail.test ready\r\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  fake.port = (server.address() as AddressInfo).port;
  return fake;
}

const open: Fake[] = [];
const serve = async (options?: Parameters<typeof fakeSmtp>[0]) => {
  const f = await fakeSmtp(options);
  open.push(f);
  return f;
};
afterEach(() => open.splice(0).forEach((f) => f.close()));

const decode = (message: string) => Buffer.from(message.split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString("utf8");

describe("smtpMessage", () => {
  it("encodes a non-ASCII subject and body, keeps a display name and has no bare line feeds", () => {
    const message = smtpMessage({ to: "a@b.test", subject: "Ответ: Анкета", text: "Здравей\n.\nline" }, 'Кvesto "Team" <no-reply@kvesto.test>', new Date("2026-12-19T10:00:00Z"));
    expect(message).toContain("Subject: =?UTF-8?B?");
    expect(message).toContain("To: <a@b.test>");
    expect(message).toContain("Date: Sat, 19 Dec 2026 10:00:00 +0000");
    expect(message).toContain("Content-Transfer-Encoding: base64");
    expect(message.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(decode(message)).toBe("Здравей\r\n.\r\nline");
  });

  it("refuses an address that could add a recipient or a header", () => {
    expect(() => smtpMessage({ to: "a@b.test\r\nBcc: x@y.test", subject: "s", text: "t" }, "k@kvesto.test")).toThrow("not an email address");
    expect(() => smtpMessage({ to: "a@b.test,c@d.test", subject: "s", text: "t" }, "k@kvesto.test")).toThrow("not an email address");
    expect(() => smtpMessage({ to: "a@b.test", subject: "s", text: "t" }, "nobody")).toThrow("not a sender address");
    // A line break in the subject stays a space.
    expect(smtpMessage({ to: "a@b.test", subject: "one\r\nBcc: x@y.test", text: "t" }, "k@kvesto.test")).toContain("Subject: one Bcc: x@y.test\r\n");
  });
});

describe("smtpOptionsFromUrl", () => {
  it("reads the server, the sign-in, the sender and whether TLS starts at once", () => {
    expect(smtpOptionsFromUrl("smtp://ana:p%40ss@mail.example.com:2525?from=Kvesto%20%3Ck@example.com%3E")).toEqual({
      host: "mail.example.com",
      port: 2525,
      secure: false,
      user: "ana",
      password: "p@ss",
      from: "Kvesto <k@example.com>",
    });
    expect(smtpOptionsFromUrl("smtps://mail.example.com?from=k@example.com")).toMatchObject({ port: 465, secure: true });
    expect(smtpOptionsFromUrl("smtp://mail.example.com?from=k@example.com&insecure=1")).toMatchObject({ port: 587, allowInsecureAuth: true });
    expect(() => smtpOptionsFromUrl("smtp://mail.example.com")).toThrow("?from=");
    expect(() => smtpOptionsFromUrl("http://mail.example.com?from=a@b.test")).toThrow("smtp://");
    expect(smtpOptionsFromUrl("smtp://mail.example.com?from=k@example.com&tls=required")).toMatchObject({ requireTls: true });
    expect(smtpOptionsFromUrl("smtp://mail.example.com?from=k@example.com")).not.toHaveProperty("requireTls");
    expect(() => smtpOptionsFromUrl("smtp://mail.example.com?from=k@example.com&tls=maybe")).toThrow("tls=required");
    expect(() => smtpOptionsFromUrl("not a url")).toThrow("KVESTO_SMTP_URL");
  });
});

describe("smtpMailer", () => {
  it("talks to a server in the order SMTP wants, and signs in with PLAIN", async () => {
    const fake = await serve({ auth: "PLAIN" });
    await smtpMailer({ host: "127.0.0.1", port: fake.port, user: "ana", password: "secret", from: "Kvesto <k@kvesto.test>" })({ to: "r@b.test", subject: "Hello", text: "Hi there" });
    expect(fake.commands.map((c) => c.split(" ")[0])).toEqual(["EHLO", "AUTH", "MAIL", "RCPT", "DATA", "QUIT"]);
    expect(fake.commands[1]).toBe(`AUTH PLAIN ${Buffer.from("\0ana\0secret").toString("base64")}`);
    expect(fake.commands[2]).toBe("MAIL FROM:<k@kvesto.test>");
    expect(fake.commands[3]).toBe("RCPT TO:<r@b.test>");
    expect(fake.message).toContain("Subject: Hello");
    expect(decode(fake.message)).toBe("Hi there");
  });

  it("signs in with LOGIN when that is all the server has", async () => {
    const fake = await serve({ auth: "LOGIN" });
    await smtpMailer({ host: "127.0.0.1", port: fake.port, user: "ana", password: "secret", from: "k@kvesto.test" })({ to: "r@b.test", subject: "s", text: "t" });
    expect(fake.commands.slice(1, 4)).toEqual(["AUTH LOGIN", Buffer.from("ana").toString("base64"), Buffer.from("secret").toString("base64")]);
  });

  it("fails with the server's answer when it refuses the recipient, and when nothing listens", async () => {
    const fake = await serve({ refuse: "550 no such user" });
    await expect(smtpMailer({ host: "127.0.0.1", port: fake.port, from: "k@kvesto.test" })({ to: "r@b.test", subject: "s", text: "t" })).rejects.toThrow("550 no such user");
    const closed = await serve();
    const port = closed.port;
    closed.close();
    await expect(smtpMailer({ host: "127.0.0.1", port, from: "k@kvesto.test", timeoutMs: 2000 })({ to: "r@b.test", subject: "s", text: "t" })).rejects.toThrow();
  });

  const mail = { to: "r@b.test", subject: "s", text: "t" };

  it("reads `AUTH=` lines as well as `AUTH ` lines", async () => {
    const fake = await serve({ auth: "LOGIN", authEquals: true, noPlain: true });
    await smtpMailer({ host: "127.0.0.1", port: fake.port, user: "ana", password: "secret", from: "k@kvesto.test" })(mail);
    expect(fake.commands[1]).toBe("AUTH LOGIN");
  });

  it("sends nothing with tls=required when the server cannot encrypt", async () => {
    const fake = await serve({ auth: "PLAIN" });
    await expect(smtpMailer({ host: "127.0.0.1", port: fake.port, user: "ana", password: "secret", from: "k@kvesto.test", requireTls: true })(mail)).rejects.toThrow("tls=required");
    expect(fake.commands.map((c) => c.split(" ")[0])).toEqual(["EHLO"]);
  });

  it("stops reading a server that never ends a line", async () => {
    const fake = await serve({ flood: true });
    await expect(smtpMailer({ host: "127.0.0.1", port: fake.port, from: "k@kvesto.test", timeoutMs: 5000 })(mail)).rejects.toThrow("too long");
  });

  it("gives up on the whole message after the deadline, even when the server keeps answering a byte at a time", async () => {
    const fake = await serve({ drip: true });
    const started = Date.now();
    await expect(smtpMailer({ host: "127.0.0.1", port: fake.port, from: "k@kvesto.test", timeoutMs: 5000, deadlineMs: 300 })(mail)).rejects.toThrow("in time");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  const hasOpenssl = (() => {
    try {
      execFileSync("openssl", ["version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasOpenssl)("upgrades with STARTTLS before it signs in, and refuses to sign in without it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kvesto-smtp-"));
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=localhost"], { stdio: "ignore" });
      const tls = { key: readFileSync(join(dir, "k.pem"), "utf8"), cert: readFileSync(join(dir, "c.pem"), "utf8") };
      const fake = await serve({ tls, auth: "PLAIN" });
      await smtpMailer({ host: "127.0.0.1", port: fake.port, user: "ana", password: "secret", from: "k@kvesto.test", tls: { ca: tls.cert, checkServerIdentity: () => undefined } })({ to: "r@b.test", subject: "Hello", text: "Hi" });
      // EHLO twice (before and after TLS), and the password only after STARTTLS.
      expect(fake.commands.map((c) => c.split(" ")[0])).toEqual(["EHLO", "STARTTLS", "EHLO", "AUTH", "MAIL", "RCPT", "DATA", "QUIT"]);
      expect(decode(fake.message)).toBe("Hi");
      // A certificate nobody vouches for stops the message.
      const untrusted = await serve({ tls, auth: "PLAIN" });
      await expect(smtpMailer({ host: "127.0.0.1", port: untrusted.port, from: "k@kvesto.test" })({ to: "r@b.test", subject: "s", text: "t" })).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
