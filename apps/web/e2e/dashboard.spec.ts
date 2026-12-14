import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '../../..');

interface SeededE2EAccount {
  userId: string;
  businessId: string;
  businessName: string;
  phoneE164: string;
  magicLinkUrl: string;
}

function seedE2EAccount(): SeededE2EAccount {
  const apiPort = process.env.E2E_API_PORT ?? '3101';
  const webPort = process.env.E2E_WEB_PORT ?? '5174';
  const output = execFileSync(
    'pnpm',
    ['--filter', '@hisabai/api', 'exec', 'tsx', '../../scripts/e2e-seed.ts'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        API_PUBLIC_URL: `http://localhost:${apiPort}`,
        WEB_APP_URL: `http://localhost:${webPort}`,
      },
    },
  );
  const lines = output.trim().split('\n');
  return JSON.parse(lines[lines.length - 1]!) as SeededE2EAccount;
}

test('magic link -> add customer -> add credit -> see balance', async ({ page }) => {
  const seeded = seedE2EAccount();

  // 1. Open WhatsApp magic link and land authenticated on Dashboard
  await page.goto(seeded.magicLinkUrl);
  await page.waitForURL('**/dashboard');
  await expect(page.getByRole('heading', { name: /aaj ka hisaab/i })).toBeVisible();
  await expect(page.getByText(seeded.businessName)).toBeVisible();

  // 2. Navigate to Customers page and create a customer
  await page
    .getByRole('link', { name: /grahak/i })
    .first()
    .click();
  await page.waitForURL('**/customers');
  await page.getByRole('button', { name: /\+ naya grahak/i }).click();

  await page.getByLabel(/grahak ka naam/i).fill('Suresh Dairy');
  await page.getByLabel(/mobile number/i).fill('9876543210');
  await page.getByRole('button', { name: /save karein/i }).click();

  // 3. Open customer profile and add credit
  await expect(page.getByRole('link', { name: 'Suresh Dairy' })).toBeVisible();
  await page.getByRole('link', { name: 'Suresh Dairy' }).click();
  await page.waitForURL('**/customers/**');

  await page.getByRole('button', { name: /\+ udhaar likhein/i }).click();
  await page.getByLabel(/rakam/i).fill('1250');
  await page.getByLabel(/vivaran/i).fill('Buffalo milk crate');
  await page.getByRole('button', { name: /save karein/i }).click();

  // 4. Verify updated balance on Customer Profile and Dashboard after reload
  await expect(page.getByTestId('customer-current-balance')).toHaveText('₹1,250.00');

  await page
    .getByRole('link', { name: /dashboard/i })
    .first()
    .click();
  await page.waitForURL('**/dashboard');
  await page.reload();
  await expect(page.getByTestId('kpi-total-outstanding')).toHaveText('₹1,250.00');
  await expect(page.getByText('Suresh Dairy').first()).toBeVisible();
});
