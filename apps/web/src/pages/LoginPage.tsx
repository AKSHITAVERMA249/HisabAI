import { type FormEvent, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { MagicLinkLoginSchema } from '@hisabai/shared';
import { getWebSupabaseClient } from '../lib/supabase';

const GENERIC_MAGIC_LINK_ERROR =
  'Yeh login link invalid ya expire ho chuka hai. Kripya WhatsApp se naya link mangwayein.';

export function LoginPage() {
  const location = useLocation();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  const [processingLink, setProcessingLink] = useState(false);

  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    if (searchParams.get('error')) {
      setErrorMessage(GENERIC_MAGIC_LINK_ERROR);
      return;
    }

    const rawHash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
    if (!rawHash) {
      return;
    }

    const hashParams = new URLSearchParams(rawHash);
    const accessToken = hashParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token');

    if (!accessToken || !refreshToken) {
      return;
    }

    const supabase = getWebSupabaseClient();
    if (!supabase) {
      setErrorMessage(GENERIC_MAGIC_LINK_ERROR);
      return;
    }

    let cancelled = false;
    setProcessingLink(true);
    setErrorMessage(null);

    void supabase.auth
      .setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      })
      .then(({ error }) => {
        if (cancelled) {
          return;
        }
        if (error) {
          setProcessingLink(false);
          setErrorMessage(GENERIC_MAGIC_LINK_ERROR);
          return;
        }
        if (typeof window !== 'undefined' && window.history?.replaceState) {
          window.history.replaceState(null, '', '/login');
        }
        void navigate('/dashboard', { replace: true });
      })
      .catch(() => {
        if (!cancelled) {
          setProcessingLink(false);
          setErrorMessage(GENERIC_MAGIC_LINK_ERROR);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [location.hash, location.search, navigate]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = MagicLinkLoginSchema.safeParse({ email });

    if (!result.success) {
      const firstIssue = result.error.issues[0];
      setErrorMessage(firstIssue?.message ?? 'Please enter a valid email address');
      setSubmittedEmail(null);
      return;
    }

    setErrorMessage(null);
    setSubmittedEmail(result.data.email);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <header className="mb-8 text-center">
          <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-600 text-lg font-bold text-white">
            H
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">HisabAI</h1>
          <p className="mt-1 text-sm font-medium text-emerald-700">Aapka Hisaab, Ab AI Ke Saath.</p>
        </header>

        <section aria-labelledby="magic-link-heading">
          <h2 id="magic-link-heading" className="text-base font-semibold text-slate-900">
            Sign in with Magic Link
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Enter your email address to receive a one-click sign-in link, or open the link sent on
            WhatsApp.
          </p>

          {processingLink && (
            <p
              role="status"
              className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
            >
              Signing you in to HisabAI...
            </p>
          )}

          <form noValidate onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-slate-700">
                Email address
              </label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                aria-invalid={errorMessage !== null}
                aria-describedby={errorMessage !== null ? 'email-error' : undefined}
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>

            {errorMessage !== null && (
              <p
                id="email-error"
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
              >
                {errorMessage}
              </p>
            )}

            {submittedEmail !== null && (
              <div
                role="status"
                className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm text-emerald-800"
              >
                <p className="font-medium">Magic link placeholder ready</p>
                <p className="mt-0.5 text-emerald-700">
                  A sign-in link for <span className="font-semibold">{submittedEmail}</span> will be
                  sent once email magic links are enabled.
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={processingLink}
              className="w-full cursor-pointer rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 focus:ring-2 focus:ring-emerald-600/40 focus:outline-none disabled:opacity-60"
            >
              Send Magic Link
            </button>
          </form>
        </section>

        <footer className="mt-6 border-t border-slate-100 pt-5 text-center">
          <Link
            to="/dashboard"
            className="text-sm font-medium text-emerald-700 hover:text-emerald-800 hover:underline"
          >
            Preview Dashboard &rarr;
          </Link>
        </footer>
      </div>
    </main>
  );
}
