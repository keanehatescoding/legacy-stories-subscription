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
// `start` is a lazy callback, not an already-created promise: remaining() must
// be checked before the underlying query/promise is created. Otherwise an
// expired budget would throw after e.g. client.query() had already started a
// query that nobody observes, leaving an unhandled rejection when the client
// is released.
function withDeadline<T>(deadline: number, start: () => Promise<T>): Promise<T> {
  const ms = remaining(deadline);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("health probe timed out")), ms);
  });
  let promise: Promise<T>;
  try {
    promise = start();
  } catch (err) {
    if (timer) clearTimeout(timer);
    throw err;
  }
  // If the deadline wins, the in-flight query can still settle later (for
  // example when the caller destroys the client). Observe it so a late
  // rejection does not surface as an unhandled rejection.
  void promise.catch(() => {});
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
    client = await withDeadline(deadline, () => checkout);
    const checkedOut = client;
    // connectionTimeoutMillis covers connection setup; the statement timeout
    // covers execution on this checked-out session. Reset it afterwards so it
    // cannot leak into later queries when the session is reused.
    await withDeadline(deadline, () => checkedOut.query("SET statement_timeout = 5000"));
    await withDeadline(deadline, () => checkedOut.query("select 1"));
    await withDeadline(deadline, () => checkedOut.query("RESET statement_timeout"));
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
