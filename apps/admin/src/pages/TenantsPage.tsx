import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type {
  BusinessStatus,
  CustomerWithBalance,
  SupportAccessGrant,
  TransactionRecord,
} from '@hisabai/shared';
import { adminApi, type AdminTenantItem } from '../lib/api';
import { useAdminAuth } from '../lib/auth';

export function TenantsPage() {
  const { accessToken, admin } = useAdminAuth();
  const isSuperAdmin = admin?.role === 'super_admin';

  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState<BusinessStatus | ''>('');
  const [tenants, setTenants] = useState<AdminTenantItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Grant modal state
  const [grantTarget, setGrantTarget] = useState<AdminTenantItem | null>(null);
  const [grantReason, setGrantReason] = useState('');
  const [grantDuration, setGrantDuration] = useState('60');

  // Inspect modal state (read-only, grant-gated)
  const [inspectTarget, setInspectTarget] = useState<AdminTenantItem | null>(null);
  const [inspectGrant, setInspectGrant] = useState<SupportAccessGrant | null>(null);
  const [inspectCustomers, setInspectCustomers] = useState<CustomerWithBalance[]>([]);
  const [inspectLedger, setInspectLedger] = useState<TransactionRecord[]>([]);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  const loadTenants = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.getTenants(accessToken, {
        q: q.trim() || undefined,
        status: statusFilter || undefined,
        limit: 50,
        offset: 0,
      });
      setTenants(res.tenants);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load tenants');
    } finally {
      setLoading(false);
    }
  }, [accessToken, q, statusFilter]);

  useEffect(() => {
    void loadTenants();
  }, [loadTenants]);

  async function handleSuspendOrActivate(tenant: AdminTenantItem) {
    if (!accessToken || !isSuperAdmin) {
      return;
    }
    const reason = window.prompt(
      tenant.status === 'suspended'
        ? `Reason to activate ${tenant.name}?`
        : `Reason to suspend ${tenant.name}?`,
      tenant.status === 'suspended' ? 'Account verified' : 'Policy review',
    );
    if (!reason || reason.trim().length < 3) {
      return;
    }
    setError(null);
    setStatusMsg(null);
    try {
      if (tenant.status === 'suspended') {
        await adminApi.activateTenant(accessToken, tenant.id, reason.trim());
        setStatusMsg(`${tenant.name} activated.`);
      } else {
        await adminApi.suspendTenant(accessToken, tenant.id, reason.trim());
        setStatusMsg(`${tenant.name} suspended.`);
      }
      await loadTenants();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  }

  async function handleCreateGrant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessToken || !grantTarget) {
      return;
    }
    setError(null);
    try {
      await adminApi.createGrant(accessToken, {
        business_id: grantTarget.id,
        reason: grantReason.trim(),
        duration_minutes: Number(grantDuration) || 60,
      });
      setStatusMsg(`Support access grant created for ${grantTarget.name}.`);
      setGrantTarget(null);
      setGrantReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create grant');
    }
  }

  async function handleInspectKhata(tenant: AdminTenantItem) {
    if (!accessToken) {
      return;
    }
    setInspectTarget(tenant);
    setInspectLoading(true);
    setInspectError(null);
    setInspectGrant(null);
    setInspectCustomers([]);
    setInspectLedger([]);
    try {
      const [custRes, ledgerRes] = await Promise.all([
        adminApi.inspectTenantCustomers(accessToken, tenant.id, { limit: 25 }),
        adminApi.inspectTenantLedger(accessToken, tenant.id, { limit: 25 }),
      ]);
      setInspectGrant(custRes.grant);
      setInspectCustomers(custRes.customers);
      setInspectLedger(ledgerRes.transactions);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Access denied');
    } finally {
      setInspectLoading(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-slate-900">Tenants ({total})</h1>
      </div>

      <div className="flex flex-wrap gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <input
          type="search"
          aria-label="Search tenants"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search business name or owner phone..."
          className="min-w-[220px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <select
          aria-label="Filter tenant status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as BusinessStatus | '')}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">All Statuses</option>
          <option value="trial">Trial</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </select>
      </div>

      {statusMsg && (
        <p
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"
        >
          {statusMsg}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-slate-600">Loading tenants...</p>
      ) : tenants.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
          No tenants found.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">Business</th>
                <th className="px-4 py-3">Type / Status</th>
                <th className="px-4 py-3">Onboarding</th>
                <th className="px-4 py-3">Usage</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tenants.map((tenant) => (
                <tr key={tenant.id}>
                  <td className="px-4 py-3">
                    <p className="font-bold text-slate-900">{tenant.name}</p>
                    <p className="text-xs text-slate-600">
                      {tenant.owner_name ?? 'Owner'} • {tenant.owner_phone ?? '—'}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    <span className="capitalize text-slate-700">{tenant.business_type}</span>
                    <span
                      className={`ml-2 rounded-full px-2 py-0.5 text-xs font-semibold ${
                        tenant.status === 'suspended'
                          ? 'bg-rose-100 text-rose-800'
                          : tenant.status === 'active'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {tenant.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs font-medium text-slate-700">
                    {tenant.onboarding_state}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    Cust: {tenant.customer_count} • Tx: {tenant.transaction_count} • WA:{' '}
                    {tenant.whatsapp_message_count} • AI: {tenant.ai_tokens_used} tok
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => void handleInspectKhata(tenant)}
                        className="cursor-pointer rounded border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        Inspect Khata
                      </button>
                      {isSuperAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => setGrantTarget(tenant)}
                            className="cursor-pointer rounded border border-emerald-700 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                          >
                            Grant Access
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSuspendOrActivate(tenant)}
                            className={`cursor-pointer rounded px-2.5 py-1 text-xs font-semibold text-white ${
                              tenant.status === 'suspended'
                                ? 'bg-emerald-700 hover:bg-emerald-800'
                                : 'bg-rose-700 hover:bg-rose-800'
                            }`}
                          >
                            {tenant.status === 'suspended' ? 'Activate' : 'Suspend'}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Support Grant Modal */}
      {grantTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-bold text-slate-900">
              Grant Support Access — {grantTarget.name}
            </h2>
            <form onSubmit={(e) => void handleCreateGrant(e)} className="mt-4 space-y-4">
              <div>
                <label htmlFor="grant-reason" className="block text-sm font-medium text-slate-700">
                  Reason (Audit Logged)
                </label>
                <input
                  id="grant-reason"
                  type="text"
                  required
                  minLength={3}
                  value={grantReason}
                  onChange={(e) => setGrantReason(e.target.value)}
                  placeholder="e.g. Ticket #1042 balance mismatch check"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="grant-duration"
                  className="block text-sm font-medium text-slate-700"
                >
                  Duration (Minutes)
                </label>
                <input
                  id="grant-duration"
                  type="number"
                  min={1}
                  max={1440}
                  value={grantDuration}
                  onChange={(e) => setGrantDuration(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setGrantTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white"
                >
                  Create Grant
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Read-only Khata Inspection Drawer */}
      {inspectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">
                Read-Only Khata Inspection — {inspectTarget.name}
              </h2>
              <button
                type="button"
                onClick={() => setInspectTarget(null)}
                className="rounded px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100"
              >
                Close
              </button>
            </div>

            {inspectLoading ? (
              <p className="mt-4 text-sm text-slate-600">Checking support grant & loading...</p>
            ) : inspectError ? (
              <p
                role="alert"
                className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
              >
                {inspectError}
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                {inspectGrant && (
                  <p className="rounded-lg bg-emerald-50 p-3 text-xs font-medium text-emerald-900">
                    Active Grant: &ldquo;{inspectGrant.reason}&rdquo; • Expires:{' '}
                    {inspectGrant.expires_at}
                  </p>
                )}

                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Customers ({inspectCustomers.length})
                  </h3>
                  <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs">
                    {inspectCustomers.map((c) => (
                      <li key={c.id} className="flex justify-between px-3 py-2">
                        <span>{c.name}</span>
                        <span className="font-semibold">₹{c.balance}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Recent Ledger Transactions ({inspectLedger.length})
                  </h3>
                  <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs">
                    {inspectLedger.map((tx) => (
                      <li key={tx.id} className="flex justify-between px-3 py-2">
                        <span>
                          {tx.customer_name ?? 'Cash'} • {tx.transaction_type}
                        </span>
                        <span className="font-semibold">₹{tx.amount}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default TenantsPage;
