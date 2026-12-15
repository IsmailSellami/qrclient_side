import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

export function getConnectionString(connectionString) {
  if (!connectionString) return connectionString;
  const url = new URL(connectionString);
  // This app uses explicit transactions and unnamed queries, with no session
  // state. Share backend connections instead of reserving a session per client.
  if (url.hostname.endsWith('.pooler.supabase.com') && (!url.port || url.port === '5432')) {
    url.port = '6543';
    return url.toString();
  }
  return connectionString;
}

export const pool = new pg.Pool({
  ...getPoolOptions(process.env.DATABASE_URL),
  max: 1,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000,
  allowExitOnIdle: true,
});

// pg removes the failed idle client; a later query can open a new connection.
pool.on('error', () => console.error('Idle database connection failed'));

// New/empty Supabase projects (different .env) may not have the security tables
// this app relies on for rate limiting and idempotent checkout. Create only the
// minimal schema/tables (non-destructive) so the app can run against any DB.
let securitySchemaReady;
export function ensureSecuritySchema(db = pool) {
  if (!securitySchemaReady) {
    securitySchemaReady = (async () => {
      await db.query(`
        CREATE SCHEMA IF NOT EXISTS app_private;
        CREATE TABLE IF NOT EXISTS app_private.rate_limits (
          key text PRIMARY KEY, bucket bigint NOT NULL, hits integer NOT NULL,
          expires_at timestamptz NOT NULL DEFAULT now() + interval '2 hours'
        );
        CREATE INDEX IF NOT EXISTS rate_limits_expiry ON app_private.rate_limits(expires_at);
        CREATE TABLE IF NOT EXISTS app_private.checkout_requests (
          scope text NOT NULL, key text NOT NULL, principal text NOT NULL,
          digest text NOT NULL, response jsonb NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(scope,key)
        );
      `);
    })().catch(err => {
      securitySchemaReady = null; // allow retry on next request
      throw err;
    });
  }
  return securitySchemaReady;
}

export function getPoolOptions(connectionString) {
  let clean = getConnectionString(connectionString);
  if (clean) {
    const url = new URL(clean);
    // pg connection-string SSL options override its ssl object. Strip them so
    // the explicit ssl config below is authoritative.
    for (const key of ['ssl','sslmode','sslcert','sslkey','sslrootcert','uselibpqcompat']) url.searchParams.delete(key);
    clean = url.toString();
  }

  const ca = process.env.SUPABASE_DB_CA ? process.env.SUPABASE_DB_CA.replace(/\\n/g, '\n') : undefined;
  const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'false' ? false : true;
  return {
    connectionString: clean,
    ssl: ca
      ? { rejectUnauthorized: true, ca }
      : { rejectUnauthorized }
  };
}

export const supabase = process.env.SUPABASE_URL && process.env.SUPABASE_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY)
  : null;

// Each OTP call gets an isolated client: verifyOtp mutates client session state.
export const authFactory = process.env.SUPABASE_URL && (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_KEY)
  ? () => createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }).auth
  : null;

// Preserve the local server's additive schema setup. Never drop existing data.
export async function initializeLocalDatabase() {
  await pool.query(`CREATE TABLE IF NOT EXISTS qr_code (
    id TEXT PRIMARY KEY,
    points NUMERIC(10,3) NOT NULL DEFAULT 0,
    name TEXT NOT NULL DEFAULT ''
  )`);
  await pool.query("ALTER TABLE orderr ADD COLUMN IF NOT EXISTS paid TEXT DEFAULT 'non'");
  await pool.query('ALTER TABLE orderr ADD COLUMN IF NOT EXISTS prix NUMERIC(10,2)');
  await pool.query('ALTER TABLE promotion ADD COLUMN IF NOT EXISTS minimum_purchase_amount NUMERIC(10,2) DEFAULT 0');
}
