import { readFileSync } from "node:fs";
import { getTableConfig } from "drizzle-orm/pg-core";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { books, recordings, subscriptions } from "../src/db/schema";

function checkNames(table: Parameters<typeof getTableConfig>[0]) {
  return getTableConfig(table).checks.map((c) => c.name);
}

describe("data-integrity CHECK constraints", () => {
  it("are declared on the schema", () => {
    expect(checkNames(subscriptions)).toEqual(
      expect.arrayContaining([
        "subscriptions_monthly_price_kes_nonnegative",
        "subscriptions_ends_on_after_started_on",
      ]),
    );
    expect(checkNames(recordings)).toContain("recordings_duration_seconds_nonnegative");
    expect(checkNames(books)).toContain("books_page_count_positive");
  });

  it("are shipped in a checked-in migration", () => {
    // The schema alone protects nothing: production only gets what
    // `npm run db:migrate` applies from ./drizzle.
    const journal: { entries: { tag: string }[] } = JSON.parse(
      readFileSync("drizzle/meta/_journal.json", "utf8"),
    );
    const sql = journal.entries
      .map(({ tag }) => readFileSync(`drizzle/${tag}.sql`, "utf8"))
      .join("\n");
    for (const name of [
      ...checkNames(subscriptions),
      ...checkNames(recordings),
      ...checkNames(books),
    ]) {
      // The last statement wins: a drop followed by a re-add is fine.
      const added = sql.lastIndexOf(`ADD CONSTRAINT "${name}" CHECK`);
      const dropped = sql.lastIndexOf(`DROP CONSTRAINT "${name}"`);
      expect(added, `${name} is not in the final migrated schema`).toBeGreaterThan(dropped);
    }
  });
});

// Runs only against a disposable database, e.g.
// TEST_DATABASE_URL=postgres://app:app@localhost:5432/app_test npm test
// The migrations are applied to it first.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("data-integrity CHECK constraints (Postgres)", () => {
  let client: Client;

  beforeAll(async () => {
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    client = new Client({ connectionString: url });
    await client.connect();
    await migrate(drizzle({ client }), { migrationsFolder: "drizzle" });
  });

  afterAll(async () => {
    await client?.end();
  });

  // Each case runs in a rolled-back transaction so the database stays clean.
  async function attempt(statements: string[]) {
    await client.query("BEGIN");
    try {
      const user = await client.query(
        `insert into users (email, name, password_hash)
         values (gen_random_uuid() || '@example.test', 'Test', 'x') returning id`,
      );
      const subscriber = await client.query(
        "insert into subscribers (user_id) values ($1) returning id",
        [user.rows[0].id],
      );
      const storyteller = await client.query(
        "insert into storytellers (subscriber_id, full_name) values ($1, 'Elder') returning id",
        [subscriber.rows[0].id],
      );
      const prompt = await client.query(
        "insert into prompts (storyteller_id, week_number, body) values ($1, 1, 'Q') returning id",
        [storyteller.rows[0].id],
      );
      const ids = {
        subscriber: subscriber.rows[0].id,
        storyteller: storyteller.rows[0].id,
        prompt: prompt.rows[0].id,
      };
      for (const s of statements) {
        await client.query(
          s
            .replaceAll(":subscriber", `'${ids.subscriber}'`)
            .replaceAll(":storyteller", `'${ids.storyteller}'`)
            .replaceAll(":prompt", `'${ids.prompt}'`),
        );
      }
    } finally {
      await client.query("ROLLBACK");
    }
  }

  it("accepts valid rows, including open-ended and free subscriptions", async () => {
    await expect(
      attempt([
        "insert into subscriptions (subscriber_id, monthly_price_kes) values (:subscriber, 0)",
        `insert into subscriptions (subscriber_id, monthly_price_kes, started_on, ends_on)
         values (:subscriber, 1000, '2026-01-01', '2027-01-01')`,
        "insert into recordings (prompt_id, kind, media_url, duration_seconds) values (:prompt, 'audio', 'u', 0)",
        "insert into books (storyteller_id, title, page_count) values (:storyteller, 'B', 120)",
        "insert into books (storyteller_id, title) values (:storyteller, 'Draft')",
      ]),
    ).resolves.toBeUndefined();
  });

  it.each([
    [
      "subscriptions_monthly_price_kes_nonnegative",
      "insert into subscriptions (subscriber_id, monthly_price_kes) values (:subscriber, -500)",
    ],
    [
      "subscriptions_ends_on_after_started_on",
      `insert into subscriptions (subscriber_id, monthly_price_kes, started_on, ends_on)
       values (:subscriber, 1000, '2026-06-01', '2026-01-01')`,
    ],
    [
      "recordings_duration_seconds_nonnegative",
      "insert into recordings (prompt_id, kind, media_url, duration_seconds) values (:prompt, 'audio', 'u', -1)",
    ],
    [
      "books_page_count_positive",
      "insert into books (storyteller_id, title, page_count) values (:storyteller, 'B', 0)",
    ],
  ])("rejects rows violating %s", async (constraint, statement) => {
    await expect(attempt([statement])).rejects.toMatchObject({ constraint });
  });
});
