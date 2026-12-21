import type { OpenAPIHono } from "@hono/zod-openapi";
import { userBody, nowIso } from "../app-helpers.js";
import { tokenOf } from "../tokens.js";
import { roleCovers, roleOf, slugOf, userOf } from "../workspaces.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

const NO_USERS = { error: "This repository doesn't store users" };

/** Users, workspaces, members and workspace invitations. */
export function registerPeople(app: OpenAPIHono, ctx: AppContext): void {
  const { options, log, people } = ctx;
  app.openapi(routes.getMe, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const user = userOf(c);
    if (!user) return c.json({ error: "Not signed in as a user" }, 404);
    const mine = await people.listWorkspaces(user.id);
    const workspaceOnly = user.local && !user.siteRole;
    return c.json({ user: userBody(user), workspaces: mine.map((m) => ({ ...m.workspace, role: m.role })), workspaceOnly }, 200);
  });
  app.openapi(routes.listUsers, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    return c.json({ items: (await people.listUsers()).map(userBody) }, 200);
  });
  app.openapi(routes.setUserDisabled, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const ok = await people.setDisabled(c.req.valid("param").userId, c.req.valid("json").disabled, nowIso());
    return ok ? c.body(null, 204) : c.json({ error: "No such user" }, 404);
  });
  app.openapi(routes.createWorkspace, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    // A token is for its own workspace (or the site): a new workspace, owned by its maker, is made by them signed in (audit S6c).
    if (tokenOf(c)) return c.json({ error: "An API token can't make a workspace: sign in" }, 403);
    const user = userOf(c);
    if (!user) return c.json({ error: "Not signed in as a user" }, 404);
    const { name, slug } = c.req.valid("json");
    const made = await people.createWorkspace({ name, slug: slug ?? slugOf(name) }, user.id, nowIso());
    return made ? c.json(made, 201) : c.json({ error: "That slug is taken" }, 409);
  });
  app.openapi(routes.listWorkspaces, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const user = userOf(c);
    const mine = user ? await people.listWorkspaces(user.id) : [];
    return c.json({ items: mine.map((m) => ({ ...m.workspace, role: m.role })) }, 200);
  });
  app.openapi(routes.listMembers, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId } = c.req.valid("param");
    if (!(await people.getWorkspace(workspaceId))) return c.json({ error: "No such workspace" }, 404);
    return c.json({ items: (await people.listMembers(workspaceId)).map((m) => ({ user: userBody(m.user), role: m.role })) }, 200);
  });
  app.openapi(routes.setMember, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId, userId } = c.req.valid("param");
    if (!(await people.getWorkspace(workspaceId)) || !(await people.getUser(userId))) return c.json({ error: "No such workspace or user" }, 404);
    return (await people.setMember(workspaceId, userId, c.req.valid("json").role, nowIso())) ? c.body(null, 204) : c.json({ error: "A workspace needs at least one owner" }, 409);
  });
  app.openapi(routes.removeMember, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId, userId } = c.req.valid("param");
    if ((await people.roleIn(userId, workspaceId)) === null) return c.json({ error: "No such member" }, 404);
    return (await people.removeMember(workspaceId, userId, nowIso())) ? c.body(null, 204) : c.json({ error: "The last owner can't be removed" }, 409);
  });
  app.openapi(routes.createInvitation, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId } = c.req.valid("param");
    const body = c.req.valid("json");
    const workspace = await people.getWorkspace(workspaceId);
    if (!workspace) return c.json({ error: "No such workspace" }, 404);
    const mine = roleOf(c);
    if (mine && !roleCovers(mine, body.role)) return c.json({ error: "You can't invite someone with a higher role than your own" }, 403);
    const { invitation, token } = await people.createInvitation({ workspaceId, email: body.email, role: body.role, createdBy: userOf(c)?.id ?? null, ...(body.expiresInDays ? { expiresInDays: body.expiresInDays } : {}) }, nowIso());
    // The token travels in the fragment, so it isn't sent to servers or written to their logs.
    const link = `${(options.publicUrl ?? new URL(c.req.url).origin).replace(/\/$/, "")}/accept-invitation#token=${encodeURIComponent(token)}`;
    if (options.sendMail) {
      const send = options.sendMail;
      void Promise.resolve(send({ to: invitation.email, subject: `You are invited to ${workspace.name}`, text: `You were invited to the workspace "${workspace.name}" as ${invitation.role}.\n\nAccept the invitation (sign in with this email address): ${link}\n\nThe link works once and expires on ${invitation.expiresAt.slice(0, 10)}.` })).catch((e) =>
        log.error("[kvesto] sending an invitation failed", e),
      );
    }
    return c.json({ invitation, token, link }, 201);
  });
  app.openapi(routes.listInvitations, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId } = c.req.valid("param");
    if (!(await people.getWorkspace(workspaceId))) return c.json({ error: "No such workspace" }, 404);
    return c.json({ items: await people.listInvitations(workspaceId) }, 200);
  });
  app.openapi(routes.revokeInvitation, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { workspaceId, invitationId } = c.req.valid("param");
    return (await people.revokeInvitation(workspaceId, invitationId, nowIso())) ? c.body(null, 204) : c.json({ error: "No such open invitation" }, 404);
  });
  app.openapi(routes.acceptInvitation, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const user = userOf(c);
    if (!user) return c.json({ error: "Not signed in as a user" }, 404);
    const result = await people.acceptInvitation(c.req.valid("json").token, user, nowIso());
    if (result.ok) return c.json({ workspace: result.workspace, role: result.role }, 200);
    if (result.reason === "invalid") return c.json({ error: "No such invitation" }, 404);
    if (result.reason === "email") return c.json({ error: "This invitation is for another email address" }, 403);
    return c.json({ error: `The invitation was ${result.reason === "expired" ? "expired" : result.reason === "used" ? "already used" : "revoked"}` }, 410);
  });
}

/** Sharing one survey with one user. */
export function registerSurveySharing(app: OpenAPIHono, ctx: AppContext): void {
  const { repo, people } = ctx;
  app.openapi(routes.shareSurvey, async (c) => {
    if (!people) return c.json(NO_USERS, 501);
    const { id, userId } = c.req.valid("param");
    const { role } = c.req.valid("json");
    if (!(await repo.surveyExists(id)) || !(await people.getUser(userId))) return c.json({ error: "No such survey or user" }, 404);
    const mine = roleOf(c);
    if (role && mine && !roleCovers(mine, role)) return c.json({ error: "You can't share with a higher role than your own" }, 403);
    await people.shareSurvey(id, userId, role);
    return c.body(null, 204);
  });
}
