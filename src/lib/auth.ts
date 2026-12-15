export type AppRole = 'admin' | 'editor' | 'reviewer';

export type AuthStatus =
  | 'loading'
  | 'demo'
  | 'unauthenticated'
  | 'active'
  | 'pending_approval'
  | 'activation_unknown'
  | 'profile_error'
  | 'unknown_role';

export interface AuthUserLike {
  id?: string | null;
  email?: string | null;
}

export interface AuthProfileLike {
  id?: string | null;
  full_name?: string | null;
  role?: string | null;
  avatar_initials?: string | null;
  avatar_url?: string | null;
  is_active?: boolean | null;
}

export interface ResolveAuthStateInput {
  isSupabaseConfigured: boolean;
  user: AuthUserLike | null | undefined;
  profile: AuthProfileLike | null | undefined;
  profileError?: string | Error | { message?: string } | null;
  loading?: boolean;
}

export interface ResolvedAuthState {
  status: AuthStatus;
  isSupabaseConfigured: boolean;
  isDemoMode: boolean;
  isLoading: boolean;
  isAuthenticated: boolean;
  isActive: boolean;
  isPendingApproval: boolean;
  isActivationUnknown: boolean;
  hasProfileError: boolean;
  isUnknownRole: boolean;
  role: AppRole | null;
  isAdmin: boolean;
  isEditor: boolean;
  isReviewer: boolean;
  canWrite: boolean;
  canComment: boolean;
  canDelete: boolean;
  canAccessStudio: boolean;
  canAccessLeads: boolean;
}

const KNOWN_ROLES: ReadonlySet<AppRole> = new Set(['admin', 'editor', 'reviewer']);

/** Type guard for recognized studio roles. */
export function isKnownRole(role: unknown): role is AppRole {
  return typeof role === 'string' && KNOWN_ROLES.has(role as AppRole);
}

function hasErrorValue(err: ResolveAuthStateInput['profileError']): boolean {
  if (err == null) return false;
  if (typeof err === 'string') return err.trim().length > 0;
  return true;
}

function buildDeniedState(
  status: AuthStatus,
  isSupabaseConfigured: boolean,
  options: {
    isLoading?: boolean;
    isAuthenticated?: boolean;
    isPendingApproval?: boolean;
    isActivationUnknown?: boolean;
    hasProfileError?: boolean;
    isUnknownRole?: boolean;
  } = {}
): ResolvedAuthState {
  return {
    status,
    isSupabaseConfigured,
    isDemoMode: false,
    isLoading: Boolean(options.isLoading),
    isAuthenticated: Boolean(options.isAuthenticated),
    isActive: false,
    isPendingApproval: Boolean(options.isPendingApproval),
    isActivationUnknown: Boolean(options.isActivationUnknown),
    hasProfileError: Boolean(options.hasProfileError),
    isUnknownRole: Boolean(options.isUnknownRole),
    role: null,
    isAdmin: false,
    isEditor: false,
    isReviewer: false,
    canWrite: false,
    canComment: false,
    canDelete: false,
    canAccessStudio: false,
    canAccessLeads: false,
  };
}

/**
 * Pure, fail-closed authorization resolver distinguishing:
 * 1. Demo mode (!isSupabaseConfigured)
 * 2. Active verified profile (profile.is_active === true + known role)
 * 3. Inactive profile (profile.is_active === false -> pending approval)
 * 4. Missing/non-boolean activation flag (typeof profile.is_active !== 'boolean')
 * 5. Profile-fetch failure (profileError present or profile === null for authenticated user)
 */
export function resolveAuthState(input: ResolveAuthStateInput): ResolvedAuthState {
  const { isSupabaseConfigured, user, profile, profileError, loading = false } = input;

  if (!isSupabaseConfigured) {
    return {
      status: 'demo',
      isSupabaseConfigured: false,
      isDemoMode: true,
      isLoading: false,
      isAuthenticated: false,
      isActive: true,
      isPendingApproval: false,
      isActivationUnknown: false,
      hasProfileError: false,
      isUnknownRole: false,
      role: null,
      isAdmin: false,
      isEditor: false,
      isReviewer: false,
      canWrite: true,
      canComment: true,
      canDelete: true,
      canAccessStudio: true,
      canAccessLeads: true,
    };
  }

  const isAuthenticated = Boolean(user);

  if (loading) {
    return buildDeniedState('loading', true, {
      isLoading: true,
      isAuthenticated,
    });
  }

  if (!isAuthenticated) {
    return buildDeniedState('unauthenticated', true, {
      isAuthenticated: false,
    });
  }

  if (hasErrorValue(profileError) || !profile) {
    return buildDeniedState('profile_error', true, {
      isAuthenticated: true,
      hasProfileError: true,
    });
  }

  if (typeof profile.is_active !== 'boolean') {
    return buildDeniedState('activation_unknown', true, {
      isAuthenticated: true,
      isActivationUnknown: true,
    });
  }

  if (profile.is_active === false) {
    return buildDeniedState('pending_approval', true, {
      isAuthenticated: true,
      isPendingApproval: true,
    });
  }

  if (!isKnownRole(profile.role)) {
    return buildDeniedState('unknown_role', true, {
      isAuthenticated: true,
      isUnknownRole: true,
    });
  }

  const role = profile.role;
  const isAdmin = role === 'admin';
  const isEditor = role === 'editor';
  const isReviewer = role === 'reviewer';
  const canWrite = isAdmin || isEditor;

  return {
    status: 'active',
    isSupabaseConfigured: true,
    isDemoMode: false,
    isLoading: false,
    isAuthenticated: true,
    isActive: true,
    isPendingApproval: false,
    isActivationUnknown: false,
    hasProfileError: false,
    isUnknownRole: false,
    role,
    isAdmin,
    isEditor,
    isReviewer,
    canWrite,
    canComment: true,
    canDelete: isAdmin,
    canAccessStudio: true,
    canAccessLeads: canWrite,
  };
}

