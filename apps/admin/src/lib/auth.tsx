import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { PlatformAdminProfile } from '@hisabai/shared';
import { adminApi } from './api';
import { getAdminSupabaseClient } from './supabase';

export type MfaStage = 'signed_out' | 'needs_enroll' | 'needs_verify' | 'verified';

export interface TotpEnrollmentData {
  factorId: string;
  qrCode: string;
  secret: string;
  uri: string;
}

export interface AdminAuthContextValue {
  loading: boolean;
  accessToken: string | null;
  admin: PlatformAdminProfile | null;
  userEmail: string | null;
  mfaStage: MfaStage;
  pendingFactorId: string | null;
  error: string | null;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  startTotpEnrollment: () => Promise<TotpEnrollmentData>;
  verifyTotpCode: (factorId: string, code: string) => Promise<void>;
  signOut: () => Promise<void>;
}

export const AdminAuthContext = createContext<AdminAuthContextValue>({
  loading: false,
  accessToken: null,
  admin: null,
  userEmail: null,
  mfaStage: 'signed_out',
  pendingFactorId: null,
  error: null,
  signInWithPassword: async () => undefined,
  startTotpEnrollment: async () => {
    throw new Error('Not initialized');
  },
  verifyTotpCode: async () => undefined,
  signOut: async () => undefined,
});

export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [admin, setAdmin] = useState<PlatformAdminProfile | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [mfaStage, setMfaStage] = useState<MfaStage>('signed_out');
  const [pendingFactorId, setPendingFactorId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const evaluateSession = useCallback(async () => {
    const supabase = getAdminSupabaseClient();
    if (!supabase) {
      setLoading(false);
      return;
    }

    const { data: sessionData } = await supabase.auth.getSession();
    const session = sessionData.session;
    if (!session) {
      setAccessToken(null);
      setAdmin(null);
      setUserEmail(null);
      setMfaStage('signed_out');
      setPendingFactorId(null);
      setLoading(false);
      return;
    }

    setUserEmail(session.user.email ?? null);
    setAccessToken(session.access_token);

    const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const { data: factorsData } = await supabase.auth.mfa.listFactors();
    const verifiedTotp = factorsData?.totp?.find((f) => f.status === 'verified') ?? null;

    if (aalData?.currentLevel === 'aal2') {
      try {
        const meRes = await adminApi.getMe(session.access_token);
        setAdmin(meRes.admin);
        setMfaStage('verified');
        setPendingFactorId(null);
        setError(null);
      } catch (err) {
        await supabase.auth.signOut();
        setAccessToken(null);
        setAdmin(null);
        setMfaStage('signed_out');
        setPendingFactorId(null);
        setError(err instanceof Error ? err.message : 'Platform admin access denied');
      } finally {
        setLoading(false);
      }
      return;
    }

    // Session is at aal1 -> mandatory MFA gate before admin access
    setAdmin(null);
    if (verifiedTotp) {
      setPendingFactorId(verifiedTotp.id);
      setMfaStage('needs_verify');
    } else {
      setPendingFactorId(null);
      setMfaStage('needs_enroll');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void evaluateSession();
  }, [evaluateSession]);

  const signInWithPassword = useCallback(
    async (email: string, password: string) => {
      const supabase = getAdminSupabaseClient();
      if (!supabase) {
        throw new Error('Supabase client is not configured');
      }
      setError(null);
      const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
      if (signInError) {
        throw new Error(signInError.message);
      }
      await evaluateSession();
    },
    [evaluateSession],
  );

  const startTotpEnrollment = useCallback(async (): Promise<TotpEnrollmentData> => {
    const supabase = getAdminSupabaseClient();
    if (!supabase) {
      throw new Error('Supabase client is not configured');
    }
    const { data, error: enrollError } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: `HisabAI Admin (${Date.now()})`,
    });
    if (enrollError || !data) {
      throw new Error(enrollError?.message ?? 'Unable to start TOTP enrollment');
    }
    setPendingFactorId(data.id);
    return {
      factorId: data.id,
      qrCode: data.totp.qr_code,
      secret: data.totp.secret,
      uri: data.totp.uri,
    };
  }, []);

  const verifyTotpCode = useCallback(
    async (factorId: string, code: string) => {
      const supabase = getAdminSupabaseClient();
      if (!supabase) {
        throw new Error('Supabase client is not configured');
      }
      setError(null);
      const { data: challengeData, error: challengeErr } = await supabase.auth.mfa.challenge({
        factorId,
      });
      if (challengeErr || !challengeData) {
        throw new Error(challengeErr?.message ?? 'Unable to create MFA challenge');
      }
      const { error: verifyErr } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: challengeData.id,
        code: code.trim(),
      });
      if (verifyErr) {
        throw new Error(verifyErr.message);
      }
      await evaluateSession();
    },
    [evaluateSession],
  );

  const signOut = useCallback(async () => {
    const supabase = getAdminSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    setAccessToken(null);
    setAdmin(null);
    setUserEmail(null);
    setMfaStage('signed_out');
    setPendingFactorId(null);
    setError(null);
  }, []);

  const value = useMemo<AdminAuthContextValue>(
    () => ({
      loading,
      accessToken,
      admin,
      userEmail,
      mfaStage,
      pendingFactorId,
      error,
      signInWithPassword,
      startTotpEnrollment,
      verifyTotpCode,
      signOut,
    }),
    [
      loading,
      accessToken,
      admin,
      userEmail,
      mfaStage,
      pendingFactorId,
      error,
      signInWithPassword,
      startTotpEnrollment,
      verifyTotpCode,
      signOut,
    ],
  );

  return <AdminAuthContext.Provider value={value}>{children}</AdminAuthContext.Provider>;
}

export function useAdminAuth(): AdminAuthContextValue {
  return useContext(AdminAuthContext);
}
