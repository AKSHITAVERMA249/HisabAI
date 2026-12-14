import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformAdminRole } from '@hisabai/shared';
import { adminApi, AdminApiError } from '../lib/api';
import { AdminAuthContext, type AdminAuthContextValue } from '../lib/auth';
import { OverviewPage } from '../pages/OverviewPage';
import { TenantsPage } from '../pages/TenantsPage';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const BIZ_ID = '22222222-2222-4222-8222-222222222222';

function makeVerifiedAuth(role: PlatformAdminRole): AdminAuthContextValue {
  return {
    loading: false,
    accessToken: 'admin-aal2-token',
    admin: {
      id: ADMIN_ID,
      user_id: '33333333-3333-4333-8333-333333333333',
      role,
      is_active: true,
      created_at: '2026-12-14T00:00:00Z',
    },
    userEmail: 'admin@hisabai.com',
    mfaStage: 'verified',
    pendingFactorId: null,
    error: null,
    signInWithPassword: vi.fn(async () => undefined),
    startTotpEnrollment: vi.fn(async () => {
      throw new Error('unused');
    }),
    verifyTotpCode: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
  };
}

describe('Admin Dashboard Pages', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders platform KPIs, AI cost, WhatsApp stats, and DB health on OverviewPage', async () => {
    vi.spyOn(adminApi, 'getOverview').mockResolvedValue({
      businesses: { total: 12, active: 8, trial: 3, suspended: 1 },
      users: { total: 20, disabled: 2 },
      transactions: { total: 140, last_24h: 18 },
      whatsapp: { total: 80, received: 1, processing: 1, done: 75, failed: 3 },
      ai: {
        total_calls: 65,
        failed_calls: 2,
        total_input_tokens: 10000,
        total_output_tokens: 2000,
        estimated_cost_usd: 0.008,
      },
      health: { connected: true, latencyMs: 4 },
    });

    render(
      <AdminAuthContext.Provider value={makeVerifiedAuth('super_admin')}>
        <MemoryRouter>
          <OverviewPage />
        </MemoryRouter>
      </AdminAuthContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByText('DB Health: Connected (4ms)')).toBeInTheDocument();
    });
    expect(screen.getByText('$0.0080')).toBeInTheDocument();
    expect(screen.getByText('12,000')).toBeInTheDocument();
  });

  it('enforces super_admin-only controls and shows grant denial error on ungranted Inspect Khata', async () => {
    const user = userEvent.setup();
    vi.spyOn(adminApi, 'getTenants').mockResolvedValue({
      tenants: [
        {
          id: BIZ_ID,
          name: 'Laxmi Kirana',
          business_type: 'shopkeeper',
          status: 'active',
          created_at: '2026-12-14T00:00:00Z',
          owner_name: 'Laxmi',
          owner_phone: '+919876543210',
          onboarding_state: 'COMPLETED',
          customer_count: 5,
          transaction_count: 14,
          whatsapp_message_count: 10,
          ai_tokens_used: 1500,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    });
    vi.spyOn(adminApi, 'inspectTenantCustomers').mockRejectedValue(
      new AdminApiError(
        403,
        'SUPPORT_GRANT_REQUIRED',
        'Active support access grant with reason is required to inspect tenant data',
      ),
    );
    vi.spyOn(adminApi, 'inspectTenantLedger').mockRejectedValue(
      new AdminApiError(403, 'SUPPORT_GRANT_REQUIRED', 'Grant required'),
    );

    const { rerender } = render(
      <AdminAuthContext.Provider value={makeVerifiedAuth('support')}>
        <MemoryRouter>
          <TenantsPage />
        </MemoryRouter>
      </AdminAuthContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Laxmi Kirana')).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Grant Access' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Inspect Khata' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/support access grant with reason/i);
    });

    rerender(
      <AdminAuthContext.Provider value={makeVerifiedAuth('super_admin')}>
        <MemoryRouter>
          <TenantsPage />
        </MemoryRouter>
      </AdminAuthContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Suspend' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Grant Access' })).toBeInTheDocument();
    });
  });
});
