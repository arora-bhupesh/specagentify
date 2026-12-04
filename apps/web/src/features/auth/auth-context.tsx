import { DEV_AUTH_USER, type AuthUser, authUserSchema } from '@specagentify/shared';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { webEnv } from '@/config/env';
import { getSupabaseClient } from '@/lib/supabase';

type AuthState = {
  user: AuthUser | null;
  loading: boolean;
  authDisabled: boolean;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const authDisabled = webEnv.VITE_DISABLE_AUTH;
  const [user, setUser] = useState<AuthUser | null>(
    authDisabled ? DEV_AUTH_USER : null,
  );
  const [loading, setLoading] = useState(!authDisabled);

  useEffect(() => {
    if (authDisabled) {
      return;
    }
    const supabase = getSupabaseClient();
    if (!supabase) {
      setLoading(false);
      return;
    }

    void supabase.auth.getSession().then(({ data }) => {
      const sessionUser = data.session?.user;
      if (sessionUser?.email) {
        setUser(
          authUserSchema.parse({
            id: sessionUser.id,
            email: sessionUser.email,
            displayName: sessionUser.user_metadata?.display_name ?? null,
            avatarUrl: sessionUser.user_metadata?.avatar_url ?? null,
          }),
        );
      }
      setLoading(false);
    });

    const { data: subscription } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        if (!session?.user?.email) {
          setUser(null);
          return;
        }
        setUser(
          authUserSchema.parse({
            id: session.user.id,
            email: session.user.email,
            displayName: session.user.user_metadata?.display_name ?? null,
            avatarUrl: session.user.user_metadata?.avatar_url ?? null,
          }),
        );
      },
    );

    return () => {
      subscription.subscription.unsubscribe();
    };
  }, [authDisabled]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      authDisabled,
      signOut: async () => {
        if (authDisabled) {
          setUser(DEV_AUTH_USER);
          return;
        }
        const supabase = getSupabaseClient();
        await supabase?.auth.signOut();
        setUser(null);
      },
    }),
    [user, loading, authDisabled],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
