import type { OpenAPIHono } from "@hono/zod-openapi";
import type { } from "@kvesto/core";
import { guardOutboundUrl } from "../outbound.js";
import { newWebhookSecret } from "../webhooks.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** A survey's webhooks and their deliveries. */
export function registerWebhooks(app: OpenAPIHono, ctx: AppContext): void {
  const { options, repo } = ctx;
  app.openapi(routes.createWebhook, async (c) => {
    const { id } = c.req.valid("param");
    const { url, events } = c.req.valid("json");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    try {
      await guardOutboundUrl(url, options.webhooks?.outbound);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return c.json({ error: "The URL can't be used", issues: [{ path: ["url"], message }] }, 400);
    }
    const { secret, ...hook } = await repo.createWebhook({ surveyId: id, url, events, secret: newWebhookSecret() });
    return c.json({ id: hook.id, url: hook.url, events: hook.events, createdAt: hook.createdAt, secret }, 201);
  });

  app.openapi(routes.listWebhooks, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await repo.surveyExists(id))) return c.json({ error: "Survey not found" }, 404);
    const items = (await repo.listWebhooks(id)).map(({ secret: _s, surveyId: _id, ...h }) => h);
    return c.json({ items }, 200);
  });

  app.openapi(routes.deleteWebhook, async (c) => {
    const { id, webhookId } = c.req.valid("param");
    return (await repo.deleteWebhook(id, webhookId)) ? c.body(null, 204) : c.json({ error: "Webhook not found" }, 404);
  });

  app.openapi(routes.listDeliveries, async (c) => {
    const { id, webhookId } = c.req.valid("param");
    if (!(await repo.listWebhooks(id)).some((h) => h.id === webhookId)) return c.json({ error: "Webhook not found" }, 404);
    const items = (await repo.listDeliveries(webhookId, 100)).map(({ payload: _p, webhookId: _w, ...d }) => d);
    return c.json({ items }, 200);
  });
}
