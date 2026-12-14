import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BusinessRole } from '@hisabai/shared';
import { CustomerFormModal } from '../components/CustomerFormModal';
import { TransactionFormModal } from '../components/TransactionFormModal';
import { apiClient } from '../lib/api';
import { AuthContext, type AuthContextValue } from '../lib/auth';
import { I18nProvider } from '../lib/i18n';
import { SettingsPage } from '../pages/SettingsPage';
import { TransactionsPage } from '../pages/TransactionsPage';

const BIZ_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const CUST_ID = '33333333-3333-4333-8333-333333333333';
const TX_ID = '44444444-4444-4444-8444-444444444444';

function makeAuth(role: BusinessRole): AuthContextValue {
  const membership = {
    membership_id: '55555555-5555-4555-8555-555555555555',
    role,
    status: 'active' as const,
    created_at: '2026-12-14T00:00:00Z',
    business: {
      id: BIZ_ID,
      name: 'Shree Ganesh Kirana',
      business_type: 'shopkeeper' as const,
      status: 'trial' as const,
      created_at: '2026-12-14T00:00:00Z',
    },
  };

  return {
    loading: false,
    accessToken: 'tok-1',
    me: {
      user: { id: USER_ID, phone: '+919988776655', email: null },
      profile: {
        id: USER_ID,
        phone_e164: '+919988776655',
        name: 'Ganesh',
        language: 'hinglish',
        created_at: '2026-12-14T00:00:00Z',
      },
      memberships: [membership],
    },
    activeMembership: membership,
    activeBusinessId: BIZ_ID,
    role,
    error: null,
    switchBusiness: vi.fn(),
    refreshMe: vi.fn(async () => undefined),
    setSessionFromTokens: vi.fn(async () => true),
    signOut: vi.fn(async () => undefined),
  };
}

