import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parseEnv } from '../apps/api/src/config/env.js';
import { createDbPool } from '../apps/api/src/db/pool.js';
import { createSupabaseAdminClient } from '../apps/api/src/lib/supabase.js';
import { createMagicLinkService } from '../apps/api/src/services/magicLink.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../apps/api/.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

async function main() {
  const env = parseEnv({
    ...process.env,
    LOG_LEVEL: 'silent',
  });
  const pool = createDbPool(env);
  const supabaseAdmin = createSupabaseAdminClient(env);

  try {
    const suffix = crypto.randomBytes(4).toString('hex');
    const digits = String(Math.floor(1000000000 + Math.random() * 8000000000));
    const phoneE164 = `+91${digits}`;
    const email = `e2e-${suffix}@hisabai.test`;

    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
      email,
      phone: phoneE164,
      password: `HisabAI-E2E-${suffix}!`,
      email_confirm: true,
      phone_confirm: true,
    });
    if (error || !created.user) {
      throw new Error(`Failed creating E2E user: ${error?.message ?? 'unknown'}`);
    }

    const userId = created.user.id;
    const businessId = crypto.randomUUID();
    const businessName = `E2E Kirana ${suffix}`;

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES ($1, $2, 'E2E Owner', 'hinglish')`,
      [userId, phoneE164],
    );
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES ($1, $2, 'shopkeeper', 'trial')`,
      [businessId, businessName],
    );
    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [businessId, userId],
    );

    const magicLinkService = createMagicLinkService({ env, pool, supabaseAdmin });
    const { url } = await magicLinkService.createMagicLink(userId);

    console.log(
      JSON.stringify({
        userId,
        businessId,
        businessName,
        phoneE164,
        magicLinkUrl: url,
      }),
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
