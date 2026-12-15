import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPasswordResetRedirectUrl,
  canAccessRoute,
  isKnownRole,
  isPasswordRecoveryPath,
  NEUTRAL_PASSWORD_RESET_MESSAGE,
  parseRecoveryCallbackParams,
  resolveAuthState,
  validateEmailInput,
  validatePasswordPair,
} from '../../src/lib/auth.ts';

const SAMPLE_USER = Object.freeze({
  id: 'user-123',
  email: 'member@aspireworld.in',
});

const STUDIO_ROUTES = [
  '/',
  '/calendar',
  '/items/item-1',
  '/board',
  '/references',
  '/templates',
  '/planner',
];

const LEADS_ROUTE_VARIANTS = [
  '/leads',
  '/leads/',
  '/leads/lead-42',
  '/LEADS',
  '/leads?status=New',
  '/leads#pipeline',
  ' /leads/ ',
];

function makeProfile(overrides = {}) {
  return {
    id: 'user-123',
    full_name: 'Test Member',
    role: 'editor',
    avatar_initials: 'TM',
    is_active: true,
    ...overrides,
  };
}

function assertAllDenied(state, expectedFlags = {}) {
  assert.equal(state.isDemoMode, false);
  assert.equal(state.isActive, false);
  assert.equal(state.role, null);
  assert.equal(state.isAdmin, false);
  assert.equal(state.isEditor, false);
  assert.equal(state.isReviewer, false);
  assert.equal(state.canWrite, false);
  assert.equal(state.canComment, false);
  assert.equal(state.canDelete, false);
  assert.equal(state.canAccessStudio, false);
  assert.equal(state.canAccessLeads, false);
  assert.equal(state.isPendingApproval, expectedFlags.isPendingApproval ?? false);
  assert.equal(state.isActivationUnknown, expectedFlags.isActivationUnknown ?? false);
  assert.equal(state.hasProfileError, expectedFlags.hasProfileError ?? false);
  assert.equal(state.isUnknownRole, expectedFlags.isUnknownRole ?? false);
  assert.equal(state.isLoading, expectedFlags.isLoading ?? false);
}

describe('isKnownRole', () => {
  it('accepts exact lowercase studio roles only', () => {
    assert.equal(isKnownRole('admin'), true);
    assert.equal(isKnownRole('editor'), true);
    assert.equal(isKnownRole('reviewer'), true);
  });

  it('rejects unknown, differently cased, or non-string roles', () => {
    for (const candidate of ['', 'ADMIN', 'Editor', 'Reviewer', 'owner', 'guest', null, undefined, 1, {}]) {
      assert.equal(isKnownRole(candidate), false);
    }
  });
});

describe('resolveAuthState — State 1: Demo mode (!isSupabaseConfigured)', () => {
  it('grants full local demo workspace access when Supabase is not configured', () => {
    const state = resolveAuthState({
      isSupabaseConfigured: false,
      user: null,
      profile: null,
    });

    assert.deepEqual(state, {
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
    });
  });

  it('stays in demo mode regardless of loading, user, profile, or error inputs when unconfigured', () => {
    const state = resolveAuthState({
      isSupabaseConfigured: false,
      user: SAMPLE_USER,
      profile: makeProfile({ is_active: false, role: 'reviewer' }),
      profileError: 'ignored in demo mode',
      loading: true,
    });

    assert.equal(state.status, 'demo');
    assert.equal(state.isDemoMode, true);
    assert.equal(state.isLoading, false);
    assert.equal(state.isPendingApproval, false);
    assert.equal(state.hasProfileError, false);
    assert.equal(state.canWrite, true);
    assert.equal(state.canAccessStudio, true);
    assert.equal(state.canAccessLeads, true);
  });
});

describe('resolveAuthState — Loading and Unauthenticated states', () => {
  it('fails closed while loading, even if a stale active admin profile is present', () => {
    const unauthLoading = resolveAuthState({
      isSupabaseConfigured: true,
      user: null,
      profile: null,
      loading: true,
    });
    assert.equal(unauthLoading.status, 'loading');
    assert.equal(unauthLoading.isAuthenticated, false);
    assertAllDenied(unauthLoading, { isLoading: true });

    const authLoading = resolveAuthState({
      isSupabaseConfigured: true,
      user: SAMPLE_USER,
      profile: makeProfile({ role: 'admin', is_active: true }),
      loading: true,
    });
    assert.equal(authLoading.status, 'loading');
    assert.equal(authLoading.isAuthenticated, true);
    assertAllDenied(authLoading, { isLoading: true });
  });

  it('fails closed when user is null or undefined even if a stale profile remains', () => {
    for (const user of [null, undefined]) {
      const state = resolveAuthState({
        isSupabaseConfigured: true,
        user,
        profile: makeProfile({ role: 'admin', is_active: true }),
        loading: false,
      });
      assert.equal(state.status, 'unauthenticated');
      assert.equal(state.isAuthenticated, false);
      assertAllDenied(state);
    }
  });
});

