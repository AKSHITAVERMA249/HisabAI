import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getWebSupabaseClient } from '../lib/supabase';

const PLACEHOLDER_CARDS = [
  {
    title: 'Daily Khata Summary',
    description: 'Customer credit and payment totals will appear here.',
    badge: 'Coming Soon',
  },
  {
    title: 'WhatsApp Ledger Sync',
    description: 'Incoming WhatsApp voice and text entries will stream here.',
    badge: 'Coming Soon',
  },
  {
    title: 'Dairy & Shop Insights',
    description: 'AI-assisted reconciliation and reminders will live here.',
    badge: 'Coming Soon',
  },
] as const;

export function DashboardPage() {
  const navigate = useNavigate();
  const [signedInIdentifier, setSignedInIdentifier] = useState<string | null>(null);

  useEffect(() => {
    const supabase = getWebSupabaseClient();
    if (!supabase) {
      return;
    }

    let active = true;
    void supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) {
          return;
        }
        const user = data.session?.user;
        if (user) {
          setSignedInIdentifier(user.phone || user.email || user.id);
        }
      })
      .catch(() => {
        // Keep placeholder dashboard usable even if local auth isn't configured in tests
      });

    return () => {
      active = false;
    };
  }, []);

  async function handleSignOut() {
    const supabase = getWebSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    setSignedInIdentifier(null);
    void navigate('/login', { replace: true });
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
          <div>
            <span className="text-lg font-bold tracking-tight text-slate-900">HisabAI</span>
            <p className="text-xs font-medium text-emerald-700">Aapka Hisaab, Ab AI Ke Saath.</p>
          </div>
          <div className="flex items-center gap-3">
            {signedInIdentifier && (
              <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700">
                Signed in
              </span>
            )}
            {signedInIdentifier ? (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
              >
                Sign out
              </button>
            ) : (
              <Link
                to="/login"
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
              >
                Back to Login
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
            Foundation Shell
          </span>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900">
            Dashboard — Coming Soon
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-600">
            This is the placeholder dashboard for HisabAI. Ledger tables, WhatsApp sync, and AI
            workflows will be connected in upcoming milestones.
          </p>

          <div className="mt-8 grid gap-4 sm:grid-cols-3">
            {PLACEHOLDER_CARDS.map((card) => (
              <section
                key={card.title}
                className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-5"
              >
                <span className="inline-block rounded-md bg-slate-200/80 px-2 py-0.5 text-xs font-medium text-slate-700">
                  {card.badge}
                </span>
                <h2 className="mt-3 text-base font-semibold text-slate-900">{card.title}</h2>
                <p className="mt-1.5 text-sm text-slate-600">{card.description}</p>
              </section>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
