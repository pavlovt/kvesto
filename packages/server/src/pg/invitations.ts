/**
 * Invitations and reminders (M56): contact lists, personal single-use survey links, reminders for people who have
 * not finished, and unsubscribing. The server sends nothing itself: `createApp({ sendMessage })` is where the host
 * plugs in an email, SMS or chat service.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { PgDb } from "./db.js";
import { contactLists, contacts, surveyInvites } from "./schema.js";

export type Channel = "email" | "sms";

/** One message to one person. `text` already holds the personal link and the unsubscribe link. */
export interface Message {
  channel: Channel;
  /** An email address, or a phone number in international form. */
  to: string;
  /** For email. */
  subject?: string;
  text: string;
  /** The personal link, and the link that unsubscribes the person from this survey's messages. */
  link: string;
  unsubscribeUrl: string;
}

/** Sends one message. Throw to say it failed (the invitation is then counted as failed and can be sent again). */
export type SendMessage = (message: Message) => void | Promise<void>;

export interface Contact {
  id: string;
  listId: string;
  surveyId: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  unsubscribedAt: string | null;
}

export interface ListSummary {
  id: string;
  name: string;
  createdAt: string;
  contacts: number;
  invited: number;
  started: number;
  completed: number;
  unsubscribed: number;
  /** Completed invitations out of invitations sent, or null before any is sent. */
  rate: number | null;
}

export interface Invite {
  id: string;
  surveyId: string;
  listId: string;
  contactId: string;
  tokenHashes: string[];
  channel: Channel;
  remindAfterDays: number | null;
  maxReminders: number | null;
  reminderSubject: string | null;
  reminderMessage: string | null;
  sentAt: string;
  remindedAt: string | null;
  reminders: number;
  startedAt: string | null;
  completedAt: string | null;
  responseId: string | null;
}

export interface InvitationStore {
  createList(surveyId: string, list: { id: string; name: string; createdAt: string }, people: { email?: string | null; phone?: string | null; name?: string | null }[]): Promise<void>;
  listLists(surveyId: string): Promise<ListSummary[]>;
  /** False when the survey has no such list. Its contacts and invitations go with it. */
  deleteList(surveyId: string, listId: string): Promise<boolean>;
  getList(surveyId: string, listId: string): Promise<{ id: string; name: string } | null>;
  /** The people of a list who may be invited now: not unsubscribed, no invitation yet, and an address for `channel`. */
  invitable(surveyId: string, listId: string, channel: Channel): Promise<Contact[]>;
  addInvite(invite: Invite): Promise<void>;
  findInvite(surveyId: string, inviteId: string): Promise<{ invite: Invite; contact: Contact } | null>;
  /**
   * The invitation's first response has started. `responseId` is the draft it started, kept until the invitation is
   * completed so that `findInviteByResponse` finds it (the invitation stays started at the first time).
   */
  markStarted(inviteId: string, at: string, responseId?: string): Promise<void>;
  /** The unfinished invitation whose draft is `responseId` (see `markStarted`), or null. */
  findInviteByResponse?(surveyId: string, responseId: string): Promise<Invite | null>;
  markCompleted(inviteId: string, responseId: string | null, at: string): Promise<void>;
  /** Stop messages to this person from every list of the survey. False when there is no such invitation. */
  unsubscribe(surveyId: string, inviteId: string, at: string): Promise<boolean>;
  /** Invitations to remind now: unfinished, not unsubscribed, past their wait and under their limit. */
  dueReminders(now: string, surveyId?: string): Promise<{ invite: Invite; contact: Contact }[]>;
  recordReminder(inviteId: string, tokenHash: string, at: string): Promise<void>;
}

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const INVITE_TOKEN = /^kvi_([A-Za-z0-9]{16})_([A-Za-z0-9_-]{43})$/;

/** An invitation id and its token (`kvi_<id>_<secret>`, put in the link) with the hash to store. */
export function newInviteToken(id?: string): { id: string; token: string; hash: string } {
  const inviteId = id ?? randomBytes(12).toString("base64url").replace(/[-_]/g, "x").slice(0, 16);
  const secret = randomBytes(32).toString("base64url");
  return { id: inviteId, token: `kvi_${inviteId}_${secret}`, hash: hash(secret) };
}

