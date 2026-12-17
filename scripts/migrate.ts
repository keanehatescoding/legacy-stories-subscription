import { migrate } from "drizzle-orm/node-postgres/migrator";
import { pgDb, pool } from "@/db";

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required to migrate");
  await migrate(pgDb, { migrationsFolder: "drizzle" });
  console.log("Migrations applied.");
}

try {
  await main();
} finally {
  await pool.end();
}
