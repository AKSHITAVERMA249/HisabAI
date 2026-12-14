import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadEnvOrExit } from '../apps/api/src/config/env.js';
import { computeMetaSignature } from '../apps/api/src/modules/whatsapp/signature.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({
  path: path.join(rootDir, 'apps/api/.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

function parseArgs(argv: string[]): { phone?: string; auto: boolean; apiUrl?: string } {
  let phone: string | undefined;
  let apiUrl: string | undefined;
  let auto = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--auto') {
      auto = true;
    } else if (arg === '--phone' && argv[i + 1]) {
      phone = argv[i + 1];
      i += 1;
    } else if (arg === '--api-url' && argv[i + 1]) {
      apiUrl = argv[i + 1];
      i += 1;
    }
  }

  return { phone, auto, apiUrl };
}

function buildTextWebhookPayload(phoneDigits: string, text: string, messageId: string): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'sim-waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '910000000000',
                phone_number_id: 'sim-phone-id',
              },
              messages: [
                {
                  from: phoneDigits,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

async function postSignedWebhook(
  webhookUrl: string,
  appSecret: string,
  rawBody: string,
): Promise<number> {
  const sig = computeMetaSignature(Buffer.from(rawBody, 'utf8'), appSecret);
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': sig,
    },
    body: rawBody,
  });
  return res.status;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const env = loadEnvOrExit({ skipDotenv: true });
  const baseUrl = (args.apiUrl ?? env.API_PUBLIC_URL).replace(/\/+$/, '');
  const webhookUrl = `${baseUrl}/api/webhooks/whatsapp`;

  if (args.auto) {
    const phoneDigits = (args.phone ?? '919876543210').replace(/\D/g, '');
    const sampleMessages = ['menu', 'hisab'];
    for (const msg of sampleMessages) {
      const payload = buildTextWebhookPayload(phoneDigits, msg, `wamid.sim.${crypto.randomUUID()}`);
      const status = await postSignedWebhook(webhookUrl, env.WHATSAPP_APP_SECRET, payload);
      console.log(`POST ${webhookUrl} ("${msg}") -> HTTP ${status}`);
    }
    return;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('\nHisabAI — Signed WhatsApp Webhook Simulator');
    console.log(`Target: ${webhookUrl}\n`);
    const rawPhone =
      args.phone ?? (await rl.question('Sender WhatsApp phone (e.g. 919876543210): '));
    const phoneDigits = rawPhone.replace(/\D/g, '');

    console.log('Type messages to send as signed webhooks (type "exit" to quit):\n');
    while (true) {
      const line = await rl.question('You > ');
      const trimmed = line.trim();
      if (trimmed.toLowerCase() === 'exit') {
        break;
      }
      if (!trimmed) {
        continue;
      }

      const payload = buildTextWebhookPayload(
        phoneDigits,
        trimmed,
        `wamid.sim.${crypto.randomUUID()}`,
      );
      const status = await postSignedWebhook(webhookUrl, env.WHATSAPP_APP_SECRET, payload);
      console.log(`-> Signed webhook delivered (HTTP ${status})\n`);
    }
  } finally {
    rl.close();
  }
}

void main();
