import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  CreateTransactionBody,
  CustomerWithBalance,
  ReverseTransactionBody,
  TransactionRecord,
  TransactionType,
} from '@hisabai/shared';
import { ReverseTransactionModal } from '../components/ReverseTransactionModal';
import { ListSkeleton } from '../components/Skeleton';
import { TransactionFormModal } from '../components/TransactionFormModal';
import { apiClient } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatInr, formatIstDateTime } from '../lib/format';
import { useI18n } from '../lib/i18n';

const PAGE_SIZE = 20;

export function TransactionsPage() {
  const { accessToken, activeBusinessId, role } = useAuth();
  const { t } = useI18n();

  const [customerIdFilter, setCustomerIdFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<TransactionType | ''>('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(0);

  const [customers, setCustomers] = useState<CustomerWithBalance[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newTxOpen, setNewTxOpen] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<TransactionRecord | null>(null);

  const canReverse = role === 'owner' || role === 'manager';

  const loadData = useCallback(async () => {
    if (!accessToken || !activeBusinessId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const [txRes, custRes] = await Promise.all([
        apiClient.getTransactions(accessToken, activeBusinessId, {
          customer_id: customerIdFilter || undefined,
          type: typeFilter || undefined,
          from: fromDate || undefined,
          to: toDate || undefined,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
        }),
        apiClient.getCustomers(accessToken, activeBusinessId, { limit: 100, offset: 0 }),
      ]);
      setTransactions(txRes.transactions);
      setTotal(txRes.total);
      setCustomers(custRes.customers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load transactions');
    } finally {
      setLoading(false);
    }
  }, [accessToken, activeBusinessId, customerIdFilter, typeFilter, fromDate, toDate, page]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleCreateTransaction(body: CreateTransactionBody) {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    await apiClient.createTransaction(accessToken, activeBusinessId, body);
    await loadData();
  }

  async function handleReverseTransaction(txId: string, body: ReverseTransactionBody) {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    await apiClient.reverseTransaction(accessToken, activeBusinessId, txId, body);
    await loadData();
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">{t.transactions.title}</h1>
        <button
          type="button"
          onClick={() => setNewTxOpen(true)}
          className="cursor-pointer rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
        >
          {t.transactions.newTransaction}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs sm:grid-cols-4">
        <div>
          <label htmlFor="tx-filter-customer" className="block text-xs font-medium text-slate-600">
            {t.transactions.filterCustomer}
          </label>
          <select
            id="tx-filter-customer"
            value={customerIdFilter}
            onChange={(e) => {
              setCustomerIdFilter(e.target.value);
              setPage(0);
            }}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:text-sm"
          >
            <option value="">{t.transactions.allCustomers}</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="tx-filter-type" className="block text-xs font-medium text-slate-600">
            {t.transactions.filterType}
          </label>
          <select
            id="tx-filter-type"
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value as TransactionType | '');
              setPage(0);
            }}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 sm:text-sm"
          >
            <option value="">{t.transactions.allTypes}</option>
            {(['CREDIT', 'PAYMENT', 'SALE', 'ADJUSTMENT', 'REVERSAL'] as const).map((tp) => (
              <option key={tp} value={tp}>
                {t.transactions.types[tp]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="tx-filter-from" className="block text-xs font-medium text-slate-600">
            {t.customerProfile.fromDate}
          </label>
          <input
            id="tx-filter-from"
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setPage(0);
            }}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 sm:text-sm"
          />
        </div>

        <div>
          <label htmlFor="tx-filter-to" className="block text-xs font-medium text-slate-600">
            {t.customerProfile.toDate}
          </label>
          <input
            id="tx-filter-to"
            type="date"
            value={toDate}
            onChange={(e) => {
              setToDate(e.target.value);
              setPage(0);
            }}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 sm:text-sm"
          />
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
      ) : transactions.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
          {t.common.noData}
        </div>
      ) : (
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-xs">
          {transactions.map((tx) => {
            const allowReverseButton =
              canReverse && tx.transaction_type !== 'REVERSAL' && !tx.is_reversed;

            return (
              <div
                key={tx.id}
                className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {tx.customer_id ? (
                      <Link
                        to={`/customers/${tx.customer_id}`}
                        className="text-sm font-bold text-slate-900 hover:text-emerald-800 hover:underline"
                      >
                        {tx.customer_name ?? 'Customer'}
                      </Link>
                    ) : (
                      <span className="text-sm font-bold text-slate-900">
                        {t.transactions.types.SALE}
                      </span>
                    )}
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      {t.transactions.types[tx.transaction_type]}
                    </span>
                    {tx.is_reversed && (
                      <span className="rounded bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                        {t.transactions.reversedBadge}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {formatIstDateTime(tx.created_at)}
                    {tx.description ? ` • ${tx.description}` : ''}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-3 sm:justify-end">
                  <span
                    className={`text-sm font-bold sm:text-base ${
                      tx.transaction_type === 'PAYMENT'
                        ? 'text-emerald-800'
                        : tx.transaction_type === 'CREDIT'
                          ? 'text-amber-800'
                          : 'text-slate-900'
                    }`}
                  >
                    {formatInr(tx.amount)}
                  </span>

                  {allowReverseButton && (
                    <button
                      type="button"
                      onClick={() => setReverseTarget(tx)}
                      className="cursor-pointer rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-50"
                    >
                      {t.transactions.reverseAction}
                    </button>
                  )}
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

      <TransactionFormModal
        open={newTxOpen}
        role={role}
        customers={customers}
        onClose={() => setNewTxOpen(false)}
        onSubmit={handleCreateTransaction}
      />

      <ReverseTransactionModal
        open={reverseTarget !== null}
        transaction={reverseTarget}
        onClose={() => setReverseTarget(null)}
        onConfirm={handleReverseTransaction}
      />
    </div>
  );
}

export default TransactionsPage;
