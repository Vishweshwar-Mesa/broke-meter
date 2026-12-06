// Applies supabase/migrations/*.sql in order (each in a transaction), recording them in public._migrations.
// Usage: node --env-file=.env.local scripts/migrate.mjs   (uses POSTGRES_URL_NON_POOLING; never prints it)
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const url = process.env.POSTGRES_URL_NON_POOLING;
if (!url) throw new Error("POSTGRES_URL_NON_POOLING not set");
const client = new pg.Client({ connectionString: url.replace(/[?&]sslmode=[^&]*/, ""), ssl: { rejectUnauthorized: false } });
await client.connect();
await client.query("create table if not exists public._migrations (name text primary key, at timestamptz default now())");
await client.query("alter table public._migrations enable row level security");
const dir = path.join(process.cwd(), "supabase", "migrations");
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
  const done = await client.query("select 1 from public._migrations where name = $1", [f]);
  if (done.rowCount) {
    console.log("skip", f);
    continue;
  }
  await client.query("begin");
  try {
    await client.query(fs.readFileSync(path.join(dir, f), "utf8"));
    await client.query("insert into public._migrations (name) values ($1)", [f]);
    await client.query("commit");
    console.log("applied", f);
  } catch (e) {
    await client.query("rollback");
    console.error("failed", f, e.message);
    process.exitCode = 1;
    break;
  }
}
await client.end();
