import { NavLink, Navigate, Outlet, useNavigate } from 'react-router-dom';
import { useAdminAuth } from '../lib/auth';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', end: true },
  { to: '/tenants', label: 'Tenants', end: false },
  { to: '/users', label: 'Users', end: false },
  { to: '/ai', label: 'AI Usage', end: false },
  { to: '/whatsapp', label: 'WhatsApp', end: false },
  { to: '/grants', label: 'Support Grants', end: false },
  { to: '/audit-logs', label: 'Audit Logs', end: false },
];

export function ProtectedAdminLayout() {
  const auth = useAdminAuth();
  const navigate = useNavigate();

  if (auth.loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm font-medium text-slate-600">
        Verifying platform admin session & MFA...
      </div>
    );
  }

  if (auth.mfaStage !== 'verified' || !auth.admin || !auth.accessToken) {
    return <Navigate to="/login" replace />;
  }

  async function handleSignOut() {
    await auth.signOut();
    void navigate('/login', { replace: true });
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 md:flex">
      <aside className="border-b border-slate-200 bg-slate-900 text-white md:flex md:w-64 md:flex-col md:justify-between md:border-r md:border-b-0">
        <div>
          <div className="border-b border-slate-800 px-5 py-4">
            <span className="block text-base font-bold">HisabAI Admin</span>
            <span className="block text-xs text-slate-400">admin.hisabai.com</span>
          </div>

          <nav
            aria-label="Admin navigation"
            className="flex gap-1 overflow-x-auto px-3 py-3 md:flex-col"
          >
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `shrink-0 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    isActive
                      ? 'bg-emerald-700 text-white'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
        </div>

        <div className="hidden border-t border-slate-800 p-4 text-xs md:block">
          <p className="truncate font-medium text-slate-200">
            {auth.userEmail ?? auth.admin.user_id}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <span className="rounded bg-slate-800 px-2 py-0.5 font-semibold text-emerald-300">
              {auth.admin.role}
            </span>
            <span className="rounded bg-emerald-900/60 px-2 py-0.5 font-semibold text-emerald-200">
              MFA aal2
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="mt-3 w-full cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700"
          >
            Sign out
          </button>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
              {auth.admin.role}
            </span>
            <span>
              Read-only aggregates by default • Private data requires active Support Grant
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 md:hidden"
          >
            Sign out
          </button>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