describe('resolveAuthState — State 2: Authenticated user with verified active profile', () => {
  it('grants admin full write, delete, studio, and leads permissions', () => {
    const state = resolveAuthState({
      isSupabaseConfigured: true,
      user: SAMPLE_USER,
      profile: makeProfile({ role: 'admin', is_active: true }),
    });

    assert.equal(state.status, 'active');
    assert.equal(state.isAuthenticated, true);
    assert.equal(state.isActive, true);
    assert.equal(state.role, 'admin');
    assert.equal(state.isAdmin, true);
    assert.equal(state.isEditor, false);
    assert.equal(state.isReviewer, false);
    assert.equal(state.canWrite, true);
    assert.equal(state.canComment, true);
    assert.equal(state.canDelete, true);
    assert.equal(state.canAccessStudio, true);
    assert.equal(state.canAccessLeads, true);
    assert.equal(state.isPendingApproval, false);
    assert.equal(state.isActivationUnknown, false);
    assert.equal(state.hasProfileError, false);
    assert.equal(state.isUnknownRole, false);
  });

  it('grants editor write, comment, studio, and leads permissions without admin delete', () => {
    const state = resolveAuthState({
      isSupabaseConfigured: true,
      user: SAMPLE_USER,
      profile: makeProfile({ role: 'editor', is_active: true }),
    });

    assert.equal(state.status, 'active');
    assert.equal(state.isAuthenticated, true);
    assert.equal(state.isActive, true);
    assert.equal(state.role, 'editor');
    assert.equal(state.isAdmin, false);
    assert.equal(state.isEditor, true);
    assert.equal(state.isReviewer, false);
    assert.equal(state.canWrite, true);
    assert.equal(state.canComment, true);
    assert.equal(state.canDelete, false);
    assert.equal(state.canAccessStudio, true);
    assert.equal(state.canAccessLeads, true);
    assert.equal(state.isPendingApproval, false);
    assert.equal(state.isActivationUnknown, false);
    assert.equal(state.hasProfileError, false);
    assert.equal(state.isUnknownRole, false);
  });

  it('restricts reviewer to read-only studio + comments and denies writes, deletes, and /leads', () => {
    const state = resolveAuthState({
      isSupabaseConfigured: true,
      user: SAMPLE_USER,
      profile: makeProfile({ role: 'reviewer', is_active: true }),
    });

    assert.equal(state.status, 'active');
    assert.equal(state.isAuthenticated, true);
    assert.equal(state.isActive, true);
    assert.equal(state.role, 'reviewer');
    assert.equal(state.isAdmin, false);
    assert.equal(state.isEditor, false);
    assert.equal(state.isReviewer, true);
    assert.equal(state.canWrite, false);
    assert.equal(state.canComment, true);
    assert.equal(state.canDelete, false);
    assert.equal(state.canAccessStudio, true);
    assert.equal(state.canAccessLeads, false);
    assert.equal(state.isPendingApproval, false);
    assert.equal(state.isActivationUnknown, false);
    assert.equal(state.hasProfileError, false);
    assert.equal(state.isUnknownRole, false);
  });

  it('fails closed when active profile has an unknown or missing role', () => {
    for (const badRole of ['superadmin', 'ADMIN', '', null, undefined]) {
      const state = resolveAuthState({
        isSupabaseConfigured: true,
        user: SAMPLE_USER,
        profile: makeProfile({ role: badRole, is_active: true }),
      });

      assert.equal(state.status, 'unknown_role');
      assert.equal(state.isAuthenticated, true);
      assertAllDenied(state, { isUnknownRole: true });
    }
  });
});

describe('resolveAuthState — State 3: Explicit inactive profile (is_active === false)', () => {
  for (const role of ['admin', 'editor', 'reviewer', 'unknown', null]) {
    it(`marks is_active === false as pending_approval with zero permissions (role=${String(role)})`, () => {
      const state = resolveAuthState({
        isSupabaseConfigured: true,
        user: SAMPLE_USER,
        profile: makeProfile({ role, is_active: false }),
      });

      assert.equal(state.status, 'pending_approval');
      assert.equal(state.isAuthenticated, true);
      assertAllDenied(state, { isPendingApproval: true });
    });
  }
});

