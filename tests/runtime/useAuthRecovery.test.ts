import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import React from 'react';

type AuthChangeCallback = (event: string, session: any) => void | Promise<void>;

let authListeners: AuthChangeCallback[] = [];
const resetPasswordForEmailMock = vi.fn();
const updateUserMock = vi.fn();
const signOutMock = vi.fn();
const getSessionMock = vi.fn();
const profileSingleMock = vi.fn();

vi.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      signInWithPassword: vi.fn(),
      signUp: vi.fn(),
      resetPasswordForEmail: (...args: any[]) => resetPasswordForEmailMock(...args),
      updateUser: (...args: any[]) => updateUserMock(...args),
      signOut: (...args: any[]) => signOutMock(...args),
      getSession: (...args: any[]) => getSessionMock(...args),
      onAuthStateChange: (cb: AuthChangeCallback) => {
        authListeners.push(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                authListeners = authListeners.filter((x) => x !== cb);
              },
            },
          },
        };
      },
    },
    channel: () => ({
      on: function () {
        return this;
      },
      subscribe: function () {
        return this;
      },
      track: async () => 'ok',
      untrack: async () => 'ok',
      presenceState: () => ({}),
    }),
    removeChannel: vi.fn(),
    from: () => ({
      select: () => ({
        eq: () => ({
          single: () => profileSingleMock(),
          order: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }),
        }),
        order: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }),
      }),
    }),
  },
}));

import App from '@/App';
import { AuthView } from '@/components/AuthView';
import { useAuth } from '@/hooks/useAuth';
import { NEUTRAL_PASSWORD_RESET_MESSAGE } from '@/lib/auth';

