/**
 * Contact lists, personal survey links and reminders on Postgres and MySQL (M68): `sharedInvitationStore` for a
 * database from `createPostgresDb` or `createMysqlDb`, with its tables (see `./repository.ts`). The types and helpers
 * are the ones of `../invitations.js`.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Contact, Invite, InvitationStore } from "../invitations.js";
import type { PgDb } from "../pg/db.js";
import { openText, sealText, textPlace, type Encryption } from "../encryption.js";
import type { Dialect, PgTables } from "./dialect.js";

const rowInvite = (r: PgTables["surveyInvites"]["$inferSelect"]): Invite => ({ ...r });

/** The store for the Drizzle database. With `enc`, contacts' addresses and names are stored encrypted. */
export function sharedInvitationStore(db: PgDb, t: PgTables, d: Dialect, enc: Encryption | null = null): InvitationStore {
  const { contactLists, contacts, surveyInvites } = t;
  /** Where a contact's column is sealed: the value opens only in that row and column (M93). */
  const cell = (id: string, column: "email" | "phone" | "name") => textPlace("contacts", id, column);
  const rowContact = (r: typeof contacts.$inferSelect): Contact => ({ id: r.id, listId: r.listId, surveyId: r.surveyId, email: openText(enc, r.email, cell(r.id, "email")), phone: openText(enc, r.phone, cell(r.id, "phone")), name: openText(enc, r.name, cell(r.id, "name")), unsubscribedAt: r.unsubscribedAt });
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
      const offEmails = new Set(off.flatMap((c) => (c.email ? [openText(enc, c.email, cell(c.id, "email"))] : [])));
      const offPhones = new Set(off.flatMap((c) => (c.phone ? [openText(enc, c.phone, cell(c.id, "phone"))] : [])));
      await db.transaction(async (tx) => {
        await tx.insert(contactLists).values({ ...list, surveyId });
        for (const p of people) {
          const email = p.email?.trim().toLowerCase() || null;
          const phone = p.phone?.replace(/[\s()-]/g, "") || null;
          const unsubscribedAt = (email && offEmails.has(email)) || (phone && offPhones.has(phone)) ? list.createdAt : null;
          // The row's id first: its sealed values are tied to it.
          const id = `ct_${randomUUID()}`;
          await tx.insert(contacts).values({ id, listId: list.id, surveyId, email: sealText(enc, email, cell(id, "email")), phone: sealText(enc, phone, cell(id, "phone")), name: sealText(enc, p.name?.trim() || null, cell(id, "name")), unsubscribedAt });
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
      return (await d.insertIgnore(db, surveyInvites, { ...invite }, surveyInvites.id)) > 0;
    },
    async removeInvite(inviteId) {
      await db.delete(surveyInvites).where(eq(surveyInvites.id, inviteId));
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
      // Matched here rather than in SQL: with encryption on, each stored address is sealed differently.
      const people = await db.select({ id: contacts.id, email: contacts.email, phone: contacts.phone }).from(contacts).where(and(eq(contacts.surveyId, surveyId), isNull(contacts.unsubscribedAt)));
      const same = people.filter((p) => p.id === found.contact.id || (email && openText(enc, p.email, cell(p.id, "email")) === email) || (phone && openText(enc, p.phone, cell(p.id, "phone")) === phone)).map((p) => p.id);
      if (same.length) await db.update(contacts).set({ unsubscribedAt: at }).where(and(inArray(contacts.id, same), isNull(contacts.unsubscribedAt)));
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
    async claimReminder(invite, tokenHash, at) {
      // Keep the last few links working, so an older message's link isn't broken by a newer one. Only a claim changes
      // the hashes, and it needs the count it read, so `invite`'s are still the stored ones.
      const claim = db
        .update(surveyInvites)
        .set({ tokenHashes: [...invite.tokenHashes, tokenHash].slice(-6), reminders: invite.reminders + 1, remindedAt: at })
        .where(and(eq(surveyInvites.id, invite.id), eq(surveyInvites.reminders, invite.reminders), isNull(surveyInvites.completedAt)));
      return (await d.changed(claim, surveyInvites.id)) > 0;
    },
    async releaseReminder(invite, at) {
      await db
        .update(surveyInvites)
        .set({ tokenHashes: invite.tokenHashes, reminders: invite.reminders, remindedAt: invite.remindedAt })
        .where(and(eq(surveyInvites.id, invite.id), eq(surveyInvites.reminders, invite.reminders + 1), eq(surveyInvites.remindedAt, at)));
    },
  };
}
