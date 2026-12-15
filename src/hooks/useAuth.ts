import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import type { Database } from '@/lib/database.types';
import {
  resolveAuthState,
  canAccessRoute,
  isKnownRole,
  buildPasswordResetRedirectUrl,
  validateEmailInput,
  type AppRole,
  type AuthStatus,
  type AuthUserLike,
  type AuthProfileLike,
  type ResolveAuthStateInput,
  type ResolvedAuthState,
} from '@/lib/auth';

export { resolveAuthState, canAccessRoute, isKnownRole };
export type {
  AppRole,
  AuthStatus,
  AuthUserLike,
  AuthProfileLike,
  ResolveAuthStateInput,
  ResolvedAuthState,
};

type Profile = Database['public']['Tables']['profiles']['Row'];

export async function signInWithPassword(email: string, password: string) {
  if (!isSupabaseConfigured) {
    return {
      error: new Error(
        'Supabase is not configured yet. Please add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.'
      ),
    };
  }
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  return { error };
}

export async function signUpWithPassword(email: string, password: string, fullName: string) {
  if (!isSupabaseConfigured) {
    return {
      error: new Error(
        'Supabase is not configured yet. Please add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.'
      ),
    };
  }
  const { error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName } },
  });
  return { error };
}

export async function requestPasswordReset(email: string, redirectTo?: string) {
  if (!isSupabaseConfigured) {
    return {
      error: new Error(
        'Supabase is not configured yet. Please add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.'
      ),
    };
  }
  const emailCheck = validateEmailInput(email);
  if (!emailCheck.ok) {
    return { error: new Error(emailCheck.error) };
  }
  const targetRedirect =
    redirectTo ||
    (typeof window !== 'undefined'
      ? buildPasswordResetRedirectUrl(window.location.origin)
      : '/reset-password');
  const { error } = await supabase.auth.resetPasswordForEmail(emailCheck.email, {
    redirectTo: targetRedirect,
  });
  return { error };
}

export async function updateUserPassword(newPassword: string) {
  if (!isSupabaseConfigured) {
    return {
      error: new Error(
        'Supabase is not configured yet. Please add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.'
      ),
    };
  }
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  return { error };
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(null);
  const resolvedForUserIdRef = useRef<string | null>(null);

  const fetchProfile = useCallback(async (userId: string, showLoading = true) => {
    const seq = ++requestSeqRef.current;
    if (mountedRef.current && showLoading) {
      setLoading(true);
      setProfileError(null);
    }

    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();

      if (!mountedRef.current || seq !== requestSeqRef.current || activeUserIdRef.current !== userId) {
        return;
      }

      resolvedForUserIdRef.current = userId;

      if (error) {
        console.error('Error fetching user profile:', error);
        setProfile(null);
        setProfileError(error.message || 'Unable to verify user profile.');
      } else if (!data) {
        setProfile(null);
        setProfileError('User profile record was not found.');
      } else {
        setProfile(data);
        setProfileError(null);
      }
    } catch (err: any) {
      if (!mountedRef.current || seq !== requestSeqRef.current || activeUserIdRef.current !== userId) {
        return;
      }
      resolvedForUserIdRef.current = userId;
      console.error('Unexpected error fetching user profile:', err);
      setProfile(null);
      setProfileError(err?.message || 'Unexpected error verifying user profile.');
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    activeUserIdRef.current = null;
    resolvedForUserIdRef.current = null;

    if (!isSupabaseConfigured) {
      setLoading(false);
      return () => {
        mountedRef.current = false;
      };
    }

    let authEventReceived = false;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      authEventReceived = true;
      if (!mountedRef.current) return;

      const nextUser = session?.user ?? null;
      const prevUserId = activeUserIdRef.current;
      const nextUserId = nextUser?.id ?? null;

      if (!nextUser || !nextUserId) {
        requestSeqRef.current += 1;
        activeUserIdRef.current = null;
        resolvedForUserIdRef.current = null;
        setIsPasswordRecovery(false);
        setUser(null);
        setProfile(null);
        setProfileError(null);
        setLoading(false);
        return;
      }

      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      } else if (event === 'SIGNED_OUT') {
        setIsPasswordRecovery(false);
      }

      if (event === 'INITIAL_SESSION' && prevUserId === nextUserId) {
        return;
      }

      const isSameUser = prevUserId === nextUserId;
      const alreadyResolved = resolvedForUserIdRef.current === nextUserId;

      activeUserIdRef.current = nextUserId;
      setUser(nextUser);

      if (!isSameUser) {
        resolvedForUserIdRef.current = null;
        setProfile(null);
        setProfileError(null);
        setLoading(true);
      }

      await fetchProfile(nextUserId, !alreadyResolved);
    });

    supabase.auth
      .getSession()
      .then(async ({ data: { session } }) => {
        if (!mountedRef.current || authEventReceived) return;

        const nextUser = session?.user ?? null;
        const nextUserId = nextUser?.id ?? null;

        if (!nextUser || !nextUserId) {
          activeUserIdRef.current = null;
          resolvedForUserIdRef.current = null;
          setUser(null);
          setProfile(null);
          setProfileError(null);
          setLoading(false);
          return;
        }

        if (activeUserIdRef.current !== nextUserId) {
          activeUserIdRef.current = nextUserId;
          resolvedForUserIdRef.current = null;
          setUser(nextUser);
          setProfile(null);
          setProfileError(null);
          setLoading(true);
          await fetchProfile(nextUserId, true);
        }
      })
      .catch(() => {
        if (!mountedRef.current || authEventReceived) return;
        activeUserIdRef.current = null;
        resolvedForUserIdRef.current = null;
        setUser(null);
        setProfile(null);
        setProfileError(null);
        setLoading(false);
      });

    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      activeUserIdRef.current = null;
      resolvedForUserIdRef.current = null;
      subscription.unsubscribe();
    };
  }, [fetchProfile]);

  const refreshProfile = useCallback(async () => {
    const userId = activeUserIdRef.current;
    if (!isSupabaseConfigured || !userId) return;
    await fetchProfile(userId, true);
  }, [fetchProfile]);

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(false);
  }, []);

  const handleUpdateUserPassword = useCallback(async (newPassword: string) => {
    const res = await updateUserPassword(newPassword);
    if (!res.error && mountedRef.current) {
      setIsPasswordRecovery(false);
    }
    return res;
  }, []);

  async function signOut() {
    requestSeqRef.current += 1;
    activeUserIdRef.current = null;
    resolvedForUserIdRef.current = null;
    setIsPasswordRecovery(false);
    if (isSupabaseConfigured) {
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.error('Error signing out:', error);
      }
    }
    setUser(null);
    setProfile(null);
    setProfileError(null);
    setLoading(false);
  }

  const authState = resolveAuthState({
    isSupabaseConfigured,
    user,
    profile,
    profileError,
    loading,
  });

  return {
    user,
    profile,
    profileError,
    loading,
    isPasswordRecovery,
    clearPasswordRecovery,
    refreshProfile,
    signIn: signInWithPassword,
    signUp: signUpWithPassword,
    requestPasswordReset,
    updateUserPassword: handleUpdateUserPassword,
    signOut,
    ...authState,
  };
}
