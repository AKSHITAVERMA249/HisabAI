import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminUserItem } from '../lib/api';
import { useAdminAuth } from '../lib/auth';

export function UsersPage() {
  const { accessToken, admin } = useAdminAuth();
  const isSuperAdmin = admin?.role === 'super_admin';

  const [q, setQ] = useState('');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.getUsers(accessToken, {
        q: q.trim() || undefined,
        limit: 50,
        offset: 0,
      });
      setUsers(res.users);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load users');
    } finally {
      setLoading(false);
    }
  }, [accessToken, q]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function handleToggleDisable(user: AdminUserItem) {
    if (!accessToken || !isSuperAdmin) {
      return;
    }
    const isDisabled = user.disabled_at !== null;
    const reason = window.prompt(
      isDisabled ? `Reason to enable ${user.phone_e164}?` : `Reason to disable ${user.phone_e164}?`,
      isDisabled ? 'Verified account' : 'Abuse / support request',
    );
    if (!reason || reason.trim().length < 3) {
      return;
    }
    try {
      if (isDisabled) {
        await adminApi.enableUser(accessToken, user.id, reason.trim());
      } else {
        await adminApi.disableUser(accessToken, user.id, reason.trim());
      }
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  }

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-slate-900">Users ({total})</h1>

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <input
          type="search"
          aria-label="Search users"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search user name or phone..."
          className="w-full max-w-md rounded-lg border border-slate-300 px-3 py-2 text-sm"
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
        <p className="text-sm text-slate-600">Loading users...</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Language</th>
                <th className="px-4 py-3">Businesses</th>
                <th className="px-4 py-3">Status</th>
                {isSuperAdmin && <th className="px-4 py-3 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="px-4 py-3">
                    <p className="font-bold text-slate-900">{u.name ?? 'Unnamed'}</p>
                    <p className="text-xs text-slate-600">{u.phone_e164}</p>
                  </td>
                  <td className="px-4 py-3 text-xs capitalize">{u.language}</td>
                  <td className="px-4 py-3 text-xs">{u.business_count}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        u.disabled_at
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {u.disabled_at ? 'Disabled' : 'Active'}
                    </span>
                  </td>
                  {isSuperAdmin && (
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void handleToggleDisable(u)}
                        className={`cursor-pointer rounded px-2.5 py-1 text-xs font-semibold text-white ${
                          u.disabled_at
                            ? 'bg-emerald-700 hover:bg-emerald-800'
                            : 'bg-rose-700 hover:bg-rose-800'
                        }`}
                      >
                        {u.disabled_at ? 'Enable' : 'Disable'}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default UsersPage;
