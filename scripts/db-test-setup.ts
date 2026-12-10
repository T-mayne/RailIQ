/**
 * Create a fresh, isolated `railiq_test` database on the LOCAL Supabase Postgres and apply
 * supabase/migrations. Tests truncate tables freely, so they must never share the dev database.
 *
 *   npm run test:db    # runs this, then the full suite against railiq_test
 */
import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";

const ADMIN_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const TEST_DB = "railiq_test";

const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
try {
  await admin.unsafe(`drop database if exists ${TEST_DB} with (force)`);
  await admin.unsafe(`create database ${TEST_DB}`);
} finally {
  await admin.end();
}

const test = postgres(ADMIN_URL.replace(/\/postgres$/, `/${TEST_DB}`), {
  max: 1,
  onnotice: () => {},
});
try {
  const files = readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const f of files) await test.unsafe(readFileSync(`supabase/migrations/${f}`, "utf8"));
  console.log(`${TEST_DB}: applied ${files.length} migration(s)`);
} finally {
  await test.end();
}
