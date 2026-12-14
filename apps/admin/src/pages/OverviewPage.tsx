import { useEffect, useState } from 'react';
import { adminApi, type AdminOverviewResponse } from '../lib/api';
import { useAdminAuth } from '../lib/auth';

export function OverviewPage() {
  const { accessToken } = useAdminAuth();
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void adminApi
      .getOverview(accessToken)
      .then((res) => {
        setData(res);
        setError(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Unable to load overview');
      })
      .finally(() => setLoading(false));
  }, [accessToken]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-slate-900">Platform Overview</h1>
        {data && (
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              data.health.connected ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'
            }`}
          >
            DB Health:{' '}
            {data.health.connected ? `Connected (${data.health.latencyMs ?? 0}ms)` : 'Down'}
          </span>
        )}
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
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-hidden="true">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white p-4"
            />
          ))}
        </div>
      ) : data ? (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-600">Total Businesses</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{data.businesses.total}</p>
            <p className="mt-1 text-xs text-slate-500">
              Active: {data.businesses.active} • Trial: {data.businesses.trial} • Suspended:{' '}
              {data.businesses.suspended}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-600">Suspended Businesses</p>
            <p className="mt-1 text-2xl font-bold text-rose-800">{data.businesses.suspended}</p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-600">Platform Users</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{data.users.total}</p>
            <p className="mt-1 text-xs text-slate-500">Disabled: {data.users.disabled}</p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-600">Total Transactions</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{data.transactions.total}</p>
            <p className="mt-1 text-xs text-slate-500">Last 24h: {data.transactions.last_24h}</p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-600">WhatsApp Messages</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">{data.whatsapp.total}</p>
            <p className="mt-1 text-xs text-slate-500">Done: {data.whatsapp.done}</p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-600">Failed WhatsApp Messages</p>
            <p className="mt-1 text-2xl font-bold text-rose-800">{data.whatsapp.failed}</p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-600">AI Tokens (In + Out)</p>
            <p className="mt-1 text-2xl font-bold text-slate-900">
              {(data.ai.total_input_tokens + data.ai.total_output_tokens).toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Calls: {data.ai.total_calls} • Failed: {data.ai.failed_calls}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-600">Estimated AI Cost (USD)</p>
            <p className="mt-1 text-2xl font-bold text-emerald-800">
              ${data.ai.estimated_cost_usd.toFixed(4)}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default OverviewPage;