/** The id in an invitation token, and a check of the rest against the stored hashes in constant time. */
export function parseInviteToken(token: string): { id: string; matches(stored: string[]): boolean } | null {
  const parts = INVITE_TOKEN.exec(token);
  if (!parts) return null;
  const given = Buffer.from(hash(parts[2]!));
  return {
    id: parts[1]!,
    matches: (stored) => stored.map((s) => s.length === given.length && timingSafeEqual(Buffer.from(s), given)).some(Boolean),
  };
}

/** A plain email address, with nothing a mail library could read as a second recipient or a header. */
export const EMAIL = /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/;
/** A phone number in international form. */
export const PHONE = /^\+[1-9][0-9]{6,14}$/;

/** Fills `{link}`, `{name}` and `{unsubscribe}` in a message; the link is appended when the text has no `{link}`. */
export function fillMessage(text: string, values: { link: string; name?: string | null; unsubscribe: string }): string {
  const filled = text.replace(/\{(link|name|unsubscribe)\}/g, (_, key: string) => (key === "name" ? (values.name ?? "") : key === "link" ? values.link : values.unsubscribe));
  return (text.includes("{link}") ? filled : `${filled}\n\n${values.link}`) + (text.includes("{unsubscribe}") ? "" : `\n\nStop these messages: ${values.unsubscribe}`);
}

const rowContact = (r: typeof contacts.$inferSelect): Contact => ({ id: r.id, listId: r.listId, surveyId: r.surveyId, email: r.email, phone: r.phone, name: r.name, unsubscribedAt: r.unsubscribedAt });
const rowInvite = (r: typeof surveyInvites.$inferSelect): Invite => ({ ...r });

