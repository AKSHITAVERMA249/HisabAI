import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');

const FORBIDDEN_FRONTEND_PATTERNS = [
  /service_role/i,
  /SUPABASE_SERVICE_ROLE_KEY/,
  /WHATSAPP_APP_SECRET/,
  /PAYMENT_WEBHOOK_SECRET/,
  /INTERNAL_REMINDERS_TOKEN/,
];

const FORBIDDEN_LIVE_KEY_PATTERNS = [
  /sk_live_[0-9a-zA-Z]{16,}/,
  /AIza[0-9A-Za-z\-_]{35}/,
  /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/,
];

function walkFiles(dirPath) {
  const results = [];
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === 'node_modules' ||
        entry.name === '.git' ||
        entry.name === 'playwright-report'
      ) {
        continue;
      }
      results.push(...walkFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs|json|yaml|yml|md)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const failures = [];

// 1. Check frontend source + built bundles for privileged backend tokens/secrets
for (const frontendRoot of ['apps/web/src', 'apps/web/dist', 'apps/admin/src', 'apps/admin/dist']) {
  for (const file of walkFiles(path.join(root, frontendRoot))) {
    if (file.includes('__tests__')) continue;
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of FORBIDDEN_FRONTEND_PATTERNS) {
      if (pattern.test(content)) {
        failures.push(`Frontend secret exposure (${pattern}) in ${path.relative(root, file)}`);
      }
    }
  }
}

// 2. Scan repository files for accidental live credentials / private keys
for (const dir of ['apps', 'packages', 'scripts', 'docs', 'supabase', 'n8n']) {
  for (const file of walkFiles(path.join(root, dir))) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of FORBIDDEN_LIVE_KEY_PATTERNS) {
      if (pattern.test(content)) {
        failures.push(`Potential live credential (${pattern}) in ${path.relative(root, file)}`);
      }
    }
  }
}

// 3. Ensure .env files are never tracked by git
try {
  const tracked = execSync('git ls-files', { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  for (const file of tracked) {
    if (file.endsWith('.env') || file.endsWith('.env.local')) {
      failures.push(`Secret file tracked in git: ${file}`);
    }
  }
} catch {
  // Ignore when executed outside a git worktree
}

// 4. Ensure Pino logger redacts all sensitive API keys and webhook secrets
const loggerFile = fs.readFileSync(path.join(root, 'apps/api/src/lib/logger.ts'), 'utf8');
for (const requiredRedact of [
  'SUPABASE_SERVICE_ROLE_KEY',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_ACCESS_TOKEN',
  'GEMINI_API_KEY',
  'PAYMENT_WEBHOOK_SECRET',
  'INTERNAL_REMINDERS_TOKEN',
]) {
  if (!loggerFile.includes(requiredRedact)) {
    failures.push(`Missing PII/secret redaction in apps/api/src/lib/logger.ts: ${requiredRedact}`);
  }
}

if (failures.length > 0) {
  console.error('Security check FAILED:');
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}

console.log(
  'Security check PASSED: zero leaked frontend secrets, tracked .env files, live keys, or unredacted API secrets.',
);
