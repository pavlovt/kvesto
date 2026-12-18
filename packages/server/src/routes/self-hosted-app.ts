import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { APP_CSP, appFile, appFiles, appPage } from "../selfhosted.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** The self-hosted app page and its assets (`options.app`). */
export function registerSelfHostedApp(app: OpenAPIHono, ctx: AppContext): void {
  const { options, hostedHeaders, sendAsset } = ctx;
  if (options.app) {
    const title = typeof options.app === "object" && options.app.title ? options.app.title : "Kvesto";
    const NO_APP = "The app needs @kvesto/editor and @kvesto/dashboard installed next to the server.";
    const pageHeaders = { ...hostedHeaders, "content-type": "text/html; charset=utf-8", "content-security-policy": APP_CSP, "cache-control": "no-store" };
    const page = (c: Context) => {
      const files = appFiles();
      if (!files) return c.body(NO_APP, 501, { "content-type": "text/plain; charset=utf-8" });
      return c.body(appPage(title, Object.fromEntries([...files].map(([plain, f]) => [plain, f.name]))), 200, pageHeaders);
    };
    app.openapi(routes.appPage, page);
    app.openapi(routes.invitationPage, page);
    app.openapi(routes.appAsset, (c) => {
      if (!appFiles()) return c.body(NO_APP, 501, { "content-type": "text/plain; charset=utf-8" });
      const found = appFile(c.req.valid("param").file);
      if (!found) return c.body("No such file", 404, { "content-type": "text/plain; charset=utf-8" });
      // The hashed name never changes its body, so a browser keeps it; the plain name is checked on every load.
      return sendAsset(c, `app/${found.file.name}`, found.file.body, found.file.type, found.hashed ? "public, max-age=31536000, immutable" : "no-cache");
    });
  }
}
