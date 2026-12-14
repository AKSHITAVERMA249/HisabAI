import { type FormEvent, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { type TotpEnrollmentData, useAdminAuth } from '../lib/auth';

export function LoginPage() {
  const navigate = useNavigate();
  const auth = useAdminAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [enrollment, setEnrollment] = useState<TotpEnrollmentData | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!auth.loading && auth.mfaStage === 'verified' && auth.admin) {
    return <Navigate to="/" replace />;
  }

  async function handlePasswordSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);
    if (!email.trim() || !password) {
      setLocalError('Email and password are required.');
      return;
    }
    setBusy(true);
    try {
      await auth.signInWithPassword(email.trim(), password);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleStartEnroll() {
    setLocalError(null);
    setBusy(true);
    try {
      const data = await auth.startTotpEnrollment();
      setEnrollment(data);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Could not initiate TOTP enrollment');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);
    const factorId = enrollment?.factorId ?? auth.pendingFactorId;
    if (!factorId) {
      setLocalError('No TOTP factor found. Start enrollment first.');
      return;
    }
    if (!/^\d{6}$/.test(totpCode.trim())) {
      setLocalError('Enter the 6-digit TOTP authenticator code.');
      return;
    }
    setBusy(true);
    try {
      await auth.verifyTotpCode(factorId, totpCode.trim());
      void navigate('/', { replace: true });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Invalid TOTP code');
    } finally {
      setBusy(false);
    }
  }

  const displayError = localError ?? auth.error;

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-900 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-white p-7 shadow-xl">
        <header className="mb-6 text-center">
          <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-lg font-bold text-white">
            HA
          </div>
          <h1 className="text-xl font-bold text-slate-900">HisabAI Platform Admin</h1>
          <p className="mt-1 text-xs font-medium text-slate-600">
            admin.hisabai.com — Mandatory TOTP MFA (aal2)
          </p>
        </header>

        {displayError && (
          <p
            role="alert"
            className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
          >
            {displayError}
          </p>
        )}

        {auth.mfaStage === 'signed_out' && (
          <form noValidate onSubmit={(e) => void handlePasswordSignIn(e)} className="space-y-4">
            <div>
              <label htmlFor="admin-email" className="block text-sm font-medium text-slate-700">
                Admin Email
              </label>
              <input
                id="admin-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@hisabai.com"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="admin-password" className="block text-sm font-medium text-slate-700">
                Password
              </label>
              <input
                id="admin-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full cursor-pointer rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {busy ? 'Signing in...' : 'Continue to MFA Verification'}
            </button>
          </form>
        )}

        {(auth.mfaStage === 'needs_enroll' || auth.mfaStage === 'needs_verify') && (
          <div className="space-y-4">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-900">
              {auth.userEmail ? `Signed in as ${auth.userEmail} (aal1). ` : ''}
              TOTP Multi-Factor Authentication is required before accessing the admin console.
            </div>

            {auth.mfaStage === 'needs_enroll' && !enrollment && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStartEnroll()}
                className="w-full cursor-pointer rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                Enroll TOTP Authenticator
              </button>
            )}

            {enrollment && (
              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
                <p className="text-xs font-medium text-slate-700">
                  Scan QR code with Google Authenticator / 1Password or enter secret:
                </p>
                {enrollment.qrCode && (
                  <img
                    src={enrollment.qrCode}
                    alt="TOTP QR code"
                    className="mx-auto h-36 w-36 rounded border border-slate-200 bg-white p-1"
                  />
                )}
                <code className="block break-all rounded bg-white px-2 py-1 text-xs text-slate-800">
                  {enrollment.secret}
                </code>
              </div>
            )}

            {(auth.mfaStage === 'needs_verify' || enrollment !== null) && (
              <form noValidate onSubmit={(e) => void handleVerifyTotp(e)} className="space-y-3">
                <div>
                  <label htmlFor="totp-code" className="block text-sm font-medium text-slate-700">
                    6-Digit TOTP Code
                  </label>
                  <input
                    id="totp-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="123456"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-center text-base font-semibold tracking-widest text-slate-900"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full cursor-pointer rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {busy ? 'Verifying...' : 'Verify MFA & Enter Console'}
                </button>
              </form>
            )}

            <button
              type="button"
              onClick={() => void auth.signOut()}
              className="w-full cursor-pointer rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel & Sign out
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

export default LoginPage;
