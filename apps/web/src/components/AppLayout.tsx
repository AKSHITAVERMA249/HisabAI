import { type ReactNode } from 'react';
import { NavLink, Navigate, Outlet, useNavigate } from 'react-router-dom';
import { apiClient } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { PageSkeleton } from './Skeleton';

function NavIcon({
  name,
}: {
  name: 'dashboard' | 'dairy' | 'customers' | 'transactions' | 'reports' | 'settings';
}) {
  const cls = 'h-5 w-5 shrink-0';
  switch (name) {
    case 'dairy':
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <path d="M8 2h8l1 5v13a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7l1-5z" />
          <path d="M7 11h10" />
        </svg>
      );
    case 'dashboard':
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <rect x="3" y="3" width="7" height="9" rx="1" />
          <rect x="14" y="3" width="7" height="5" rx="1" />
          <rect x="14" y="12" width="7" height="9" rx="1" />
          <rect x="3" y="16" width="7" height="5" rx="1" />
        </svg>
      );
    case 'customers':
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case 'transactions':
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <path d="M7 10h14l-4-4" />
          <path d="M17 14H3l4 4" />
        </svg>
      );
    case 'reports':
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M8 13h8" />
          <path d="M8 17h5" />
        </svg>
      );
    case 'settings':
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      );
  }
}

export function ProtectedShell({ children }: { children?: ReactNode }) {
  const auth = useAuth();
  const { lang, setLang, t } = useI18n();
  const navigate = useNavigate();

  if (auth.loading) {
    return (
      <div className="min-h-screen bg-slate-50">
        <PageSkeleton />
      </div>
    );
  }

  if (!auth.accessToken) {
    return <Navigate to="/login" replace />;
  }

  const memberships = auth.me?.memberships ?? [];
  const activeBiz = auth.activeMembership?.business;

  function handleLanguageToggle() {
    const nextLang = lang === 'hinglish' ? 'en' : 'hinglish';
    setLang(nextLang);
    if (auth.accessToken && auth.me?.profile) {
      void apiClient.updateMe(auth.accessToken, { language: nextLang }).catch(() => {
        // Non-blocking preference sync
      });
    }
  }

  async function handleSignOut() {
    await auth.signOut();
    void navigate('/login', { replace: true });
  }

  const navItems: Array<{
    to: string;
    label: string;
    icon: 'dashboard' | 'dairy' | 'customers' | 'transactions' | 'reports' | 'settings';
  }> = [
    { to: '/dashboard', label: t.nav.dashboard, icon: 'dashboard' },
    ...(activeBiz?.business_type === 'dairy'
      ? [{ to: '/dairy', label: t.nav.dairy, icon: 'dairy' as const }]
      : []),
    { to: '/customers', label: t.nav.customers, icon: 'customers' },
    { to: '/transactions', label: t.nav.transactions, icon: 'transactions' },
    { to: '/reports', label: t.nav.reports, icon: 'reports' },
    { to: '/settings', label: t.nav.settings, icon: 'settings' },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 md:flex">
      {/* Desktop sidebar */}
      <aside className="hidden border-r border-slate-200 bg-white md:flex md:w-64 md:flex-col md:justify-between">
        <div>
          <div className="border-b border-slate-200 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-700 text-base font-bold text-white">
                H
              </span>
              <div>
                <span className="block text-base font-bold tracking-tight text-slate-900">
                  HisabAI
                </span>
                <span className="block text-[11px] font-medium text-emerald-800">{t.tagline}</span>
              </div>
            </div>
          </div>

          <nav aria-label="Main navigation" className="space-y-1 px-3 py-4">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                    isActive
                      ? 'bg-emerald-50 text-emerald-900'
                      : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                  }`
                }
              >
                <NavIcon name={item.icon} />
                <span>{item.label}</span>
              </NavLink>
            ))}
          </nav>
        </div>

        <div className="border-t border-slate-200 p-4 text-xs text-slate-600">
          {auth.role && (
            <div className="mb-3 flex items-center justify-between">
              <span>{t.common.role}:</span>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-semibold text-slate-800">
                {t.roles[auth.role]}
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="w-full cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100"
          >
            {t.common.signOut}
          </button>
        </div>
      </aside>

      {/* Main content area */}
      <div className="flex min-w-0 flex-1 flex-col pb-20 md:pb-0">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-700 text-sm font-bold text-white md:hidden">
                H
              </span>
              {memberships.length > 1 ? (
                <div className="min-w-0">
                  <label htmlFor="business-switcher" className="sr-only">
                    {t.common.switchBusiness}
                  </label>
                  <select
                    id="business-switcher"
                    aria-label={t.common.switchBusiness}
                    value={auth.activeBusinessId ?? ''}
                    onChange={(event) => auth.switchBusiness(event.target.value)}
                    className="max-w-[180px] truncate rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900 sm:max-w-xs"
                  >
                    {memberships.map((m) => (
                      <option key={m.business.id} value={m.business.id}>
                        {m.business.name} ({t.roles[m.role]})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-slate-900">
                    {activeBiz?.name ?? 'HisabAI'}
                  </p>
                  {auth.role && (
                    <p className="text-xs font-medium text-slate-600 md:hidden">
                      {t.roles[auth.role]}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={handleLanguageToggle}
                aria-label={`${t.common.languageLabel}: ${lang === 'hinglish' ? t.common.english : t.common.hinglish}`}
                className="cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
              >
                {lang === 'hinglish' ? 'EN' : 'Hinglish'}
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 md:hidden"
              >
                {t.common.signOut}
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 sm:px-6">
          {auth.error ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
            >
              <p className="font-medium">{auth.error}</p>
              <button
                type="button"
                onClick={() => void auth.refreshMe()}
                className="mt-2 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white"
              >
                {t.common.retry}
              </button>
            </div>
          ) : (
            (children ?? <Outlet />)
          )}
        </main>
      </div>

      {/* Mobile bottom nav */}
      <nav
        aria-label="Mobile navigation"
        className={`fixed inset-x-0 bottom-0 z-30 grid ${navItems.length === 6 ? 'grid-cols-6' : 'grid-cols-5'} border-t border-slate-200 bg-white md:hidden`}
      >
        {navItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) =>
              `flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium ${
                isActive ? 'text-emerald-800' : 'text-slate-600'
              }`
            }
          >
            <NavIcon name={item.icon} />
            <span className="truncate">{item.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