describe('Forms & Role-Based UI Component Tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('validates and submits CustomerFormModal', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => undefined);
    const onClose = vi.fn();

    render(
      <I18nProvider initialLang="hinglish">
        <CustomerFormModal open mode="create" onClose={onClose} onSubmit={onSubmit} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: /save karein/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/grahak ka naam likhein/i);
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/grahak ka naam/i), 'Mohan Sharma');
    await user.type(screen.getByLabelText(/mobile number/i), '9876543210');
    await user.click(screen.getByRole('button', { name: /save karein/i }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        name: 'Mohan Sharma',
        phone: '+919876543210',
      });
    });
  });

  it('hides ADJUSTMENT option from staff in TransactionFormModal and allows owner adjustments with reason', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => undefined);
    const customers = [
      {
        id: CUST_ID,
        business_id: BIZ_ID,
        name: 'Ramesh',
        name_normalized: 'ramesh',
        phone: null,
        archived_at: null,
        created_at: '2026-12-14T00:00:00Z',
        balance: '0.00',
      },
    ];

    const { rerender } = render(
      <I18nProvider initialLang="hinglish">
        <TransactionFormModal
          open
          role="staff"
          customers={customers}
          onClose={vi.fn()}
          onSubmit={onSubmit}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole('option', { name: 'Adjustment' })).toBeNull();

    rerender(
      <I18nProvider initialLang="hinglish">
        <TransactionFormModal
          open
          role="owner"
          customers={customers}
          onClose={vi.fn()}
          onSubmit={onSubmit}
        />
      </I18nProvider>,
    );

    const typeSelect = screen.getByLabelText(/len-den type/i);
    expect(screen.getByRole('option', { name: 'Adjustment' })).toBeInTheDocument();

    await user.selectOptions(typeSelect, 'ADJUSTMENT');
    await user.selectOptions(screen.getByLabelText(/grahak chunein/i), CUST_ID);
    await user.type(screen.getByLabelText(/rakam/i), '100');
    await user.click(screen.getByRole('button', { name: /save karein/i }));

    expect(screen.getByRole('alert')).toHaveTextContent(/wajah likhein/i);

    await user.type(screen.getByLabelText(/wajah/i), 'Opening correction');
    await user.click(screen.getByRole('button', { name: /save karein/i }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          customer_id: CUST_ID,
          transaction_type: 'ADJUSTMENT',
          amount: '100.00',
          description: 'Opening correction',
        }),
      );
    });
  });

  it('hides Reverse button from staff in TransactionsPage and lets owner reverse with reason', async () => {
    const user = userEvent.setup();

    vi.spyOn(apiClient, 'getCustomers').mockResolvedValue({
      customers: [],
      total: 0,
      limit: 100,
      offset: 0,
    });
    vi.spyOn(apiClient, 'getTransactions').mockResolvedValue({
      transactions: [
        {
          id: TX_ID,
          business_id: BIZ_ID,
          customer_id: CUST_ID,
          customer_name: 'Ramesh',
          transaction_type: 'CREDIT',
          amount: '500.00',
          description: 'Milk',
          idempotency_key: 'tx-1',
          created_by: USER_ID,
          created_at: '2026-12-14T10:00:00Z',
          reverses_transaction_id: null,
          is_reversed: false,
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    });
    const reverseSpy = vi.spyOn(apiClient, 'reverseTransaction').mockResolvedValue({
      transaction: {
        id: '66666666-6666-4666-8666-666666666666',
        business_id: BIZ_ID,
        customer_id: CUST_ID,
        transaction_type: 'REVERSAL',
        amount: '500.00',
        description: 'Wrong entry',
        idempotency_key: 'rev-1',
        created_by: USER_ID,
        created_at: '2026-12-14T10:05:00Z',
        reverses_transaction_id: TX_ID,
      },
      ledgerEntry: null,
      balance: '0.00',
      deduplicated: false,
    });

    const { rerender } = render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={makeAuth('staff')}>
          <MemoryRouter>
            <TransactionsPage />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Ramesh')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /reverse karein/i })).toBeNull();

    rerender(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={makeAuth('owner')}>
          <MemoryRouter>
            <TransactionsPage />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /reverse karein/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /reverse karein/i }));
    await user.click(screen.getByRole('button', { name: /haan, reverse karein/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/wajah likhein/i);

    await user.type(screen.getByLabelText(/reverse ki wajah/i), 'Wrong entry');
    await user.click(screen.getByRole('button', { name: /haan, reverse karein/i }));

    await waitFor(() => {
      expect(reverseSpy).toHaveBeenCalledWith(
        'tok-1',
        BIZ_ID,
        TX_ID,
        expect.objectContaining({ reason: 'Wrong entry' }),
      );
    });
  });

  it('disables business editing for staff on SettingsPage and persists language toggle via API', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'getBusinessMembers').mockResolvedValue({
      members: [
        {
          id: '77777777-7777-4777-8777-777777777777',
          user_id: USER_ID,
          role: 'owner',
          status: 'active',
          name: 'Ganesh',
          phone_e164: '+919988776655',
          created_at: '2026-12-14T00:00:00Z',
        },
        {
          id: '88888888-8888-4888-8888-888888888888',
          user_id: '99999999-9999-4999-8999-999999999999',
          role: 'staff',
          status: 'active',
          name: 'Raju Helper',
          phone_e164: '+919911223344',
          created_at: '2026-12-14T00:00:00Z',
        },
      ],
    });
    const updateMeSpy = vi.spyOn(apiClient, 'updateMe').mockResolvedValue({
      profile: {
        id: USER_ID,
        phone_e164: '+919988776655',
        name: 'Ganesh',
        language: 'en',
        created_at: '2026-12-14T00:00:00Z',
      },
    });

    render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={makeAuth('staff')}>
          <MemoryRouter>
            <SettingsPage />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Raju Helper')).toBeInTheDocument();
    });

    expect(screen.getByLabelText(/business ka naam/i)).toBeDisabled();
    expect(screen.queryByRole('button', { name: /save karein/i })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'English' }));

    await waitFor(() => {
      expect(updateMeSpy).toHaveBeenCalledWith('tok-1', { language: 'en' });
      expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    });
  });
});
