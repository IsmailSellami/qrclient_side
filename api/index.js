import { createApp } from '../server/app.js';
import { pool, supabase, authFactory, ensureSecuritySchema } from '../server/database.js';

const app = createApp({ pool, supabase, authFactory });

// Vercel imports the handler without opening a listening socket.
export default async function handler(req, res) {
  await ensureSecuritySchema(pool);
  return app(req, res);
}
