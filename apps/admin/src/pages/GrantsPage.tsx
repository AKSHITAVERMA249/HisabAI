import { useCallback, useEffect, useState } from 'react';
import type { SupportAccessGrant } from '@hisabai/shared';
import { adminApi } from '../lib/api';
import { useAdminAuth } from '../lib/auth';

export function GrantsPage() {
  const { accessToken, admin } = useAdminAuth();
  const isSuperAdmin = admin?.role === 'super_admin';

  const [grants, setGrants] = useState<SupportAccessGrant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadGrants = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await adminApi.getGrants(accessToken);
      setGrants(res.grants);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load support grants');
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void loadGrants();
  }, [loadGrants]);

  async function handleRevoke(grantId: string) {
    if (!accessToken || !isSuperAdmin) {
      return;
    }
    try {
      await adminApi.revokeGrant(accessToken, grantId);
      await loadGrants();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revoke failed');
    }
  }

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-slate-900">Support Access Grants</h1>
      <p className="text-sm text-slate-600">
        Inspecting tenant customer names or ledger rows requires an active, time-boxed support grant
        with a documented reason.
      </p>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-slate-600">Loading support grants...</p>
      ) : grants.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
          No support access grants issued yet.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Business</th>
                <th className="px-4 py-3">Admin Role</th>
                <th className="px-4 py-3">Reason</th>
                <th className="px-4 py-3">Expires At</th>
                {isSuperAdmin && <th className="px-4 py-3 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {grants.map((g) => {
                const isActive = new Date(g.expires_at).getTime() > Date.now();
                return (
                  <tr key={g.id}>
                    <td className="px-4 py-3 font-bold text-slate-900">
                      {g.business_name ?? g.business_id}
                    </td>
                    <td className="px-4 py-3">{g.admin_role ?? 'admin'}</td>
                    <td className="px-4 py-3">{g.reason}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          isActive
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {isActive ? 'Active' : 'Expired'}
                      </span>{' '}
                      <span className="text-xs text-slate-500">{g.expires_at}</span>
                    </td>
                    {isSuperAdmin && (
                      <td className="px-4 py-3 text-right">
                        {isActive && (
                          <button
                            type="button"
                            onClick={() => void handleRevoke(g.id)}
                            className="cursor-pointer rounded bg-rose-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-800"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default GrantsPage;