describe('AUTH-RECOVERY.1 — Password recovery UI and hook', () => {
  beforeEach(() => {
    authListeners = [];
    resetPasswordForEmailMock.mockReset();
    updateUserMock.mockReset();
    signOutMock.mockReset();
    getSessionMock.mockReset();
    profileSingleMock.mockReset();

    getSessionMock.mockResolvedValue({ data: { session: null } });
    signOutMock.mockResolvedValue({ error: null });
    profileSingleMock.mockResolvedValue({
      data: {
        id: 'user-1',
        full_name: 'Editor User',
        role: 'editor',
        avatar_initials: 'EU',
        is_active: true,
      },
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('1-5: shows right-aligned Forgot password link, prefills email, validates, submits resetPasswordForEmail with neutral message, and handles loading/error/retry', async () => {
    let resolveReset!: (val: any) => void;
    resetPasswordForEmailMock
      .mockResolvedValueOnce({ error: { message: 'Network timeout' } })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReset = resolve;
          })
      );

    render(React.createElement(AuthView));

    const emailInput = screen.getByPlaceholderText('name@aspireworld.in') as HTMLInputElement;
    fireEvent.change(emailInput, { target: { value: 'editor@aspireworld.in' } });

    const forgotBtn = screen.getByRole('button', { name: /forgot password\?/i });
    expect((forgotBtn.parentElement as HTMLElement).style.textAlign).toBe('right');
    fireEvent.click(forgotBtn);

    // Prefilled email on recovery request screen
    const recoveryEmail = screen.getByPlaceholderText('name@aspireworld.in') as HTMLInputElement;
    expect(recoveryEmail.value).toBe('editor@aspireworld.in');

    // Invalid email validation prevents calling resetPasswordForEmail
    fireEvent.change(recoveryEmail, { target: { value: 'invalid-email' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));
    expect(screen.getByRole('alert').textContent).toMatch(/valid email/i);
    expect(resetPasswordForEmailMock).not.toHaveBeenCalled();

    // Error & retry state (button shows TRY AGAIN while error is displayed)
    fireEvent.change(recoveryEmail, { target: { value: 'editor@aspireworld.in' } });
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Network timeout'));
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();

    // Retry shows loading, then neutral non-disclosing success message
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.getByRole('button', { name: /sending reset link/i }).hasAttribute('disabled')).toBe(true);

    await act(async () => {
      resolveReset({ error: null });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(NEUTRAL_PASSWORD_RESET_MESSAGE)
    );
    expect(resetPasswordForEmailMock).toHaveBeenLastCalledWith('editor@aspireworld.in', {
      redirectTo: `${window.location.origin}/reset-password`,
    });
  });

  it('6 & 13: tracks PASSWORD_RECOVERY in useAuth and preserves fail-closed activation/role rules', async () => {
    const { result } = renderHook(() => useAuth());

    await act(async () => {
      await authListeners[0]?.('PASSWORD_RECOVERY', {
        user: { id: 'user-1', email: 'editor@aspireworld.in' },
      });
    });

    await waitFor(() => expect(result.current.isPasswordRecovery).toBe(true));
    expect(result.current.canAccessStudio).toBe(true);
    expect(result.current.role).toBe('editor');

    // Inactive profile remains fail-closed even after recovery
    profileSingleMock.mockResolvedValueOnce({
      data: {
        id: 'user-2',
        full_name: 'Pending User',
        role: 'editor',
        avatar_initials: 'PU',
        is_active: false,
      },
      error: null,
    });

    await act(async () => {
      await authListeners[0]?.('PASSWORD_RECOVERY', {
        user: { id: 'user-2', email: 'pending@aspireworld.in' },
      });
    });

    await waitFor(() => expect(result.current.isPendingApproval).toBe(true));
    expect(result.current.canAccessStudio).toBe(false);

    await act(async () => {
      await result.current.signOut();
    });
    expect(result.current.isPasswordRecovery).toBe(false);
  });

  it('7-8: handles expired or missing recovery sessions safely with reset-request CTA', () => {
    render(
      React.createElement(AuthView, {
        initialMode: 'recovery',
        hasRecoverySession: false,
        recoveryCallbackError: 'This password reset link is invalid or has expired. Please request a new reset link.',
      })
    );

    expect(screen.getByRole('alert').textContent).toMatch(/invalid or has expired/i);
    fireEvent.click(screen.getByRole('button', { name: /request new reset link/i }));
    expect(screen.getByRole('button', { name: /send reset link/i })).toBeTruthy();
  });

  it('9-12: validates new/confirm passwords, toggles visibility, calls updateUser, handles errors, and exits recovery without logging passwords', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onExitRecovery = vi.fn();

    updateUserMock
      .mockResolvedValueOnce({ error: { message: 'Weak password rejected' } })
      .mockResolvedValueOnce({ error: null });

    render(
      React.createElement(AuthView, {
        initialMode: 'recovery',
        hasRecoverySession: true,
        onUpdatePassword: async (pw: string) => updateUserMock({ password: pw }),
        onExitRecovery,
      })
    );

    const newPwInput = screen.getByPlaceholderText('At least 8 characters') as HTMLInputElement;
    const confirmPwInput = screen.getByPlaceholderText('Re-enter new password') as HTMLInputElement;

    // Show/hide password toggles
    expect(newPwInput.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: /show new password/i }));
    expect(newPwInput.type).toBe('text');

    expect(confirmPwInput.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: /show confirm password/i }));
    expect(confirmPwInput.type).toBe('text');

    // Length validation
    fireEvent.change(newPwInput, { target: { value: 'short' } });
    fireEvent.change(confirmPwInput, { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(screen.getByRole('alert').textContent).toMatch(/at least 8 characters/i);
    expect(updateUserMock).not.toHaveBeenCalled();

    // Mismatch validation
    fireEvent.change(newPwInput, { target: { value: 'StrongPass123!' } });
    fireEvent.change(confirmPwInput, { target: { value: 'DifferentPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(screen.getByRole('alert').textContent).toMatch(/do not match/i);
    expect(updateUserMock).not.toHaveBeenCalled();

    // Server error surfaced safely
    fireEvent.change(confirmPwInput, { target: { value: 'StrongPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Weak password rejected')
    );
    expect(onExitRecovery).not.toHaveBeenCalled();

    // Successful update clears inputs and calls onExitRecovery
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    await waitFor(() => expect(onExitRecovery).toHaveBeenCalledTimes(1));
    expect(updateUserMock).toHaveBeenLastCalledWith({ password: 'StrongPass123!' });
    expect(newPwInput.value).toBe('');
    expect(confirmPwInput.value).toBe('');

    const allLogs = [...consoleSpy.mock.calls, ...consoleErrSpy.mock.calls].flat().join(' ');
    expect(allLogs).not.toContain('StrongPass123!');
    consoleSpy.mockRestore();
    consoleErrSpy.mockRestore();
  });

  it('App transitions cleanly from loading to AuthView without hook-order crash, and handles PASSWORD_RECOVERY', async () => {
    render(React.createElement(App));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /sign in to studio/i })).toBeTruthy()
    );
    expect(screen.getByRole('button', { name: /forgot password\?/i })).toBeTruthy();

    await act(async () => {
      await authListeners[0]?.('PASSWORD_RECOVERY', {
        user: { id: 'user-1', email: 'editor@aspireworld.in' },
      });
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /update password/i })).toBeTruthy()
    );
  });
});
