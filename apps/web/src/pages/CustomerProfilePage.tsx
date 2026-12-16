import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type {
  CreateTransactionBody,
  CustomerWithBalance,
  UpdateCustomerBody,
} from '@hisabai/shared';
import { CustomerFormModal } from '../components/CustomerFormModal';
import { ListSkeleton } from '../components/Skeleton';
import { TransactionFormModal } from '../components/TransactionFormModal';
import { apiClient, triggerBlobDownload, type CustomerLedgerStatementResponse } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatInr, formatIstDateTime } from '../lib/format';
import { useI18n } from '../lib/i18n';

export function CustomerProfilePage() {
  const { id } = useParams<{ id: string }>();
  const { accessToken, activeBusinessId } = useAuth();
  return <CustomerProfile key={`${activeBusinessId}:${id}:${Boolean(accessToken)}`} id={id} />;
}

function CustomerProfile({ id }: { id?: string }) {
  const { accessToken, activeBusinessId, role } = useAuth();
  const { t } = useI18n();

  const [customer, setCustomer] = useState<CustomerWithBalance | null>(null);
  const [statement, setStatement] = useState<CustomerLedgerStatementResponse | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [txModal, setTxModal] = useState<{
    open: boolean;
    type: 'CREDIT' | 'PAYMENT' | 'SALE' | 'ADJUSTMENT';
  }>({ open: false, type: 'CREDIT' });

  const latestRequest = useRef(0);
  const appliedRange = useRef<{ from?: string; to?: string }>({});

  const loadData = useCallback(
    async (range = appliedRange.current) => {
      const request = ++latestRequest.current;
      appliedRange.current = range;
      if (!accessToken || !activeBusinessId || !id) {
        setLoading(false);
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const [custRes, stmtRes] = await Promise.all([
          apiClient.getCustomer(accessToken, activeBusinessId, id),
          apiClient.getCustomerLedger(accessToken, activeBusinessId, id, {
            from: range?.from || undefined,
            to: range?.to || undefined,
          }),
        ]);
        if (request !== latestRequest.current) return;
        setCustomer(custRes.customer);
        setStatement(stmtRes);
      } catch (err) {
        if (request === latestRequest.current) {
          setError(err instanceof Error ? err.message : 'Unable to load customer profile');
        }
      } finally {
        if (request === latestRequest.current) setLoading(false);
      }
    },
    [accessToken, activeBusinessId, id],
  );

  useEffect(() => {
    void loadData();
    return () => {
      latestRequest.current += 1;
    };
  }, [loadData]);

  async function handleEditCustomer(payload: UpdateCustomerBody | Record<string, unknown>) {
    if (!accessToken || !activeBusinessId || !customer) {
      return;
    }
    await apiClient.updateCustomer(
      accessToken,
      activeBusinessId,
      customer.id,
      payload as UpdateCustomerBody,
    );
    await loadData();
  }

  async function handleArchiveCustomer() {
    if (!accessToken || !activeBusinessId || !customer) {
      return;
    }
    const isNonZero = Number(customer.balance) !== 0;
    if (isNonZero && !window.confirm(t.customers.archiveConfirmNonZero)) {
      return;
    }
    await apiClient.updateCustomer(accessToken, activeBusinessId, customer.id, {
      archived: true,
      confirm_non_zero_balance: isNonZero,
    });
    await loadData();
  }

  async function handleAddTransaction(payload: CreateTransactionBody) {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    await apiClient.createTransaction(accessToken, activeBusinessId, payload);
    await loadData();
  }

  async function handleDownloadPdf() {
    if (!accessToken || !activeBusinessId || !id) {
      return;
    }
    setDownloadingPdf(true);
    try {
      const { blob, filename } = await apiClient.downloadReportPdf(
        accessToken,
        activeBusinessId,
        '/api/reports/statement.pdf',
        {
          customer_id: id,
          from: fromDate || undefined,
          to: toDate || undefined,
        },
      );
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export PDF');
    } finally {
      setDownloadingPdf(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <Link
          to="/customers"
          className="text-xs font-semibold text-emerald-800 hover:underline sm:text-sm"
        >
          ← {t.common.backToCustomers}
        </Link>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          {error}
        </p>
      )}

      {loading && !customer ? (
        <ListSkeleton rows={5} />
      ) : customer ? (
        <>
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">{customer.name}</h1>
                  {customer.archived_at && (
                    <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700">
                      {t.common.archived}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm text-slate-600">{customer.phone ?? 'No phone'}</p>
              </div>

              <div className="rounded-xl bg-slate-50 px-4 py-3 text-left sm:text-right">
                <p className="text-xs font-medium text-slate-600">
                  {t.customerProfile.currentBalance}
                </p>
                <p
                  data-testid="customer-current-balance"
                  className={`mt-0.5 text-2xl font-bold ${
                    Number(customer.balance) > 0
                      ? 'text-amber-800'
                      : Number(customer.balance) < 0
                        ? 'text-emerald-800'
                        : 'text-slate-900'
                  }`}
                >
                  {formatInr(customer.balance)}
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setTxModal({ open: true, type: 'CREDIT' })}
                className="cursor-pointer rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 sm:text-sm"
              >
                {t.dashboard.quickAddCredit}
              </button>
              <button
                type="button"
                onClick={() => setTxModal({ open: true, type: 'PAYMENT' })}
                className="cursor-pointer rounded-lg border border-emerald-700 bg-white px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 sm:text-sm"
              >
                {t.dashboard.quickRecordPayment}
              </button>
              {(role === 'owner' || role === 'manager') && (
                <button
                  type="button"
                  onClick={() => setTxModal({ open: true, type: 'ADJUSTMENT' })}
                  className="cursor-pointer rounded-lg border border-amber-600 bg-white px-3.5 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-50 sm:text-sm"
                >
                  + {t.transactions.types.ADJUSTMENT}
                </button>
              )}
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 sm:text-sm"
              >
                {t.common.edit}
              </button>
              {!customer.archived_at && (
                <button
                  type="button"
                  onClick={() => void handleArchiveCustomer()}
                  className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 sm:text-sm"
                >
                  {t.common.archive}
                </button>
              )}
              <button
                type="button"
                disabled={downloadingPdf}
                onClick={() => void handleDownloadPdf()}
                className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 sm:ml-auto sm:text-sm"
              >
                {downloadingPdf ? t.common.downloadingPdf : t.common.downloadPdf}
              </button>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <h2 className="text-base font-bold text-slate-900">
                {t.customerProfile.statementTitle}
              </h2>
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="stmt-from" className="block text-xs font-medium text-slate-600">
                    {t.customerProfile.fromDate}
                  </label>
                  <input
                    id="stmt-from"
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    className="mt-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="stmt-to" className="block text-xs font-medium text-slate-600">
                    {t.customerProfile.toDate}
                  </label>
                  <input
                    id="stmt-to"
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    className="mt-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void loadData({ from: fromDate, to: toDate })}
                  className="cursor-pointer rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  {t.customerProfile.applyRange}
                </button>
              </div>
            </div>

            {statement && (
              <>
                <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-3 sm:text-sm">
                  <div>
                    <span className="block text-slate-600">{t.customerProfile.openingBalance}</span>
                    <span className="font-bold text-slate-900">
                      {formatInr(statement.opening_balance)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-slate-600">{t.customerProfile.closingBalance}</span>
                    <span className="font-bold text-slate-900">
                      {formatInr(statement.closing_balance)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-slate-600">{t.customerProfile.currentBalance}</span>
                    <span className="font-bold text-amber-800">
                      {formatInr(statement.current_balance)}
                    </span>
                  </div>
                </div>

                {statement.entries.length === 0 ? (
                  <p className="py-8 text-center text-sm text-slate-600">
                    {t.customerProfile.noEntries}
                  </p>
                ) : (
                  <ul className="mt-4 divide-y divide-slate-100">
                    {statement.entries.map((entry) => {
                      const isPositive = !entry.amount.startsWith('-');
                      return (
                        <li
                          key={entry.id}
                          className="flex items-center justify-between gap-3 py-3 text-sm"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900">
                              {t.transactions.types[entry.entry_type]}
                            </p>
                            <p className="truncate text-xs text-slate-600">
                              {formatIstDateTime(entry.created_at)}
                              {entry.description ? ` • ${entry.description}` : ''}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 font-bold ${
                              isPositive ? 'text-amber-800' : 'text-emerald-800'
                            }`}
                          >
                            {formatInr(entry.amount, { showPlus: true })}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </section>

          <CustomerFormModal
            open={editOpen}
            mode="edit"
            initialCustomer={customer}
            onClose={() => setEditOpen(false)}
            onSubmit={handleEditCustomer}
          />

          <TransactionFormModal
            open={txModal.open}
            role={role}
            customers={[customer]}
            initialType={txModal.type}
            initialCustomerId={customer.id}
            lockCustomer
            onClose={() => setTxModal((prev) => ({ ...prev, open: false }))}
            onSubmit={handleAddTransaction}
          />
        </>
      ) : null}
    </div>
  );
}

export default CustomerProfilePage;
