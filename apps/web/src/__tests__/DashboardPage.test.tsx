import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { apiClient } from '../lib/api';
import { AuthContext, type AuthContextValue } from '../lib/auth';
import { I18nProvider } from '../lib/i18n';

const BIZ_1_ID = '11111111-1111-4111-8111-111111111111';
const BIZ_2_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

function createAuthenticatedAuth(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  const membership1 = {
    membership_id: '44444444-4444-4444-8444-444444444444',
    role: 'owner' as const,
    status: 'active' as const,
    created_at: '2026-12-14T00:00:00Z',
    business: {
      id: BIZ_1_ID,
      name: 'Ramesh Kirana',
      business_type: 'shopkeeper' as const,
      status: 'trial' as const,
      created_at: '2026-12-14T00:00:00Z',
    },
  };
  const membership2 = {
    membership_id: '55555555-5555-4555-8555-555555555555',
    role: 'manager' as const,
    status: 'active' as const,
    created_at: '2026-12-14T00:00:00Z',
    business: {
      id: BIZ_2_ID,
      name: 'Gopal Dairy',
      business_type: 'dairy' as const,
      status: 'active' as const,
      created_at: '2026-12-14T00:00:00Z',
    },
  };

  return {
    loading: false,
    accessToken: 'test-token',
    me: {
      user: { id: USER_ID, phone: '+919876543210', email: null },
      profile: {
        id: USER_ID,
        phone_e164: '+919876543210',
        name: 'Ramesh',
        language: 'hinglish',
        created_at: '2026-12-14T00:00:00Z',
      },
      memberships: [membership1, membership2],
    },
    activeMembership: membership1,
    activeBusinessId: BIZ_1_ID,
    role: 'owner',
    error: null,
    switchBusiness: vi.fn(),
    refreshMe: vi.fn(async () => undefined),
    setSessionFromTokens: vi.fn(async () => true),
    signOut: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('DashboardPage & Auth Routing', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('redirects / and unknown routes to /login when unauthenticated', async () => {
    render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider
          value={createAuthenticatedAuth({
            accessToken: null,
            me: null,
            activeMembership: null,
            activeBusinessId: null,
            role: null,
          })}
        >
          <MemoryRouter initialEntries={['/unknown-route']}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /whatsapp magic link se login karein/i }),
      ).toBeInTheDocument();
    });
  });

  it('loads KPI summary, recent transactions, and supports switching between multiple businesses', async () => {
    const user = userEvent.setup();
    const switchBusiness = vi.fn();

    vi.spyOn(apiClient, 'getBusinessSummary').mockResolvedValue({
      total_outstanding: '2500.00',
      customer_count: 3,
      today: {
        date: '2026-12-14',
        timezone: 'Asia/Kolkata',
        total_sales: '1200.00',
        credit_added: '750.00',
        payments_collected: '300.00',
        total_outstanding: '2500.00',
        transaction_count: 4,
      },
    });
    vi.spyOn(apiClient, 'getTransactions').mockResolvedValue({
      transactions: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          business_id: BIZ_1_ID,
          customer_id: '77777777-7777-4777-8777-777777777777',
          customer_name: 'Suresh Bhai',
          transaction_type: 'CREDIT',
          amount: '750.00',
          description: 'Wheat bags',
          idempotency_key: 'wa:1',
          created_by: USER_ID,
          created_at: '2026-12-14T10:00:00Z',
          reverses_transaction_id: null,
          is_reversed: false,
        },
      ],
      total: 1,
      limit: 8,
      offset: 0,
    });
    vi.spyOn(apiClient, 'getCustomers').mockResolvedValue({
      customers: [],
      total: 0,
      limit: 100,
      offset: 0,
    });
    vi.spyOn(apiClient, 'getTrendReport').mockResolvedValue({
      granularity: 'daily',
      timezone: 'Asia/Kolkata',
      points: [
        {
          period: '2026-12-14',
          label: '14 Dec',
          total_sales: '1200.00',
          credit_added: '750.00',
          payments_collected: '300.00',
        },
      ],
    });

    render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={createAuthenticatedAuth({ switchBusiness })}>
          <MemoryRouter initialEntries={['/dashboard']}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('kpi-total-outstanding')).toHaveTextContent('₹2,500.00');
    });

    expect(screen.getByText('Suresh Bhai')).toBeInTheDocument();
    expect(screen.getByText('₹1,200.00')).toBeInTheDocument();

    const switcher = screen.getByLabelText(/dukaan \/ business badlein/i);
    await user.selectOptions(switcher, BIZ_2_ID);
    expect(switchBusiness).toHaveBeenCalledWith(BIZ_2_ID);
  });
});
