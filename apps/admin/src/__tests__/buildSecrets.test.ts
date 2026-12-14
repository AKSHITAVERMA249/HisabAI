// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

const SENTINEL_SECRET = 'hisabai_admin_sentinel_service_role_secret';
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

describe('admin build secret leakage guard', () => {
  it('never emits service_role or SUPABASE_SERVICE_ROLE_KEY in apps/admin/dist/', async () => {
    const adminRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const distDir = path.join(adminRoot, 'dist');
    const previousServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    process.env.SUPABASE_SERVICE_ROLE_KEY = SENTINEL_SECRET;

    try {
      await build({
        configFile: path.join(adminRoot, 'vite.config.ts'),
        root: adminRoot,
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
  });
});
