// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

const SENTINEL_SECRET = 'hisabai_sentinel_service_role_secret_do_not_leak';
const FORBIDDEN_PATTERNS = ['service_role', 'SUPABASE_SERVICE_ROLE_KEY', SENTINEL_SECRET];

function collectFilesRecursively(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFilesRecursively(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

describe('web build secret leakage guard', () => {
  it('never emits service_role or SUPABASE_SERVICE_ROLE_KEY in apps/web/dist/', async () => {
    const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const distDir = path.join(webRoot, 'dist');
    const previousServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    process.env.SUPABASE_SERVICE_ROLE_KEY = SENTINEL_SECRET;

    try {
      await build({
        configFile: path.join(webRoot, 'vite.config.ts'),
        root: webRoot,
        logLevel: 'silent',
      });

      expect(fs.existsSync(distDir)).toBe(true);

      const emittedFiles = collectFilesRecursively(distDir);
      expect(emittedFiles.length).toBeGreaterThan(0);

      for (const filePath of emittedFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        for (const pattern of FORBIDDEN_PATTERNS) {
          const msg = `Forbidden secret pattern "${pattern}" found in ${filePath}`;
          expect(content, msg).not.toContain(pattern);
        }
      }
    } finally {
      if (previousServiceRoleKey === undefined) {
        delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      } else {
        process.env.SUPABASE_SERVICE_ROLE_KEY = previousServiceRoleKey;
      }
    }
  }, 60_000);

  it('never references service_role in apps/web source files outside tests', () => {
    const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const sourceFiles = [
      path.join(webRoot, 'index.html'),
      path.join(webRoot, '.env.example'),
      ...collectFilesRecursively(path.join(webRoot, 'src')).filter(
        (filePath) => !filePath.includes(`${path.sep}__tests__${path.sep}`),
      ),
    ];

    for (const filePath of sourceFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content, `service_role referenced in ${filePath}`).not.toContain('service_role');
      expect(content, `SUPABASE_SERVICE_ROLE_KEY referenced in ${filePath}`).not.toContain(
        'SUPABASE_SERVICE_ROLE_KEY',
      );
    }
  });
});
