import type { PoolClient } from "pg";
import { pool } from "@/db";

// The platform's health check (`.railway/railway.ts` -> healthcheck) calls this.
// It asks Postgres as well, so a bad or unreachable DATABASE_URL fails the
// deploy rather than going live and then 500ing on every request.
export const dynamic = "force-dynamic";

const DEADLINE_MS = 5_000;

// statement_timeout bounds server-side execution, but the client can still
// wait forever for response packets. Bound every await by the time left on the
// probe's single deadline, so a sequence of slow-but-successful queries cannot
// push the response past the platform's healthcheck timeout.
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("health probe timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function remaining(deadline: number): number {
  const ms = deadline - Date.now();
  if (ms <= 0) throw new Error("health probe timed out");
  return ms;
}

export async function GET() {
  const deadline = Date.now() + DEADLINE_MS;
  let client: PoolClient | undefined;
  let healthy = false;
  // connectionTimeoutMillis only covers opening a new connection; connect()
  // can queue forever when every pooled client is checked out. Bound the
  // checkout too so the probe always answers.
  const checkout = pool.connect();
  try {
    client = await withDeadline(checkout, remaining(deadline));
    // connectionTimeoutMillis covers connection setup; the statement timeout
    // covers execution on this checked-out session. Reset it afterwards so it
    // cannot leak into later queries when the session is reused.
    await withDeadline(client.query("SET statement_timeout = 5000"), remaining(deadline));
    await withDeadline(client.query("select 1"), remaining(deadline));
    await withDeadline(client.query("RESET statement_timeout"), remaining(deadline));
    healthy = true;
    return Response.json({ ok: true });
  } catch (err) {
    // Log the cause but keep the response minimal: the platform only needs to
    // know whether the database answered.
    console.error("Health check failed: the database didn't answer", err);
    return Response.json({ ok: false }, { status: 503 });
  } finally {
    if (client) {
      if (healthy) {
        // The session answered and is idle: return it to the pool for reuse.
        client.release();
      } else {
        // A failed or timed-out query may still be in flight on the server.
        // Discard this client rather than returning a possibly-stalled session.
        client.release(true);
      }
    } else {
      // The deadline can fire while the pool is still waiting to hand out a
      // client. Discard that client if it arrives later instead of leaking it.
      void checkout.then((late) => late.release(true)).catch(() => {});
    }
  }
}