/** The store for the Drizzle database. */
export function invitationStore(db: PgDb): InvitationStore {
  const countBy = (surveyId: string) =>
    db
      .select({
        listId: surveyInvites.listId,
        invited: sql<number>`count(*)`.mapWith(Number),
        started: sql<number>`count(${surveyInvites.startedAt})`.mapWith(Number),
        completed: sql<number>`count(${surveyInvites.completedAt})`.mapWith(Number),
      })
      .from(surveyInvites)
      .where(eq(surveyInvites.surveyId, surveyId))
      .groupBy(surveyInvites.listId)
      ;

  return {
    async createList(surveyId, list, people) {
      // Someone who unsubscribed from this survey stays unsubscribed on a new list.
      const off = await db.select().from(contacts).where(and(eq(contacts.surveyId, surveyId), sql`${contacts.unsubscribedAt} is not null`));
      const offEmails = new Set(off.flatMap((c) => (c.email ? [c.email] : [])));
      const offPhones = new Set(off.flatMap((c) => (c.phone ? [c.phone] : [])));
      await db.transaction(async (tx) => {
        await tx.insert(contactLists).values({ ...list, surveyId });
        for (const p of people) {
          const email = p.email?.trim().toLowerCase() || null;
          const phone = p.phone?.replace(/[\s()-]/g, "") || null;
          const unsubscribedAt = (email && offEmails.has(email)) || (phone && offPhones.has(phone)) ? list.createdAt : null;
          await tx.insert(contacts).values({ id: `ct_${randomUUID()}`, listId: list.id, surveyId, email, phone, name: p.name?.trim() || null, unsubscribedAt });
        }
      });
    },
    async listLists(surveyId) {
      const lists = await db.select().from(contactLists).where(eq(contactLists.surveyId, surveyId));
      const sizes = await db.select({ listId: contacts.listId, n: sql<number>`count(*)`.mapWith(Number), off: sql<number>`count(${contacts.unsubscribedAt})`.mapWith(Number) }).from(contacts).where(eq(contacts.surveyId, surveyId)).groupBy(contacts.listId);
      const counts = await countBy(surveyId);
      return lists.map((l) => {
        const size = sizes.find((s) => s.listId === l.id);
        const c = counts.find((x) => x.listId === l.id);
        const invited = c?.invited ?? 0;
        const completed = c?.completed ?? 0;
        return { id: l.id, name: l.name, createdAt: l.createdAt, contacts: size?.n ?? 0, invited, started: c?.started ?? 0, completed, unsubscribed: size?.off ?? 0, rate: invited ? completed / invited : null };
      });
    },
    async deleteList(surveyId, listId) {
      const found = (await db.select({ id: contactLists.id }).from(contactLists).where(and(eq(contactLists.id, listId), eq(contactLists.surveyId, surveyId))))[0];
      if (!found) return false;
      await db.transaction(async (tx) => {
        await tx.delete(surveyInvites).where(eq(surveyInvites.listId, listId));
        await tx.delete(contacts).where(eq(contacts.listId, listId));
        await tx.delete(contactLists).where(eq(contactLists.id, listId));
      });
      return true;
    },
    async getList(surveyId, listId) {
      const l = (await db.select().from(contactLists).where(and(eq(contactLists.id, listId), eq(contactLists.surveyId, surveyId))))[0];
      return l ? { id: l.id, name: l.name } : null;
    },
    async invitable(surveyId, listId, channel) {
      const people = await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.surveyId, surveyId), eq(contacts.listId, listId), isNull(contacts.unsubscribedAt)))
        ;
      const invited = new Set((await db.select({ id: surveyInvites.contactId }).from(surveyInvites).where(eq(surveyInvites.listId, listId))).map((r) => r.id));
      return people.filter((p) => !invited.has(p.id) && (channel === "email" ? p.email : p.phone)).map(rowContact);
    },
    async addInvite(invite) {
      await db.insert(surveyInvites).values(invite);
    },
    async findInvite(surveyId, inviteId) {
      const invite = (await db.select().from(surveyInvites).where(and(eq(surveyInvites.id, inviteId), eq(surveyInvites.surveyId, surveyId))))[0];
      if (!invite) return null;
      const contact = (await db.select().from(contacts).where(eq(contacts.id, invite.contactId)))[0];
      return contact ? { invite: rowInvite(invite), contact: rowContact(contact) } : null;
    },
    async markStarted(inviteId, at, responseId) {
      await db
        .update(surveyInvites)
        .set({ startedAt: sql`coalesce(${surveyInvites.startedAt}, ${at})`, ...(responseId !== undefined ? { responseId } : {}) })
        .where(and(eq(surveyInvites.id, inviteId), isNull(surveyInvites.completedAt)));
    },
    async findInviteByResponse(surveyId, responseId) {
      const row = (await db.select().from(surveyInvites).where(and(eq(surveyInvites.surveyId, surveyId), eq(surveyInvites.responseId, responseId), isNull(surveyInvites.completedAt))))[0];
      return row ? rowInvite(row) : null;
    },
    async markCompleted(inviteId, responseId, at) {
      await db.update(surveyInvites).set({ completedAt: at, responseId, startedAt: sql`coalesce(${surveyInvites.startedAt}, ${at})` }).where(eq(surveyInvites.id, inviteId));
    },
    async unsubscribe(surveyId, inviteId, at) {
      const found = await this.findInvite(surveyId, inviteId);
      if (!found) return false;
      const { email, phone } = found.contact;
      const same = [eq(contacts.id, found.contact.id), email ? eq(contacts.email, email) : undefined, phone ? eq(contacts.phone, phone) : undefined].filter((c) => c !== undefined);
      await db.update(contacts).set({ unsubscribedAt: at }).where(and(eq(contacts.surveyId, surveyId), isNull(contacts.unsubscribedAt), or(...same)));
      return true;
    },
    async dueReminders(now, surveyId) {
      const rows = await db
        .select()
        .from(surveyInvites)
        .where(and(isNull(surveyInvites.completedAt), sql`${surveyInvites.remindAfterDays} is not null`, surveyId ? eq(surveyInvites.surveyId, surveyId) : undefined))
        ;
      const due = rows.filter((r) => r.reminders < (r.maxReminders ?? 0) && Date.parse(now) - Date.parse(r.remindedAt ?? r.sentAt) >= r.remindAfterDays! * 86_400_000);
      if (!due.length) return [];
      const people = await db.select().from(contacts).where(and(inArray(contacts.id, due.map((r) => r.contactId)), isNull(contacts.unsubscribedAt)));
      return due.flatMap((r) => {
        const contact = people.find((p) => p.id === r.contactId);
        return contact ? [{ invite: rowInvite(r), contact: rowContact(contact) }] : [];
      });
    },
    async recordReminder(inviteId, tokenHash, at) {
      const row = (await db.select().from(surveyInvites).where(eq(surveyInvites.id, inviteId)))[0];
      if (!row) return;
      // Keep the last few links working, so an older message's link isn't broken by a newer one.
      await db.update(surveyInvites).set({ tokenHashes: [...row.tokenHashes, tokenHash].slice(-6), reminders: row.reminders + 1, remindedAt: at }).where(eq(surveyInvites.id, inviteId));
    },
  };
}
