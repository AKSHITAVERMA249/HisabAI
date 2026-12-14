import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  CreateCustomerBody,
  CustomerFilter,
  CustomerWithBalance,
  UpdateCustomerBody,
} from '@hisabai/shared';
import { CustomerFormModal } from '../components/CustomerFormModal';
import { ListSkeleton } from '../components/Skeleton';
import { apiClient } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatInr } from '../lib/format';
import { useI18n } from '../lib/i18n';

const PAGE_SIZE = 20;

export function CustomersPage() {
  const { accessToken, activeBusinessId } = useAuth();
  const { t } = useI18n();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filter, setFilter] = useState<CustomerFilter>('all');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [page, setPage] = useState(0);

  const [customers, setCustomers] = useState<CustomerWithBalance[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalState, setModalState] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    customer: CustomerWithBalance | null;
  }>({ open: false, mode: 'create', customer: null });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadCustomers = useCallback(async () => {
    if (!accessToken || !activeBusinessId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getCustomers(accessToken, activeBusinessId, {
        q: debouncedQuery || undefined,
        filter,
        include_archived: includeArchived,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      setCustomers(res.customers);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load customers');
    } finally {
      setLoading(false);
    }
  }, [accessToken, activeBusinessId, debouncedQuery, filter, includeArchived, page]);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  async function handleModalSubmit(payload: CreateCustomerBody | UpdateCustomerBody) {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    if (modalState.mode === 'create') {
      await apiClient.createCustomer(accessToken, activeBusinessId, payload as CreateCustomerBody);
    } else if (modalState.customer) {
      await apiClient.updateCustomer(
        accessToken,
        activeBusinessId,
        modalState.customer.id,
        payload as UpdateCustomerBody,
      );
    }
    await loadCustomers();
  }

  const filterChips: Array<{ id: CustomerFilter; label: string }> = [
    { id: 'all', label: t.customers.filterAll },
    { id: 'due', label: t.customers.filterDue },
    { id: 'advance', label: t.customers.filterAdvance },
    { id: 'settled', label: t.customers.filterSettled },
  ];

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">{t.customers.title}</h1>
        <button
          type="button"
          onClick={() => setModalState({ open: true, mode: 'create', customer: null })}
          className="cursor-pointer rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
        >
          {t.customers.addCustomer}
        </button>
      </div>

      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex-1">
            <label htmlFor="customer-search" className="sr-only">
              {t.common.search}
            </label>
            <input
              id="customer-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t.customers.searchPlaceholder}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20 focus:outline-none"
            />
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 sm:text-sm">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => {
                setIncludeArchived(e.target.checked);
                setPage(0);
              }}
              className="h-4 w-4 rounded border-slate-300 text-emerald-700"
            />
            {t.customers.includeArchived}
          </label>
        </div>

        <div className="flex flex-wrap gap-2">
          {filterChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => {
                setFilter(chip.id);
                setPage(0);
              }}
              className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition ${
                filter === chip.id
                  ? 'bg-emerald-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          {error}
        </p>
      )}

      {loading ? (
        <ListSkeleton rows={6} />
      ) : customers.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
          {t.customers.emptyList}
        </div>
      ) : (
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-xs">
          {customers.map((customer) => {
            const numericBal = Number(customer.balance);
            const balanceTone =
              numericBal > 0
                ? 'text-amber-800'
                : numericBal < 0
                  ? 'text-emerald-800'
                  : 'text-slate-600';
            const balanceLabel =
              numericBal > 0
                ? t.customers.balanceDue
                : numericBal < 0
                  ? t.customers.balanceAdvance
                  : t.customers.balanceSettled;

            return (
              <div
                key={customer.id}
                className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Link
                      to={`/customers/${customer.id}`}
                      className="truncate text-sm font-bold text-slate-900 hover:text-emerald-800 hover:underline sm:text-base"
                    >
                      {customer.name}
                    </Link>
                    {customer.archived_at && (
                      <span className="rounded bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        {t.common.archived}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">{customer.phone ?? 'No phone'}</p>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <div className="text-right">
                    <p className={`text-sm font-bold sm:text-base ${balanceTone}`}>
                      {formatInr(customer.balance)}
                    </p>
                    <p className="text-[11px] font-medium text-slate-600">{balanceLabel}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalState({ open: true, mode: 'edit', customer })}
                    className="cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {t.common.edit}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs font-medium text-slate-700">
          <span>
            {t.common.showingCount} {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)}{' '}
            / {total}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1 disabled:opacity-40"
            >
              {t.common.pagePrev}
            </button>
            <button
              type="button"
              disabled={page + 1 >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1 disabled:opacity-40"
            >
              {t.common.pageNext}
            </button>
          </div>
        </div>
      )}

      <CustomerFormModal
        open={modalState.open}
        mode={modalState.mode}
        initialCustomer={modalState.customer}
        onClose={() => setModalState({ open: false, mode: 'create', customer: null })}
        onSubmit={handleModalSubmit}
      />
    </div>
  );
}

export default CustomersPage;
