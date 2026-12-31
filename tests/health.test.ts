import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/db", () => ({ pool: { connect: vi.fn() } }));

import { pool } from "@/db";
import { GET } from "../src/app/api/health/route";

const connect = pool.connect as unknown as Mock;

function fakeClient(query: unknown) {
  const release = vi.fn();
  return { query, release };
}

describe("GET /api/health", () => {
  beforeEach(() => {
    connect.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns ok and gives a healthy connection back to the pool", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const client = fakeClient(query);
    connect.mockResolvedValue(client);

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(query).toHaveBeenCalledWith("RESET statement_timeout");
    expect(client.release).toHaveBeenCalledWith();
  });

  it("returns 503 when no connection can be checked out", async () => {
    connect.mockRejectedValue(new Error("connection refused"));

    const response = await GET();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ ok: false });
  });

  it("destroys the connection when a query fails", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error("boom"));
    const client = fakeClient(query);
    connect.mockResolvedValue(client);

    const response = await GET();

    expect(response.status).toBe(503);
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it("returns 503 and destroys the connection when the database stalls", async () => {
    vi.useFakeTimers();
    const client = fakeClient(vi.fn(() => new Promise(() => {})));
    connect.mockResolvedValue(client);

    const pending = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const response = await pending;

    expect(response.status).toBe(503);
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it("bounds the whole probe, not each query independently", async () => {
    vi.useFakeTimers();
    // Each query succeeds after 2s. Individually they fit in a 5s budget, but
    // three of them together exceed it, so the probe must abandon the client.
    const query = vi.fn(
      () => new Promise((resolve) => setTimeout(() => resolve({ rows: [] }), 2_000)),
    );
    const client = fakeClient(query);
    connect.mockResolvedValue(client);

    const pending = GET();
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(1_000);
    const response = await pending;

    expect(response.status).toBe(503);
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it("does not start a query once the deadline budget has expired", async () => {
    vi.useFakeTimers();
    // Two 2.5s queries consume the whole 5s budget. The third query must not
    // be started at all: starting it and then throwing on the expired budget
    // would leave an unobserved promise behind.
    const query = vi.fn(
      () => new Promise((resolve) => setTimeout(() => resolve({ rows: [] }), 2_500)),
    );
    const client = fakeClient(query);
    connect.mockResolvedValue(client);

    const pending = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const response = await pending;

    expect(response.status).toBe(503);
    expect(query).toHaveBeenCalledTimes(2);
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it("bounds the checkout when the pool has no free client", async () => {
    vi.useFakeTimers();
    // A full pool queues connect() indefinitely; connectionTimeoutMillis does
    // not apply to that wait. The probe must still answer within its deadline.
    connect.mockImplementation(() => new Promise(() => {}));

    const pending = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const response = await pending;

    expect(response.status).toBe(503);
  });

  it("discards a connection that arrives after the checkout deadline", async () => {
    vi.useFakeTimers();
    const client = fakeClient(vi.fn());
    connect.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(client), 6_000)),
    );

    const pending = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const response = await pending;

    expect(response.status).toBe(503);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it("does not leave an unhandled rejection when a timed-out query rejects late", async () => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const query = vi.fn(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error("connection terminated")), 6_000);
          }),
      );
      const client = fakeClient(query);
      connect.mockResolvedValue(client);

      const pending = GET();
      // Let the deadline fire while the query is still in flight.
      await vi.advanceTimersByTimeAsync(5_000);
      const response = await pending;

      expect(response.status).toBe(503);
      expect(client.release).toHaveBeenCalledWith(true);

      // The abandoned query rejects after the probe has already answered; this
      // must not surface as an unhandled rejection.
      await vi.advanceTimersByTimeAsync(1_000);
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