describe('resolveAuthState — State 4: Missing or non-boolean activation field', () => {
  const missingVariants = [
    { label: 'omitted is_active property', patch: (p) => { const copy = { ...p }; delete copy.is_active; return copy; } },
    { label: 'is_active === undefined', patch: (p) => ({ ...p, is_active: undefined }) },
    { label: 'is_active === null', patch: (p) => ({ ...p, is_active: null }) },
    { label: 'is_active === "true" (string)', patch: (p) => ({ ...p, is_active: 'true' }) },
    { label: 'is_active === 1 (number)', patch: (p) => ({ ...p, is_active: 1 }) },
  ];

  for (const variant of missingVariants) {
    for (const role of ['admin', 'editor', 'reviewer', 'unknown']) {
      it(`denies all permissions and avoids pending-approval screen for ${variant.label} (role=${role})`, () => {
        const profile = variant.patch(makeProfile({ role }));
        const state = resolveAuthState({
          isSupabaseConfigured: true,
          user: SAMPLE_USER,
          profile,
        });

        assert.equal(state.status, 'activation_unknown');
        assert.equal(state.isAuthenticated, true);
        assert.equal(state.isPendingApproval, false);
        assert.equal(state.isAdmin, false);
        assert.equal(state.isEditor, false);
        assert.equal(state.isReviewer, false);
        assert.equal(state.canWrite, false);
        assertAllDenied(state, { isActivationUnknown: true });
      });
    }
  }
});

describe('resolveAuthState — State 5: Profile-fetch error / profile === null', () => {
  it('fails closed with hasProfileError when profile is null or undefined', () => {
    for (const missingProfile of [null, undefined]) {
      const state = resolveAuthState({
        isSupabaseConfigured: true,
        user: SAMPLE_USER,
        profile: missingProfile,
        profileError: null,
      });

      assert.equal(state.status, 'profile_error');
      assert.equal(state.isAuthenticated, true);
      assertAllDenied(state, { hasProfileError: true });
    }
  });

  it('fails closed and surfaces hasProfileError for string, Error, and object profileError values even if profile is populated', () => {
    const errors = [
      'Failed to fetch user profile',
      new Error('Database connection error'),
      { message: 'JWT expired' },
      {},
    ];

    for (const profileError of errors) {
      const state = resolveAuthState({
        isSupabaseConfigured: true,
        user: SAMPLE_USER,
        profile: makeProfile({ role: 'admin', is_active: true }),
        profileError,
      });

      assert.equal(state.status, 'profile_error');
      assert.equal(state.isAuthenticated, true);
      assertAllDenied(state, { hasProfileError: true });
    }
  });

  it('ignores blank whitespace profileError only when a valid active profile exists, still failing closed when profile is null', () => {
    const validWithBlankErr = resolveAuthState({
      isSupabaseConfigured: true,
      user: SAMPLE_USER,
      profile: makeProfile({ role: 'admin', is_active: true }),
      profileError: '   ',
    });
    assert.equal(validWithBlankErr.status, 'active');
    assert.equal(validWithBlankErr.hasProfileError, false);
    assert.equal(validWithBlankErr.isAdmin, true);

    const nullWithBlankErr = resolveAuthState({
      isSupabaseConfigured: true,
      user: SAMPLE_USER,
      profile: null,
      profileError: '   ',
    });
    assert.equal(nullWithBlankErr.status, 'profile_error');
    assertAllDenied(nullWithBlankErr, { hasProfileError: true });
  });
});

