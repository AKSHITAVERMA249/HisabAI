import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  CreateCustomerBody,
  CreateTransactionBody,
  CustomerWithBalance,
  TransactionRecord,
  TrendGranularity,
  TrendPoint,
} from '@hisabai/shared';
import { CustomerFormModal } from '../components/CustomerFormModal';
import { CardSkeleton, ListSkeleton } from '../components/Skeleton';
import { TransactionFormModal } from '../components/TransactionFormModal';
import { apiClient, type BusinessSummaryResponse } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatInr, formatIstDateTime } from '../lib/format';
import { useI18n } from '../lib/i18n';

const TrendChart = lazy(() => import('../components/TrendChart'));

export function DashboardPage() {
  const { accessToken, activeBusinessId, role } = useAuth();
  const { t } = useI18n();

  const [summary, setSummary] = useState<BusinessSummaryResponse | null>(null);
  const [recentTx, setRecentTx] = useState<TransactionRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerWithBalance[]>([]);
  const [granularity, setGranularity] = useState<TrendGranularity>('daily');
  const [trendPoints, setTrendPoints] = useState<TrendPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [trendLoading, setTrendLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [txModalState, setTxModalState] = useState<{
    open: boolean;
    type: 'CREDIT' | 'PAYMENT' | 'SALE' | 'ADJUSTMENT';
  }>({ open: false, type: 'CREDIT' });

  const loadOverview = useCallback(async () => {
    if (!accessToken || !activeBusinessId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const [summaryRes, txRes, custRes] = await Promise.all([
        apiClient.getBusinessSummary(accessToken, activeBusinessId),
        apiClient.getTransactions(accessToken, activeBusinessId, { limit: 8, offset: 0 }),
        apiClient.getCustomers(accessToken, activeBusinessId, { limit: 100, offset: 0 }),
      ]);
      setSummary(summaryRes);
      setRecentTx(txRes.transactions);
      setCustomers(custRes.customers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard');
    } finally {
      setLoading(false);
    }
  }, [accessToken, activeBusinessId]);

  const loadTrend = useCallback(async () => {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    setTrendLoading(true);
    try {
      const trendRes = await apiClient.getTrendReport(accessToken, activeBusinessId, granularity);
      setTrendPoints(trendRes.points);
    } catch {
      // Keep chart resilient if trend query fails temporarily
    } finally {
      setTrendLoading(false);
    }
  }, [accessToken, activeBusinessId, granularity]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    void loadTrend();
  }, [loadTrend]);

  async function handleCreateCustomer(payload: CreateCustomerBody | Record<string, unknown>) {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    await apiClient.createCustomer(accessToken, activeBusinessId, payload as CreateCustomerBody);
    await loadOverview();
  }

  async function handleCreateTransaction(payload: CreateTransactionBody) {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    await apiClient.createTransaction(accessToken, activeBusinessId, payload);
    await Promise.all([loadOverview(), loadTrend()]);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">{t.dashboard.title}</h1>
          {summary && (
            <p className="text-xs font-medium text-slate-600">
              {t.common.today}: {summary.today.date} ({summary.today.timezone})
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setTxModalState({ open: true, type: 'CREDIT' })}
            className="cursor-pointer rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 sm:text-sm"
          >
            {t.dashboard.quickAddCredit}
          </button>
          <button
            type="button"
            onClick={() => setTxModalState({ open: true, type: 'PAYMENT' })}
            className="cursor-pointer rounded-lg border border-emerald-700 bg-white px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 sm:text-sm"
          >
            {t.dashboard.quickRecordPayment}
          </button>
          <button
            type="button"
            onClick={() => setCustomerModalOpen(true)}
            className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 sm:text-sm"
          >
            {t.dashboard.quickAddCustomer}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {loading ? (
        <CardSkeleton count={4} />
      ) : summary ? (
        <section aria-label="Key metrics" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-600">{t.dashboard.totalOutstanding}</p>
            <p
              data-testid="kpi-total-outstanding"
              className="mt-1 text-lg font-bold text-amber-800 sm:text-xl"
            >
              {formatInr(summary.total_outstanding)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-600">{t.dashboard.todaySales}</p>
            <p className="mt-1 text-lg font-bold text-emerald-800 sm:text-xl">
              {formatInr(summary.today.total_sales)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-600">{t.dashboard.todayCollections}</p>
            <p className="mt-1 text-lg font-bold text-sky-800 sm:text-xl">
              {formatInr(summary.today.payments_collected)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-600">{t.dashboard.todayCredit}</p>
            <p className="mt-1 text-lg font-bold text-slate-900 sm:text-xl">
              {formatInr(summary.today.credit_added)}
            </p>
          </div>
          <div className="col-span-2 rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-1">
            <p className="text-xs font-medium text-slate-600">{t.dashboard.activeCustomers}</p>
            <p className="mt-1 text-lg font-bold text-slate-900 sm:text-xl">
              {summary.customer_count}
            </p>
          </div>
        </section>
      ) : null}

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900">{t.dashboard.trendTitle}</h2>
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => setGranularity('daily')}
              className={`cursor-pointer rounded-md px-3 py-1 text-xs font-semibold transition ${
                granularity === 'daily'
                  ? 'bg-emerald-700 text-white'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              {t.dashboard.daily}
            </button>
            <button
              type="button"
              onClick={() => setGranularity('monthly')}
              className={`cursor-pointer rounded-md px-3 py-1 text-xs font-semibold transition ${
                granularity === 'monthly'
                  ? 'bg-emerald-700 text-white'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              {t.dashboard.monthly}
            </button>
          </div>
        </div>

        {trendLoading ? (
          <div className="h-64 animate-pulse rounded-lg bg-slate-100" />
        ) : (
          <Suspense fallback={<div className="h-64 animate-pulse rounded-lg bg-slate-100" />}>
            <TrendChart points={trendPoints} />
          </Suspense>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 sm:px-5">
          <h2 className="text-base font-bold text-slate-900">{t.dashboard.recentTransactions}</h2>
          <Link
            to="/transactions"
            className="text-xs font-semibold text-emerald-800 hover:underline sm:text-sm"
          >
            {t.common.viewAll}
          </Link>
        </div>

        {loading ? (
          <ListSkeleton rows={4} />
        ) : recentTx.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-600">{t.dashboard.noRecentTx}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {recentTx.map((tx) => (
              <li key={tx.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {tx.customer_id ? (
                      <Link
                        to={`/customers/${tx.customer_id}`}
                        className="truncate text-sm font-semibold text-slate-900 hover:text-emerald-800 hover:underline"
                      >
                        {tx.customer_name ?? 'Customer'}
                      </Link>
                    ) : (
                      <span className="text-sm font-semibold text-slate-900">
                        {t.transactions.types.SALE}
                      </span>
                    )}
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                      {t.transactions.types[tx.transaction_type]}
                    </span>
                    {tx.is_reversed && (
                      <span className="rounded bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-800">
                        {t.transactions.reversedBadge}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-600">
                    {formatIstDateTime(tx.created_at)}
                    {tx.description ? ` • ${tx.description}` : ''}
                  </p>
                </div>

                <span
                  className={`shrink-0 text-sm font-bold ${
                    tx.transaction_type === 'PAYMENT'
                      ? 'text-emerald-800'
                      : tx.transaction_type === 'CREDIT'
                        ? 'text-amber-800'
                        : 'text-slate-900'
                  }`}
                >
                  {formatInr(tx.amount)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <CustomerFormModal
        open={customerModalOpen}
        mode="create"
        onClose={() => setCustomerModalOpen(false)}
        onSubmit={handleCreateCustomer}
      />

      <TransactionFormModal
        open={txModalState.open}
        role={role}
        customers={customers}
        initialType={txModalState.type}
        onClose={() => setTxModalState((prev) => ({ ...prev, open: false }))}
        onSubmit={handleCreateTransaction}
      />
    </div>
  );
}

export default DashboardPage;
