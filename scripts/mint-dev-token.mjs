// Mint a real access token for local MCP testing (replaces the milestone-1
// DEV_MCP_TOKEN stub). Creates (or reuses) a dev user and a dev OAuth client,
// then inserts a token pair the same way /oauth/token would.
//
// Works against Neon or any Postgres (self-hosted, Docker). Usage, with
// DATABASE_URL and TOKEN_HASH_PEPPER in the environment:
//   node scripts/mint-dev-token.mjs
import { createHash, randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import pg from "pg";

const url = process.env.DATABASE_URL;
const pepper = process.env.TOKEN_HASH_PEPPER;
if (!url || !pepper) {
  console.error("Set DATABASE_URL and TOKEN_HASH_PEPPER in the environment.");
  process.exit(1);
}

// Same choice as lib/db/client.ts.
const forced = process.env.DATABASE_DRIVER;
const useNeon =
  forced === "neon" ||
  (forced !== "pg" && new URL(url).hostname.endsWith(".neon.tech"));

let pool;
async function query(text, params = []) {
  if (useNeon) return neon(url).query(text, params);
  pool ??= new pg.Pool({ connectionString: url });
  return (await pool.query(text, params)).rows;
}

const [user] = await query(`
  insert into users (clerk_user_id, handle, email, display_name)
  values ('dev_local_user', 'dev', 'dev@localhost.invalid', 'Local Dev User')
  on conflict (clerk_user_id) do update set email = excluded.email
  returning id, handle
`);

const [client] = await query(`
  insert into oauth_clients (client_id, registration_type, client_name, redirect_uris)
  values ('ofp_client_local_dev', 'dcr', 'Local Dev Client', array['http://localhost:9999/callback'])
  on conflict (client_id) do update set client_name = excluded.client_name
  returning id, client_name
`);

const token = `ofp_at_${randomBytes(32).toString("base64url")}`;
const hash = createHash("sha256")
  .update(token + pepper, "utf8")
  .digest("hex");
await query(
  `insert into oauth_tokens (token_hash, kind, client_id, user_id, scopes, expires_at)
   values ($1, 'access', $2, $3, array['docs:read','docs:write'], now() + interval '1 hour')`,
  [hash, client.id, user.id],
);
await pool?.end();

console.log(
  `Minted 1h access token for @${user.handle} via ${client.client_name}:`,
);
console.log(token);