describe('canAccessRoute and write/leads gating matrix across every state/role combination', () => {
  const matrix = [
    {
      name: 'demo mode',
      state: resolveAuthState({ isSupabaseConfigured: false, user: null, profile: null }),
      expectStudio: true,
      expectLeads: true,
      expectWrite: true,
      expectComment: true,
      expectDelete: true,
    },
    {
      name: 'active admin',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'admin', is_active: true }) }),
      expectStudio: true,
      expectLeads: true,
      expectWrite: true,
      expectComment: true,
      expectDelete: true,
    },
    {
      name: 'active editor',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'editor', is_active: true }) }),
      expectStudio: true,
      expectLeads: true,
      expectWrite: true,
      expectComment: true,
      expectDelete: false,
    },
    {
      name: 'active reviewer',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'reviewer', is_active: true }) }),
      expectStudio: true,
      expectLeads: false,
      expectWrite: false,
      expectComment: true,
      expectDelete: false,
    },
    {
      name: 'active unknown role',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'contractor', is_active: true }) }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'inactive admin (pending_approval)',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'admin', is_active: false }) }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'inactive editor (pending_approval)',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'editor', is_active: false }) }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'inactive reviewer (pending_approval)',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'reviewer', is_active: false }) }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'missing is_active admin (activation_unknown)',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: { id: 'user-123', role: 'admin' } }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'null is_active editor (activation_unknown)',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'editor', is_active: null }) }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'null is_active reviewer (activation_unknown)',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'reviewer', is_active: null }) }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'profile === null (profile_error)',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: null }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'profile fetch error (profile_error)',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'admin', is_active: true }), profileError: 'RPC failed' }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'unauthenticated',
      state: resolveAuthState({ isSupabaseConfigured: true, user: null, profile: null }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
    {
      name: 'loading',
      state: resolveAuthState({ isSupabaseConfigured: true, user: SAMPLE_USER, profile: makeProfile({ role: 'admin', is_active: true }), loading: true }),
      expectStudio: false,
      expectLeads: false,
      expectWrite: false,
      expectComment: false,
      expectDelete: false,
    },
  ];

  for (const row of matrix) {
    it(`enforces studio, /leads, write, comment, and delete permissions for ${row.name}`, () => {
      assert.equal(row.state.canAccessStudio, row.expectStudio);
      assert.equal(row.state.canAccessLeads, row.expectLeads);
      assert.equal(row.state.canWrite, row.expectWrite);
      assert.equal(row.state.canComment, row.expectComment);
      assert.equal(row.state.canDelete, row.expectDelete);

      for (const route of STUDIO_ROUTES) {
        assert.equal(
          canAccessRoute(row.state, route),
          row.expectStudio,
          `${row.name} access to ${route}`
        );
      }

      for (const leadsRoute of LEADS_ROUTE_VARIANTS) {
        assert.equal(
          canAccessRoute(row.state, leadsRoute),
          row.expectLeads,
          `${row.name} access to ${leadsRoute}`
        );
      }
    });
  }

  it('does not misclassify non-/leads routes sharing the prefix such as /leads-archive', () => {
    const reviewer = resolveAuthState({
      isSupabaseConfigured: true,
      user: SAMPLE_USER,
      profile: makeProfile({ role: 'reviewer', is_active: true }),
    });
    assert.equal(canAccessRoute(reviewer, '/leads'), false);
    assert.equal(canAccessRoute(reviewer, '/leads/123'), false);
    assert.equal(canAccessRoute(reviewer, '/leads-archive'), true);
  });
});

describe('resolveAuthState — Purity', () => {
  it('does not mutate frozen user or profile inputs', () => {
    const frozenProfile = Object.freeze(makeProfile({ role: 'admin', is_active: true }));
    const state = resolveAuthState({
      isSupabaseConfigured: true,
      user: SAMPLE_USER,
      profile: frozenProfile,
    });
    assert.equal(state.status, 'active');
    assert.equal(state.isAdmin, true);
  });
});

describe('AUTH-RECOVERY.1 — Pure validation & callback parsing', () => {
  it('builds /reset-password redirect URL and recognizes recovery path', () => {
    assert.equal(
      buildPasswordResetRedirectUrl('https://studio.aspireworld.in/'),
      'https://studio.aspireworld.in/reset-password'
    );
    assert.equal(isPasswordRecoveryPath('/reset-password'), true);
    assert.equal(isPasswordRecoveryPath('/reset-password/'), true);
    assert.equal(isPasswordRecoveryPath('/calendar'), false);
  });

  it('validates email and password confirmation rules', () => {
    assert.equal(validateEmailInput('').ok, false);
    assert.equal(validateEmailInput('not-an-email').ok, false);
    assert.deepEqual(validateEmailInput('  user@aspireworld.in  '), {
      ok: true,
      email: 'user@aspireworld.in',
    });

    assert.equal(validatePasswordPair('short', 'short').ok, false);
    assert.equal(validatePasswordPair('ValidPass1!', 'Different1!').ok, false);
    assert.equal(validatePasswordPair('ValidPass1!', 'ValidPass1!').ok, true);
  });

  it('parses expired/invalid recovery callback params without exposing tokens', () => {
    const expired = parseRecoveryCallbackParams(
      '',
      '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'
    );
    assert.equal(expired.isRecoveryCallback, true);
    assert.equal(expired.hasError, true);
    assert.match(expired.errorMessage || '', /invalid or has expired/i);

    const ok = parseRecoveryCallbackParams('', '#access_token=secret-tok&type=recovery');
    assert.equal(ok.isRecoveryCallback, true);
    assert.equal(ok.hasError, false);
    assert.equal(ok.errorMessage, null);
    assert.equal(JSON.stringify(ok).includes('secret-tok'), false);
  });

  it('keeps neutral success message non-disclosing', () => {
    assert.match(NEUTRAL_PASSWORD_RESET_MESSAGE, /if an account exists/i);
  });
});