/** Normalize route pathname and enforce allowlist checks for studio and /leads access. */
export function canAccessRoute(
  authState: Pick<ResolvedAuthState, 'canAccessStudio' | 'canAccessLeads'>,
  pathname: string
): boolean {
  if (!authState.canAccessStudio) {
    return false;
  }

  const cleanPath = (pathname || '/').split('?')[0].split('#')[0].trim().toLowerCase();
  const normalized = cleanPath.length > 1 ? cleanPath.replace(/\/+$/, '') : cleanPath;

  if (normalized === '/leads' || normalized.startsWith('/leads/')) {
    return Boolean(authState.canAccessLeads);
  }

  return true;
}

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_RESET_PATH = '/reset-password';
export const NEUTRAL_PASSWORD_RESET_MESSAGE =
  'If an account exists for that email, a password reset link has been sent.';

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isPasswordRecoveryPath(pathname: string): boolean {
  const cleanPath = (pathname || '/').split('?')[0].split('#')[0].trim().toLowerCase();
  const normalized = cleanPath.length > 1 ? cleanPath.replace(/\/+$/, '') : cleanPath;
  return normalized === PASSWORD_RESET_PATH;
}

export function buildPasswordResetRedirectUrl(origin: string): string {
  const cleanOrigin = (origin || '').trim().replace(/\/+$/, '');
  return cleanOrigin ? `${cleanOrigin}${PASSWORD_RESET_PATH}` : PASSWORD_RESET_PATH;
}

export function validateEmailInput(
  email: string
): { ok: true; email: string } | { ok: false; error: string } {
  const trimmed = (email || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Email address is required.' };
  }
  if (!SIMPLE_EMAIL_REGEX.test(trimmed)) {
    return { ok: false, error: 'Please enter a valid email address.' };
  }
  return { ok: true, email: trimmed };
}

export function validatePasswordPair(
  password: string,
  confirmPassword: string,
  minLength: number = PASSWORD_MIN_LENGTH
): { ok: true } | { ok: false; error: string } {
  if (!password) {
    return { ok: false, error: 'New password is required.' };
  }
  if (password.length < minLength) {
    return {
      ok: false,
      error: `Password must be at least ${minLength} characters long.`,
    };
  }
  if (!confirmPassword) {
    return { ok: false, error: 'Please confirm your new password.' };
  }
  if (password !== confirmPassword) {
    return { ok: false, error: 'Passwords do not match.' };
  }
  return { ok: true };
}

export interface RecoveryCallbackInfo {
  isRecoveryCallback: boolean;
  hasError: boolean;
  errorMessage: string | null;
}

/**
 * Inspect URL search/hash parameters for Supabase recovery callbacks or errors
 * (e.g. expired or invalid recovery links) without exposing raw token values.
 */
export function parseRecoveryCallbackParams(
  search: string = '',
  hash: string = ''
): RecoveryCallbackInfo {
  const cleanSearch = search.startsWith('?') ? search.slice(1) : search;
  const cleanHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const searchParams = new URLSearchParams(cleanSearch);
  const hashParams = new URLSearchParams(cleanHash);

  const errorCode =
    hashParams.get('error_code') || searchParams.get('error_code') || '';
  const error = hashParams.get('error') || searchParams.get('error') || '';
  const errorDescription =
    hashParams.get('error_description') || searchParams.get('error_description') || '';

  const type = hashParams.get('type') || searchParams.get('type') || '';
  const hasCode = Boolean(searchParams.get('code'));
  const isRecoveryCallback = type === 'recovery' || hasCode;

  if (error || errorCode || errorDescription) {
    const normalized = `${errorCode} ${error} ${errorDescription}`.toLowerCase();
    const isExpiredOrInvalid =
      normalized.includes('expired') ||
      normalized.includes('otp_expired') ||
      normalized.includes('invalid') ||
      normalized.includes('access_denied');
    return {
      isRecoveryCallback: true,
      hasError: true,
      errorMessage: isExpiredOrInvalid
        ? 'This password reset link is invalid or has expired. Please request a new reset link.'
        : errorDescription || 'Unable to verify your password reset link. Please request a new one.',
    };
  }

  return {
    isRecoveryCallback,
    hasError: false,
    errorMessage: null,
  };
}
