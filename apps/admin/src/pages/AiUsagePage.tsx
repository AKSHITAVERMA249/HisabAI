import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminAiLogItem, type AdminOverviewResponse } from '../lib/api';
import { useAdminAuth } from '../lib/auth';

export function AiUsagePage() {
  const { accessToken } = useAdminAuth();
  const [statusFilter, setStatusFilter] = useState('');
  const [summary, setSummary] = useState<
    (AdminOverviewResponse['ai'] & { validation_failed_calls: number }) | null
  >(null);
  const [logs, setLogs] = useState<AdminAiLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAi = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await adminApi.getAiMonitoring(accessToken, {
        status: statusFilter || undefined,
        limit: 50,
      });
      setSummary(res.summary);
      setLogs(res.logs);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load AI logs');
    } finally {
      setLoading(false);
    }
  }, [accessToken, statusFilter]);

  useEffect(() => {
    void loadAi();
  }, [loadAi]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-slate-900">AI Token Usage & Failures</h1>
        <select
          aria-label="Filter AI status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">All Statuses</option>
          <option value="success">Success</option>
          <option value="retry_success">Retry Success</option>
          <option value="validation_failed">Validation Failed</option>
          <option value="error">Error</option>
        </select>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
        </p>
      )}

      {summary && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">Total AI Calls</p>
            <p className="mt-1 text-xl font-bold text-slate-900">{summary.total_calls}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">Failed / Validation Failed</p>
            <p className="mt-1 text-xl font-bold text-rose-800">
              {summary.failed_calls} / {summary.validation_failed_calls}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">Tokens (In / Out)</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {summary.total_input_tokens} / {summary.total_output_tokens}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">Estimated Cost (USD)</p>
            <p className="mt-1 text-xl font-bold text-emerald-800">
              ${summary.estimated_cost_usd.toFixed(4)}
            </p>
          </div>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-slate-600">Loading AI logs...</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Business</th>
                <th className="px-4 py-3">Intent / Model</th>
                <th className="px-4 py-3">Tokens</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {log.business_name ?? log.business_id}
                  </td>
                  <td className="px-4 py-3">
                    {log.intent ?? '—'} <span className="text-slate-500">({log.model})</span>
                  </td>
                  <td className="px-4 py-3">
                    {log.input_tokens ?? 0} in / {log.output_tokens ?? 0} out
                  </td>
                  <td className="px-4 py-3 font-semibold">{log.status}</td>
                  <td className="px-4 py-3">{log.latency_ms}ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default AiUsagePage;
