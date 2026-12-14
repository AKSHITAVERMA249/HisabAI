import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';

export function LoginPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { loading, accessToken: existingToken, setSessionFromTokens } = useAuth();
  const { lang, setLang, t } = useI18n();

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [processingLink, setProcessingLink] = useState(false);
  const processedHashRef = useRef<string | null>(null);

  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    if (searchParams.get('error')) {
      setErrorMessage(t.login.invalidLink);
      return;
    }

    const rawHash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
    if (!rawHash || processedHashRef.current === rawHash) {
      return;
    }

    const hashParams = new URLSearchParams(rawHash);
    const accessToken = hashParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token');

    if (!accessToken || !refreshToken) {
      return;
    }

    processedHashRef.current = rawHash;
    let cancelled = false;
    setProcessingLink(true);
    setErrorMessage(null);

    void setSessionFromTokens(accessToken, refreshToken)
      .then((ok) => {
        if (!ok) {
          if (!cancelled) {
            setProcessingLink(false);
            setErrorMessage(t.login.invalidLink);
          }
          return;
        }
        if (typeof window !== 'undefined' && window.history?.replaceState) {
          window.history.replaceState(null, '', '/login');
        }
        if (!cancelled) {
          void navigate('/dashboard', { replace: true });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProcessingLink(false);
          setErrorMessage(t.login.invalidLink);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [location.hash, location.search, navigate, setSessionFromTokens, t.login.invalidLink]);

  if (!loading && existingToken) {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10">
      <div className="mb-4 flex w-full max-w-md justify-end">
        <button
          type="button"
          onClick={() => setLang(lang === 'hinglish' ? 'en' : 'hinglish')}
          className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
        >
          {lang === 'hinglish' ? 'English' : 'Hinglish'}
        </button>
      </div>

      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <header className="mb-6 text-center">
          <div className="mx-auto mb-3 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-700 text-xl font-bold text-white">
            H
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">HisabAI</h1>
          <p className="mt-1 text-sm font-medium text-emerald-800">{t.tagline}</p>
        </header>

        <section aria-labelledby="magic-link-heading" className="space-y-4">
          <div className="flex justify-center">
            <span className="inline-flex items-center rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900">
              {t.login.noPasswordBadge}
            </span>
          </div>

          <h2 id="magic-link-heading" className="text-center text-lg font-semibold text-slate-900">
            {t.login.heading}
          </h2>
          <p className="text-center text-sm text-slate-600">{t.login.subtitle}</p>

          {processingLink && (
            <p
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-900"
            >
              {t.login.signingIn}
            </p>
          )}

          {errorMessage !== null && (
            <p
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-800"
            >
              {errorMessage}
            </p>
          )}

          <ol className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            <li className="flex gap-2.5">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-xs font-bold text-white">
                1
              </span>
              <span>{t.login.step1}</span>
            </li>
            <li className="flex gap-2.5">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-xs font-bold text-white">
                2
              </span>
              <span>{t.login.step2}</span>
            </li>
            <li className="flex gap-2.5">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-xs font-bold text-white">
                3
              </span>
              <span>{t.login.step3}</span>
            </li>
          </ol>

          <p className="text-center text-xs text-slate-600">{t.login.whatsappOnlyNote}</p>
        </section>
      </div>
    </main>
  );
}

export default LoginPage;
