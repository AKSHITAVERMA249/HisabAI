import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { BusinessMembershipSummary, BusinessRole, MeResponse } from '@hisabai/shared';
import { apiClient } from './api';
import { useI18n } from './i18n';
import { getWebSupabaseClient } from './supabase';

export interface AuthContextValue {
  loading: boolean;
  accessToken: string | null;
  me: MeResponse | null;
  activeMembership: BusinessMembershipSummary | null;
  activeBusinessId: string | null;
  role: BusinessRole | null;
  error: string | null;
  switchBusiness: (businessId: string) => void;
  refreshMe: () => Promise<void>;
  setSessionFromTokens: (accessToken: string, refreshToken: string) => Promise<boolean>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue>({
  loading: false,
  accessToken: null,
  me: null,
  activeMembership: null,
  activeBusinessId: null,
  role: null,
  error: null,
  switchBusiness: () => undefined,
  refreshMe: async () => undefined,
  setSessionFromTokens: async () => false,
  signOut: async () => undefined,
});

function businessStorageKey(userId: string): string {
  return `hisabai_active_business_${userId}`;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { setLang } = useI18n();
  const [loading, setLoading] = useState(true);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [selectedBusinessId, setSelectedBusinessId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncedLangForUser = useRef<string | null>(null);
  const inFlightTokenRef = useRef<{ token: string; promise: Promise<void> } | null>(null);

  const loadMe = useCallback(
    async (token: string, force = false) => {
      if (!force && inFlightTokenRef.current?.token === token) {
        return inFlightTokenRef.current.promise;
      }

      const promise = (async () => {
        try {
          setError(null);
          const mePayload = await apiClient.getMe(token);
          setMe(mePayload);

          if (
            mePayload.profile &&
            syncedLangForUser.current !== mePayload.user.id &&
            (mePayload.profile.language === 'en' || mePayload.profile.language === 'hinglish')
          ) {
            syncedLangForUser.current = mePayload.user.id;
            setLang(mePayload.profile.language);
          }

          const storedBiz =
            typeof window !== 'undefined'
              ? window.localStorage.getItem(businessStorageKey(mePayload.user.id))
              : null;
          const validStored = mePayload.memberships.find((m) => m.business.id === storedBiz);
          const defaultBiz = validStored ?? mePayload.memberships[0] ?? null;
          setSelectedBusinessId(defaultBiz?.business.id ?? null);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to load account');
          setMe(null);
        } finally {
          if (inFlightTokenRef.current?.token === token) {
            inFlightTokenRef.current = null;
          }
        }
      })();

      inFlightTokenRef.current = { token, promise };
      return promise;
    },
    [setLang],
  );

  useEffect(() => {
    const supabase = getWebSupabaseClient();
    if (!supabase) {
      setLoading(false);
      return;
    }

    let active = true;

    void supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (!active) {
          return;
        }
        const token = data.session?.access_token ?? null;
        setAccessToken(token);
        if (token) {
          await loadMe(token);
        } else {
          setMe(null);
        }
        if (active) {
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setLoading(false);
        }
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextToken = session?.access_token ?? null;
      setAccessToken(nextToken);
      if (nextToken) {
        void loadMe(nextToken);
      } else {
        setMe(null);
        setSelectedBusinessId(null);
        syncedLangForUser.current = null;
      }
    });

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, [loadMe]);

  const switchBusiness = useCallback(
    (businessId: string) => {
      if (!me) {
        return;
      }
      const exists = me.memberships.some((m) => m.business.id === businessId);
      if (!exists) {
        return;
      }
      setSelectedBusinessId(businessId);
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(businessStorageKey(me.user.id), businessId);
      }
    },
    [me],
  );

  const refreshMe = useCallback(async () => {
    if (!accessToken) {
      return;
    }
    await loadMe(accessToken, true);
  }, [accessToken, loadMe]);

  const setSessionFromTokens = useCallback(
    async (nextAccessToken: string, nextRefreshToken: string): Promise<boolean> => {
      const supabase = getWebSupabaseClient();
      if (!supabase) {
        return false;
      }
      const { data, error: sessionError } = await supabase.auth.setSession({
        access_token: nextAccessToken,
        refresh_token: nextRefreshToken,
      });
      if (sessionError || !data.session) {
        return false;
      }
      setAccessToken(data.session.access_token);
      await loadMe(data.session.access_token);
      setLoading(false);
      return true;
    },
    [loadMe],
  );

  const signOut = useCallback(async () => {
    const supabase = getWebSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    setAccessToken(null);
    setMe(null);
    setSelectedBusinessId(null);
    syncedLangForUser.current = null;
  }, []);

  const activeMembership = useMemo(() => {
    if (!me) {
      return null;
    }
    return (
      me.memberships.find((m) => m.business.id === selectedBusinessId) ?? me.memberships[0] ?? null
    );
  }, [me, selectedBusinessId]);

  const value = useMemo<AuthContextValue>(
    () => ({
      loading,
      accessToken,
      me,
      activeMembership,
      activeBusinessId: activeMembership?.business.id ?? null,
      role: activeMembership?.role ?? null,
      error,
      switchBusiness,
      refreshMe,
      setSessionFromTokens,
      signOut,
    }),
    [
      loading,
      accessToken,
      me,
      activeMembership,
      error,
      switchBusiness,
      refreshMe,
      setSessionFromTokens,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
