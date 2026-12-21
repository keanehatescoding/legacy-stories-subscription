import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required to seed");
  process.exitCode = 1;
} else {
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000 });
  let failed = false;
  try {
    const result = await pool.query("select 1 as ok");
    if (result.rows[0]?.ok !== 1) throw new Error("unexpected database response");
    console.log("Database reachable. No demo seed data is defined yet.");
  } catch (err) {
    failed = true;
    console.error(err);
  } finally {
    // Bound cleanup: a stuck client would make pool.end() hang forever and mask
    // the original failure, the same failure mode fixed for db:migrate (#19).
    const forceExit = setTimeout(() => {
      console.error("Timed out closing database pool after seed.");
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
}
