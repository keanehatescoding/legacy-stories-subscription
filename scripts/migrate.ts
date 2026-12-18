import { migrate } from "drizzle-orm/node-postgres/migrator";
import { pgDb, pool } from "@/db";

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required to migrate");
  await migrate(pgDb, { migrationsFolder: "drizzle" });
  console.log("Migrations applied.");
}

let failed = false;
try {
  await main();
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  // Bound cleanup: if a transaction's BEGIN fails before drizzle releases the
  // checked-out client, pool.end() waits forever and would mask the failure.
  const forceExit = setTimeout(() => {
    console.error("Timed out closing database pool after migration.");
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  try {
    await pool.end();
  } catch (err) {
    console.error("Failed to close database pool:", err);
    failed = true;
  }
  clearTimeout(forceExit);
}

if (failed) process.exitCode = 1;
