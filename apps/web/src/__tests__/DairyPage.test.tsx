import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { apiClient } from '../lib/api';
import { AuthContext, type AuthContextValue } from '../lib/auth';
import { I18nProvider } from '../lib/i18n';

const DAIRY_BIZ_ID = '22222222-2222-4222-8222-222222222222';
const SHOP_BIZ_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const CUST_ID = '66666666-6666-4666-8666-666666666666';

function createDairyAuth(businessType: 'dairy' | 'shopkeeper' = 'dairy'): AuthContextValue {
  const biz = {
    id: businessType === 'dairy' ? DAIRY_BIZ_ID : SHOP_BIZ_ID,
    name: businessType === 'dairy' ? 'Gopal Dairy' : 'Sharma Kirana',
    business_type: businessType,
    status: 'active' as const,
    created_at: '2026-12-01T00:00:00Z',
  };
  const membership = {
    membership_id: '44444444-4444-4444-8444-444444444444',
    role: 'owner' as const,
    status: 'active' as const,
    created_at: '2026-12-01T00:00:00Z',
    business: biz,
  };

  return {
    loading: false,
    accessToken: 'test-token',
    me: {
      user: { id: USER_ID, phone: '+919876543210', email: null },
      profile: {
        id: USER_ID,
        phone_e164: '+919876543210',
        name: 'Owner',
        language: 'hinglish',
        created_at: '2026-12-01T00:00:00Z',
      },
      memberships: [membership],
    },
    activeMembership: membership,
    activeBusinessId: biz.id,
    role: 'owner',
    error: null,
    switchBusiness: vi.fn(),
    refreshMe: vi.fn(async () => undefined),
    setSessionFromTokens: vi.fn(async () => true),
    signOut: vi.fn(async () => undefined),
  };
}

describe('DairyPage & Dairy Navigation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('renders milk entry grid, records morning milk, displays monthly totals, and triggers settlement creation', async () => {
    vi.spyOn(apiClient, 'getCustomers').mockResolvedValue({
      customers: [
        {
          id: CUST_ID,
          business_id: DAIRY_BIZ_ID,
          name: 'Ramesh',
          name_normalized: 'ramesh',
          phone: '+919811111111',
          archived_at: null,
          created_at: '2026-12-01T00:00:00Z',
          balance: '0.00',
        },
      ],
      total: 1,
      limit: 100,
      offset: 0,
    });
    vi.spyOn(apiClient, 'listMilkRecords').mockResolvedValue({ records: [] });
    vi.spyOn(apiClient, 'getDairySummary').mockResolvedValue({
      summary: {
        date: '2026-12-14',
        timezone: 'Asia/Kolkata',
        morning_litres: '10.00',
        morning_amount: '600.00',
        evening_litres: '0.00',
        evening_amount: '0.00',
        total_litres: '10.00',
        total_amount: '600.00',
        record_count: 1,
        customer_count: 1,
      },
    });
    vi.spyOn(apiClient, 'getDairyMonthly').mockResolvedValue({
      month: '2026-12',
      period_start: '2026-12-01',
      period_end: '2026-12-31',
      customers: [
        {
          customer_id: CUST_ID,
          customer_name: 'Ramesh',
          morning_litres: '10.00',
          evening_litres: '0.00',
          total_litres: '10.00',
          total_amount: '600.00',
          entry_count: 1,
        },
      ],
    });
    vi.spyOn(apiClient, 'listMilkRates').mockResolvedValue({
      rates: [
        {
          id: 'rate-1',
          business_id: DAIRY_BIZ_ID,
          rate: '60.00',
          effective_from: '2026-12-01',
          created_by: USER_ID,
          created_at: '2026-12-01T00:00:00Z',
        },
      ],
    });
    vi.spyOn(apiClient, 'listFatSnfRates').mockResolvedValue({ rates: [] });
    vi.spyOn(apiClient, 'getDairySettings').mockResolvedValue({
      settings: {
        business_id: DAIRY_BIZ_ID,
        allow_multiple_entries_per_session: false,
        updated_at: '2026-12-01T00:00:00Z',
      },
    });
    vi.spyOn(apiClient, 'listSettlements').mockResolvedValue({ settlements: [] });

    const recordSpy = vi.spyOn(apiClient, 'recordMilkEntry').mockResolvedValue({
      deduplicated: false,
      record: {
        id: 'rec-1',
        business_id: DAIRY_BIZ_ID,
        customer_id: CUST_ID,
        customer_name: 'Ramesh',
        record_date: '2026-12-14',
        session: 'morning',
        quantity_litres: '10.00',
        fat: null,
        snf: null,
        rate: '60.00',
        total_amount: '600.00',
        allow_multiple: false,
        idempotency_key: 'test',
        created_by: USER_ID,
        created_at: '2026-12-14T00:00:00Z',
      },
    });

    const settleSpy = vi.spyOn(apiClient, 'generateSettlement').mockResolvedValue({
      deduplicated: false,
      settlement: {
        id: 'settle-1',
        business_id: DAIRY_BIZ_ID,
        customer_id: CUST_ID,
        customer_name: 'Ramesh',
        period_start: '2026-12-01',
        period_end: '2026-12-14',
        total_milk_amount: '600.00',
        advances: '0.00',
        deductions: '0.00',
        net_payable: '600.00',
        status: 'generated',
        idempotency_key: 'settle',
        milk_ledger_transaction_id: 'tx-1',
        deduction_ledger_transaction_id: null,
        reversal_transaction_id: null,
        deduction_reversal_transaction_id: null,
        reversed_at: null,
        reversed_by: null,
        reversal_reason: null,
        created_by: USER_ID,
        created_at: '2026-12-14T00:00:00Z',
      },
    });

    const user = userEvent.setup();
    render(
      <I18nProvider initialLang="en">
        <AuthContext.Provider value={createDairyAuth('dairy')}>
          <MemoryRouter initialEntries={['/dairy']}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Dairy Collection & Settlements')).toBeInTheDocument();
    });

    const morningInput = screen.getByLabelText('Ramesh morning litres');
    await user.type(morningInput, '10');
    const saveButtons = screen.getAllByRole('button', { name: 'Save' });
    await user.click(saveButtons[0]!);

    await waitFor(() => {
      expect(recordSpy).toHaveBeenCalledWith(
        'test-token',
        DAIRY_BIZ_ID,
        expect.objectContaining({
          customer_id: CUST_ID,
          session: 'morning',
          quantity_litres: '10',
        }),
      );
    });

    await user.click(screen.getByRole('button', { name: 'Monthly Totals' }));
    expect(screen.getAllByText('10.00').length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole('button', { name: 'Settlements' }));
    await user.click(screen.getByRole('button', { name: 'Generate Settlement' }));

    await waitFor(() => {
      expect(settleSpy).toHaveBeenCalled();
    });
  });

  it('shows dairy-only notice for shopkeeper businesses', async () => {
    render(
      <I18nProvider initialLang="en">
        <AuthContext.Provider value={createDairyAuth('shopkeeper')}>
          <MemoryRouter initialEntries={['/dairy']}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Dairy features are only available for dairy-type businesses/i),
      ).toBeInTheDocument();
    });
  });
});
