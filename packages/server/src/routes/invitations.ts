import type { OpenAPIHono } from "@hono/zod-openapi";
import { randomBytes } from "node:crypto";
import { surveyAvailability, textOf, type Survey } from "@kvesto/core";
import { fillMessage, newInviteToken, parseInviteToken, EMAIL, PHONE, type Channel, type Contact, type SendMessage } from "../invitations.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** Contact lists, invitations and reminders. Returns `remind`, which `app.invitations` offers. */
export function registerInvitations(app: OpenAPIHono, ctx: AppContext) {
  const { options, log, repo, inviteStore } = ctx;
  const NO_INVITATIONS = { error: "This repository doesn't store invitations" };
  // ── Contact lists, invitations and reminders (M56) ──
  const senderFor = (channel: Channel): SendMessage | null =>
    options.sendMessage ?? (channel === "email" && options.sendMail ? (m) => options.sendMail!({ to: m.to, subject: m.subject ?? "", text: m.text }) : null);
  const oneLineText = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 200);
  const cleanPhone = (s: string) => s.replace(/[\s()-]/g, "");
  /** Sends one personal message with the token `t`, whose hash is stored already. False when sending failed. */
  const deliver = async (
    surveyId: string,
    baseUrl: string,
    channel: Channel,
    contact: Contact,
    subject: string,
    message: string,
    t: { token: string },
  ): Promise<boolean> => {
    const to = channel === "email" ? contact.email : contact.phone;
    const send = senderFor(channel);
    if (!to || !send) return false;
    const page = `${baseUrl.replace(/\/$/, "")}/s/${encodeURIComponent(surveyId)}`;
    const link = `${page}#invite=${t.token}`;
    const unsubscribeUrl = `${page}#unsubscribe=${t.token}`;
    try {
      await send({ channel, to, ...(channel === "email" ? { subject: oneLineText(subject) } : {}), text: fillMessage(message, { link, name: contact.name, unsubscribe: unsubscribeUrl }), link, unsubscribeUrl });
      return true;
    } catch (e) {
      log.error("[kvesto] sending an invitation failed", e);
      return false;
    }
  };
  app.openapi(routes.createContactList, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const { name, contacts } = c.req.valid("json");
    // Each person needs at least one address, and every address they give has to be valid.
    const valid = (p: (typeof contacts)[number]) =>
      (p.email || p.phone) && (!p.email || EMAIL.test(p.email.trim())) && (!p.phone || PHONE.test(cleanPhone(p.phone)));
    const bad = contacts.findIndex((p) => !valid(p));
    if (bad >= 0) return c.json({ error: "Invalid list", issues: [{ path: ["contacts", bad], message: "Each person needs a valid email address or an international phone number (+359…)" }] }, 400);
    const list = { id: `lst_${randomBytes(9).toString("base64url")}`, name, createdAt: new Date().toISOString() };
    await inviteStore.createList(id, list, contacts);
    return c.json((await inviteStore.listLists(id)).find((l) => l.id === list.id)!, 201);
  });
  app.openapi(routes.listContactLists, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    return c.json({ items: await inviteStore.listLists(id) }, 200);
  });
  app.openapi(routes.deleteContactList, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id, listId } = c.req.valid("param");
    return (await inviteStore.deleteList(id, listId)) ? c.body(null, 204) : c.json({ error: "No such list" }, 404);
  });
  app.openapi(routes.sendInvitations, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id, listId } = c.req.valid("param");
    const body = c.req.valid("json");
    const survey = await repo.loadSurvey(id);
    const list = survey ? await inviteStore.getList(id, listId) : null;
    if (!survey || !list) return c.json({ error: "No such list" }, 404);
    if (!senderFor(body.channel)) return c.json({ error: "This server can't send messages: pass sendMessage (or sendMail, for email) to createApp" }, 501);
    const baseUrl = options.publicUrl ?? new URL(c.req.url).origin;
    const size = (await inviteStore.listLists(id)).find((l) => l.id === listId)!.contacts;
    const people = await inviteStore.invitable(id, listId, body.channel);
    const subject = body.subject ?? `Please answer: ${textOf(survey.title, survey.defaultLocale, survey.defaultLocale)}`;
    let sent = 0;
    let failed = 0;
    // People another send of this list claimed first: theirs to mail.
    let taken = 0;
    for (const person of people) {
      const token = newInviteToken();
      // Claimed before the message goes, so of two sends at once one mails each person.
      const claimed = await inviteStore.addInvite({
        id: token.id,
        surveyId: id,
        listId,
        contactId: person.id,
        tokenHashes: [token.hash],
        channel: body.channel,
        remindAfterDays: body.remind?.afterDays ?? null,
        maxReminders: body.remind?.max ?? null,
        reminderSubject: body.remind?.subject ?? null,
        reminderMessage: body.remind?.message ?? null,
        sentAt: new Date().toISOString(),
        remindedAt: null,
        reminders: 0,
        startedAt: null,
        completedAt: null,
        responseId: null,
      });
      if (!claimed) {
        taken++;
        continue;
      }
      if (!(await deliver(id, baseUrl, body.channel, person, subject, body.message, token))) {
        // Not sent: without its invitation the person can be invited again.
        await inviteStore.removeInvite(token.id);
        failed++;
        continue;
      }
      sent++;
    }
    return c.json({ sent, skipped: size - people.length + taken, failed }, 200);
  });
  /** Send the reminders that are due, for one survey or all of them. */
  const remind = async ({ surveyId, now, baseUrl }: { surveyId?: string; now?: Date; baseUrl?: string } = {}) => {
    const out = { sent: 0, failed: 0 };
    if (!inviteStore) return out;
    const origin = baseUrl ?? options.publicUrl;
    if (!origin) throw new Error("Reminders need publicUrl in createApp (the links in them are absolute)");
    const at = (now ?? new Date()).toISOString();
    const surveys = new Map<string, Survey | null>();
    for (const { invite, contact } of await inviteStore.dueReminders(at, surveyId)) {
      if (!surveys.has(invite.surveyId)) surveys.set(invite.surveyId, await repo.loadSurvey(invite.surveyId));
      const survey = surveys.get(invite.surveyId);
      // A survey that is closed, deleted or full no longer wants answers.
      if (!survey) continue;
      const open = surveyAvailability(survey, { now: new Date(at), ...(survey.settings?.maxResponses !== undefined ? { completeResponses: await repo.countResponses(survey.id) } : {}) }).open;
      if (!open) continue;
      const title = textOf(survey.title, survey.defaultLocale, survey.defaultLocale);
      const token = newInviteToken(invite.id);
      // Counted before the message goes, so runs at the same time send it once and never more than `maxReminders`.
      if (!(await inviteStore.claimReminder(invite, token.hash, at))) continue;
      const delivered = await deliver(
        invite.surveyId,
        origin,
        invite.channel,
        contact,
        invite.reminderSubject ?? `Reminder: ${title}`,
        invite.reminderMessage ?? `You haven't answered "${title}" yet. It only takes a moment.`,
        token,
      );
      if (!delivered) {
        await inviteStore.releaseReminder(invite, at);
        out.failed++;
        continue;
      }
      out.sent++;
    }
    return out;
  };
  app.openapi(routes.sendReminders, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    if (!senderFor("email") && !senderFor("sms")) return c.json({ error: "This server can't send messages: pass sendMessage (or sendMail, for email) to createApp" }, 501);
    return c.json(await remind({ surveyId: id, baseUrl: options.publicUrl ?? new URL(c.req.url).origin }), 200);
  });
  app.openapi(routes.unsubscribe, async (c) => {
    if (!inviteStore) return c.json(NO_INVITATIONS, 501);
    const { id } = c.req.valid("param");
    const parsed = parseInviteToken(c.req.valid("json").token);
    const found = parsed ? await inviteStore.findInvite(id, parsed.id) : null;
    if (!parsed || !found || !parsed.matches(found.invite.tokenHashes)) return c.json({ error: "Wrong token" }, 403);
    await inviteStore.unsubscribe(id, found.invite.id, new Date().toISOString());
    return c.body(null, 204);
  });
  return { remind };
}
