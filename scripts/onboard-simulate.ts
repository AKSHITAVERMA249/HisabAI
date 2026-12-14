import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadEnvOrExit } from '../apps/api/src/config/env.js';
import { createDbPool } from '../apps/api/src/db/pool.js';
import { createLogger } from '../apps/api/src/lib/logger.js';
import { createSupabaseAdminClient } from '../apps/api/src/lib/supabase.js';
import { createOnboardingService } from '../apps/api/src/modules/onboarding/service.js';
import { createMagicLinkService } from '../apps/api/src/services/magicLink.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({
  path: path.join(rootDir, 'apps/api/.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

function parseArgs(argv: string[]): { phone?: string; auto: boolean } {
  let phone: string | undefined;
  let auto = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--auto') {
      auto = true;
    } else if (arg === '--phone' && argv[i + 1]) {
      phone = argv[i + 1];
      i += 1;
    }
  }

  return { phone, auto };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const env = loadEnvOrExit({ skipDotenv: true });
  const logger = createLogger({ LOG_LEVEL: 'silent' });
  const pool = createDbPool(env);
  const supabaseAdmin = createSupabaseAdminClient(env);

  const magicLinkService = createMagicLinkService({
    env,
    pool,
    supabaseAdmin,
    logger,
  });

  const onboardingService = createOnboardingService({
    pool,
    supabaseAdmin,
    createMagicLink: magicLinkService.createMagicLink,
    logger,
  });

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    console.log('\nHisabAI — WhatsApp Onboarding Simulator');
    console.log('Tagline: Aapka Hisaab, Ab AI Ke Saath.\n');

    if (args.auto) {
      const phone = args.phone ?? `+9199${Math.floor(10000000 + Math.random() * 89999999)}`;
      const scriptSteps: Array<{ kind: 'text' | 'button'; value: string }> = [
        { kind: 'text', value: 'Hi' },
        { kind: 'text', value: 'Sharma Kirana Store' },
        { kind: 'button', value: 'shopkeeper' },
        { kind: 'text', value: 'Ramesh 500 udhaar' },
      ];

      for (const step of scriptSteps) {
        console.log(`> User (${step.kind}): ${step.value}`);
        const res = await onboardingService.handleOnboardingMessage({
          phone_e164: phone,
          kind: step.kind,
          value: step.value,
        });
        console.log(`< Bot [${res.state}]: ${res.reply.body}`);
        if (res.reply.buttons) {
          console.log(
            `  Buttons: ${res.reply.buttons.map((b) => `[${b.title} (${b.id})]`).join(' ')}`,
          );
        }
        console.log('');
      }
      return;
    }

    const rawPhone =
      args.phone ??
      (await rl.question('Enter simulated WhatsApp phone (E.164, e.g. +919876543210): '));
    const phone = rawPhone.trim();

    console.log('Type your messages below (type "exit" to quit). Start with "Hi".\n');

    while (true) {
      const line = await rl.question('You > ');
      const trimmed = line.trim();
      if (trimmed.toLowerCase() === 'exit') {
        break;
      }

      const kind =
        trimmed.toLowerCase() === 'shopkeeper' || trimmed.toLowerCase() === 'dairy'
          ? 'button'
          : 'text';

      const res = await onboardingService.handleOnboardingMessage({
        phone_e164: phone,
        kind,
        value: trimmed,
      });

      console.log(`\nHisabAI [${res.state}] > ${res.reply.body}`);
      if (res.reply.buttons) {
        console.log(`Buttons: ${res.reply.buttons.map((b) => `[${b.title}: ${b.id}]`).join(' ')}`);
      }
      if (res.magicLinkUrl) {
        console.log(`Magic Link URL: ${res.magicLinkUrl}`);
      }
      console.log('');

      if (res.state === 'COMPLETED') {
        break;
      }
    }
  } finally {
    rl.close();
    await pool.end();
  }
}

void main();
