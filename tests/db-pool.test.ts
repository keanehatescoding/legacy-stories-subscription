import { afterEach, describe, expect, it, vi } from "vitest";
import { pool } from "../src/db";

describe("database pool", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("survives an idle-client error instead of crashing the process", () => {
    // pg-pool emits 'error' on the pool when an idle pooled client dies
    // (e.g. a Postgres restart or network drop). The pool has already
    // removed the dead client at that point, so the app only needs to
    // listen and log: without a listener, EventEmitter throws on 'error'
    // and takes the whole server process down with it.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = new Error("Connection terminated unexpectedly");

    expect(pool.listenerCount("error")).toBeGreaterThan(0);
    expect(() => pool.emit("error", err)).not.toThrow();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Idle"), err);
  });
});
