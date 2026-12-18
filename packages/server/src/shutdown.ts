/**
 * Graceful shutdown for `kvesto-server`: write what the audit log still holds, end the live-editing streams, stop
 * taking connections, let requests in flight finish, close the database.
 */
import type { KvestoApp } from "./app.js";

interface ClosableServer {
  close(done: (error?: Error) => void): unknown;
  /** Node's `http.Server` has it; a connection kept alive between requests would otherwise hold the server open. */
  closeIdleConnections?(): void;
}

export function shutdown(server: ClosableServer, app: Pick<KvestoApp, "audit" | "webhooks" | "live">, closeDatabase: () => void | Promise<void>): Promise<void> {
  // First, so the entries are written even when a request never finishes and the process is stopped by force.
  const written = app.audit.flush().catch((e) => console.error("[kvesto] writing the audit log failed", e));
  // An event stream never ends by itself: `close` would wait for it for ever.
  app.live.close();
  return new Promise((resolve, reject) => {
    // A stream that just ended leaves its connection idle, after `close` looked for idle ones.
    const idle = setInterval(() => server.closeIdleConnections?.(), 100);
    server.close(() => {
      clearInterval(idle);
      written
        // The requests that finished meanwhile wrote entries too.
        .then(() => app.audit.flush())
        .then(async () => {
          app.webhooks.stop();
          await closeDatabase();
        })
        .then(resolve, reject);
    });
  });
}
