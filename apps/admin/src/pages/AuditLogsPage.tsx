import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminAuditLogItem } from '../lib/api';
import { useAdminAuth } from '../lib/auth';

export function AuditLogsPage() {
  const { accessToken } = useAdminAuth();
  const [action, setAction] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [logs, setLogs] = useState<AdminAuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await adminApi.getAuditLogs(accessToken, {
        action: action.trim() || undefined,
        resource_type: resourceType.trim() || undefined,
        from: from || undefined,
        to: to || undefined,
        limit: 50,
      });
      setLogs(res.logs);
      setTotal(res.total);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs');
    } finally {
      setLoading(false);
    }
  }, [accessToken, action, resourceType, from, to]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-slate-900">Audit Logs ({total})</h1>

      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-4">
        <input
          type="text"
          aria-label="Filter by action"
          value={action}
          onChange={(e) => setAction(e.target.value)}
          placeholder="Action (e.g. admin.tenant)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          type="text"
          aria-label="Filter by resource type"
          value={resourceType}
          onChange={(e) => setResourceType(e.target.value)}
          placeholder="Resource type (e.g. business)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          type="date"
          aria-label="From date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          type="date"
          aria-label="To date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-slate-600">Loading audit logs...</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Resource</th>
                <th className="px-4 py-3">Business</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Metadata</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="px-4 py-3 font-semibold text-slate-900">{log.action}</td>
                  <td className="px-4 py-3">{log.resource_type}</td>
                  <td className="px-4 py-3">
                    {log.business_name ?? log.business_id ?? 'Platform'}
                  </td>
                  <td className="px-4 py-3">{log.actor_phone ?? log.actor_id ?? 'System'}</td>
                  <td className="max-w-xs truncate px-4 py-3 font-mono text-xs text-slate-600">
                    {JSON.stringify(log.metadata)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default AuditLogsPage;
