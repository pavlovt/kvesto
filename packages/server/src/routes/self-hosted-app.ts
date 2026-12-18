import type { OpenAPIHono } from "@hono/zod-openapi";
import { fullBundle } from "../hosted.js";
import { APP_CSP, APP_CSS, APP_JS, appBundles, appPage } from "../selfhosted.js";
import * as routes from "../routes.js";
import type { AppContext } from "../context.js";

/** The self-hosted app page and its assets (`options.app`). */
export function registerSelfHostedApp(app: OpenAPIHono, ctx: AppContext): void {
  const { options, hostedHeaders, sendAsset } = ctx;
  if (options.app) {
    const title = typeof options.app === "object" && options.app.title ? options.app.title : "Kvesto";
    const NO_APP = "The app needs @kvesto/editor and @kvesto/dashboard installed next to the server.";
    const pageHeaders = { ...hostedHeaders, "content-type": "text/html; charset=utf-8", "content-security-policy": APP_CSP, "cache-control": "no-store" };
    app.openapi(routes.appPage, (c) => (appBundles() ? c.body(appPage(title), 200, pageHeaders) : c.body(NO_APP, 501, { "content-type": "text/plain; charset=utf-8" })));
    app.openapi(routes.invitationPage, (c) => (appBundles() ? c.body(appPage(title), 200, pageHeaders) : c.body(NO_APP, 501, { "content-type": "text/plain; charset=utf-8" })));
    app.openapi(routes.appAsset, (c) => {
      const bundles = appBundles();
      if (!bundles) return c.body(NO_APP, 501, { "content-type": "text/plain; charset=utf-8" });
      const { file } = c.req.valid("param");
      const [body, type] =
        file === "app.js" ? [APP_JS, "text/javascript"] : file === "kvesto.js" ? [fullBundle(), "text/javascript"] : file === "app.css" ? [APP_CSS, "text/css"] : file === "editor.js" ? [bundles.editor, "text/javascript"] : [bundles.dashboard, "text/javascript"];
      return sendAsset(c, `app/${file}`, body, type, "no-cache");
    });
  }
}
