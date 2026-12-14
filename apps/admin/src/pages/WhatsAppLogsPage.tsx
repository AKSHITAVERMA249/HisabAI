import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminOverviewResponse, type AdminWhatsAppMessageItem } from '../lib/api';
import { useAdminAuth } from '../lib/auth';

export function WhatsAppLogsPage() {
  const { accessToken } = useAdminAuth();
  const [statusFilter, setStatusFilter] = useState('');
  const [q, setQ] = useState('');
  const [stats, setStats] = useState<AdminOverviewResponse['whatsapp'] | null>(null);
  const [messages, setMessages] = useState<AdminWhatsAppMessageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadWhatsApp = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await adminApi.getWhatsAppMonitoring(accessToken, {
        status: statusFilter || undefined,
        q: q.trim() || undefined,
        limit: 50,
      });
      setStats(res.stats);
      setMessages(res.messages);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load WhatsApp logs');
    } finally {
      setLoading(false);
    }
  }, [accessToken, statusFilter, q]);

  useEffect(() => {
    void loadWhatsApp();
  }, [loadWhatsApp]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-slate-900">WhatsApp Delivery & Failures</h1>
        <div className="flex gap-2">
          <input
            type="search"
            aria-label="Search WhatsApp logs"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search phone or error..."
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <select
            aria-label="Filter WhatsApp status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">All Statuses</option>
            <option value="done">Done</option>
            <option value="failed">Failed</option>
            <option value="processing">Processing</option>
            <option value="received">Received</option>
          </select>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
        </p>
      )}

      {stats && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">Total Messages</p>
            <p className="mt-1 text-xl font-bold text-slate-900">{stats.total}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">Delivered / Done</p>
            <p className="mt-1 text-xl font-bold text-emerald-800">{stats.done}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">Failed</p>
            <p className="mt-1 text-xl font-bold text-rose-800">{stats.failed}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-600">Processing</p>
            <p className="mt-1 text-xl font-bold text-amber-800">{stats.processing}</p>
          </div>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-slate-600">Loading WhatsApp messages...</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Sender / Business</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Error</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {messages.map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-3">
                    <p className="font-bold text-slate-900">{m.sender_phone}</p>
                    <p className="text-xs text-slate-600">{m.business_name ?? 'Unresolved'}</p>
                  </td>
                  <td className="px-4 py-3">{m.message_type}</td>
                  <td className="px-4 py-3 font-semibold">{m.processing_status}</td>
                  <td className="px-4 py-3 text-rose-700">{m.error ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default WhatsAppLogsPage;
