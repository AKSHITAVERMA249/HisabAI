import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { apiClient, type CustomerLedgerStatementResponse } from '../lib/api';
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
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

  it('ignores an older statement response and clears the customer on business change', async () => {
    const id = '44444444-1111-4111-8111-111111111111';
    const customer = {
      id,
      business_id: BIZ_1_ID,
      name: 'Ramesh Customer',
      name_normalized: 'ramesh customer',
      phone: null,
      archived_at: null,
      created_at: '2026-12-14T00:00:00Z',
      balance: '20.00',
    };
    const nextCustomer = { ...customer, business_id: BIZ_2_ID, name: 'Gopal Customer' };
    const pendingBusiness = deferred<{ customer: typeof customer }>();
    vi.spyOn(apiClient, 'getCustomer').mockImplementation(async (_token, business) =>
      business === BIZ_1_ID ? { customer } : pendingBusiness.promise,
    );
    const statement = (description: string): CustomerLedgerStatementResponse => ({
      customer_id: id,
      from: null,
      to: null,
      timezone: 'Asia/Kolkata',
      opening_balance: '0.00',
      closing_balance: '20.00',
      current_balance: '20.00',
      entries: [
        {
          id,
          transaction_id: id,
          entry_type: 'CREDIT',
          amount: '20.00',
          description,
          created_at: '2026-12-14T00:00:00Z',
        },
      ],
    });
    const older = deferred<CustomerLedgerStatementResponse>();
    vi.spyOn(apiClient, 'getCustomerLedger').mockImplementation(
      async (_token, _business, _id, query) => {
        if (query?.from === '2026-12-01') return older.promise;
        return statement(query?.from ? 'Latest date range' : 'Unfiltered statement');
      },
    );
    const routes = (businessId: string) => (
      <I18nProvider initialLang="en">
        <AuthContext.Provider value={createAuthenticatedAuth({ activeBusinessId: businessId })}>
          <MemoryRouter initialEntries={[`/customers/${id}`]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>
    );
    const view = render(routes(BIZ_1_ID));
    await screen.findByText(/Unfiltered statement/);
    const from = screen.getByLabelText('From Date');
    const filter = screen.getByRole('button', { name: 'Filter' });
    fireEvent.change(from, { target: { value: '2026-12-01' } });
    fireEvent.click(filter);
    fireEvent.change(from, { target: { value: '2026-12-10' } });
    fireEvent.click(filter);
    await screen.findByText(/Latest date range/);
    await act(async () => older.resolve(statement('Stale date range')));
    expect(screen.queryByText(/Stale date range/)).toBeNull();
    expect(screen.getByText(/Latest date range/)).toBeInTheDocument();

    view.rerender(routes(BIZ_2_ID));
    expect(screen.queryByRole('heading', { name: 'Ramesh Customer' })).toBeNull();
    await act(async () => pendingBusiness.resolve({ customer: nextCustomer }));
    expect(await screen.findByRole('heading', { name: 'Gopal Customer' })).toBeInTheDocument();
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

  it('renders on-demand AI Analysis tab on /reports with high-demand products and tips', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'getCustomers').mockResolvedValue({
      customers: [],
      total: 0,
      limit: 100,
      offset: 0,
    });
    vi.spyOn(apiClient, 'getDailyReport').mockResolvedValue({
      date: '2026-12-15',
      timezone: 'Asia/Kolkata',
      total_sales: '500.00',
      credit_added: '200.00',
      payments_collected: '100.00',
      total_outstanding: '800.00',
      transaction_count: 2,
    });
    vi.spyOn(apiClient, 'getAiSalesAnalysis').mockResolvedValue({
      business_id: BIZ_1_ID,
      business_type: 'shopkeeper',
      ai_status: 'ai',
      metrics: {
        period: '7d',
        period_start: '2026-12-09',
        period_end: '2026-12-15',
        timezone: 'Asia/Kolkata',
        total_sales: '1800.00',
        credit_added: '900.00',
        payments_collected: '700.00',
        gross_business_volume: '2700.00',
        total_outstanding: '1500.00',
        overdue_customer_count: 3,
        transaction_count: 8,
        described_transaction_count: 6,
        previous_period_volume: '2000.00',
        volume_change_percent: 35,
        busiest_day_label: 'Sunday (2026-12-13)',
        busiest_day_volume: '950.00',
      },
      insights: {
        summary_headline: 'Is hafte bikri 35% badhi aur Chini sabse zyada biki.',
        top_products: [
          {
            product_name: 'Chini / Sugar',
            mention_count: 4,
            demand_level: 'high',
            approx_sales_note: '4 bills mein frequent demand',
          },
        ],
        demand_trend_note: 'Sunday ko peak demand dekhi gayi.',
        sales_improvement_tips: ['Chini aur Chai Patti ka combo pack banayein.'],
        khata_health_note: '3 customers par ₹1,500 baaki hai.',
        data_quality_note: null,
      },
    });

    render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={createAuthenticatedAuth()}>
          <MemoryRouter initialEntries={['/reports']}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await user.click(await screen.findByRole('button', { name: 'AI Analysis' }));

    await waitFor(() => {
      expect(screen.getByText(/Chini \/ Sugar/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Chini aur Chai Patti ka combo pack banayein/i)).toBeInTheDocument();
    expect(screen.getByText(/Sunday \(2026-12-13\)/i)).toBeInTheDocument();
  });
});
