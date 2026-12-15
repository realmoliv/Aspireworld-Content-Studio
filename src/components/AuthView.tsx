import { useEffect, useState } from 'react';
import { isSupabaseConfigured } from '@/lib/supabase';
import {
  requestPasswordReset,
  signInWithPassword,
  signUpWithPassword,
  updateUserPassword,
} from '@/hooks/useAuth';
import {
  NEUTRAL_PASSWORD_RESET_MESSAGE,
  validateEmailInput,
  validatePasswordPair,
} from '@/lib/auth';

export type AuthViewMode = 'signin' | 'signup' | 'forgot' | 'recovery';

interface AuthViewProps {
  onBypassDemo?: () => void;
  initialMode?: AuthViewMode;
  hasRecoverySession?: boolean;
  recoveryCallbackError?: string | null;
  onRequestPasswordReset?: (email: string) => Promise<{ error: Error | null }>;
  onUpdatePassword?: (newPassword: string) => Promise<{ error: Error | null }>;
  onExitRecovery?: () => void;
}

export function AuthView({
  onBypassDemo,
  initialMode = 'signin',
  hasRecoverySession = false,
  recoveryCallbackError = null,
  onRequestPasswordReset = requestPasswordReset,
  onUpdatePassword = updateUserPassword,
  onExitRecovery,
}: AuthViewProps) {
  const [mode, setMode] = useState<AuthViewMode>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  useEffect(() => {
    setMode(initialMode);
    setErrorMessage('');
    setSuccessMessage('');
  }, [initialMode]);

  const switchMode = (nextMode: AuthViewMode) => {
    setMode(nextMode);
    setErrorMessage('');
    setSuccessMessage('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');
    setLoading(true);

    try {
      if (mode === 'forgot') {
        const emailCheck = validateEmailInput(email);
        if (!emailCheck.ok) {
          setErrorMessage(emailCheck.error);
          return;
        }
        const { error } = await onRequestPasswordReset(emailCheck.email);
        if (error) {
          setErrorMessage(error.message || 'Unable to send password reset email. Please try again.');
        } else {
          setSuccessMessage(NEUTRAL_PASSWORD_RESET_MESSAGE);
        }
      } else if (mode === 'recovery') {
        if (recoveryCallbackError || !hasRecoverySession) {
          setErrorMessage(
            recoveryCallbackError ||
              'Your password reset session is invalid or has expired. Please request a new reset link.'
          );
          return;
        }
        const pairCheck = validatePasswordPair(newPassword, confirmPassword);
        if (!pairCheck.ok) {
          setErrorMessage(pairCheck.error);
          return;
        }
        const { error } = await onUpdatePassword(newPassword);
        if (error) {
          setErrorMessage(error.message || 'Unable to update password. Please try again.');
        } else {
          setNewPassword('');
          setConfirmPassword('');
          setSuccessMessage('Password updated successfully.');
          onExitRecovery?.();
        }
      } else if (mode === 'signup') {
        if (!fullName.trim()) {
          setErrorMessage('Full name is required.');
          return;
        }
        const { error } = await signUpWithPassword(email, password, fullName);
        if (error) {
          setErrorMessage(error.message);
        } else {
          setSuccessMessage('Account created! Please check your email to confirm, or sign in.');
        }
      } else {
        const { error } = await signInWithPassword(email, password);
        if (error) {
          setErrorMessage(error.message);
        }
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'An error occurred during authentication.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="drawer-backdrop" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div 
        style={{
          background: 'var(--surface)',
          border: '1px solid var(--line)',
          borderRadius: '4px',
          width: '100%',
          maxWidth: '28rem',
          padding: 'var(--space-5)',
          boxShadow: '0 20px 40px rgba(0,0,0,0.8)',
        }}
      >
        <div style={{ textAlign: 'center', marginBottom: 'var(--space-4)' }}>
          <img 
            src="/aspire-globe.svg" 
            alt="Aspire World" 
            style={{ width: '3rem', height: '3rem', margin: '0 auto var(--space-2)' }} 
          />
          <h2 style={{ fontFamily: 'Bebas Neue', fontSize: '2rem', letterSpacing: '0.04em', margin: 0 }}>
            ASPIRE WORLD
          </h2>
          <span style={{ font: '600 0.75rem Barlow Condensed', letterSpacing: '0.15em', color: 'var(--grey)' }}>
            {mode === 'forgot'
              ? 'PASSWORD RECOVERY'
              : mode === 'recovery'
                ? 'SET NEW PASSWORD'
                : 'CONTENT STUDIO AUTHENTICATION'}
          </span>
        </div>

        {!isSupabaseConfigured && (
          <div 
            style={{
              background: 'rgba(252, 13, 18, 0.1)',
              border: '1px solid var(--red)',
              padding: 'var(--space-3)',
              borderRadius: '4px',
              marginBottom: 'var(--space-4)',
              fontSize: '0.85rem',
            }}
          >
            <strong style={{ color: 'var(--red)', display: 'block', marginBottom: '0.25rem' }}>
              SUPABASE SETUP REQUIRED
            </strong>
            <p style={{ margin: '0 0 var(--space-2) 0', color: 'var(--grey)' }}>
              To enable database authentication, create a <code>.env</code> file in the project root with your Supabase credentials:
            </p>
            <pre 
              style={{ 
                background: 'var(--surface-2)', 
                padding: 'var(--space-2)', 
                borderRadius: '4px', 
                fontSize: '0.75rem',
                overflowX: 'auto',
                color: '#fff',
                marginBottom: 'var(--space-2)'
              }}
            >
              VITE_SUPABASE_URL=https://...
              <br />
              VITE_SUPABASE_ANON_KEY=eyJ...
            </pre>
            {onBypassDemo && (
              <button 
                type="button"
                onClick={onBypassDemo}
                className="btn btn-secondary"
                style={{ width: '100%', fontSize: '0.8rem', padding: '0.5rem' }}
              >
                Continue in Local / Demo Mode →
              </button>
            )}
          </div>
        )}

        {isSupabaseConfigured && (
          <>
            {(mode === 'signin' || mode === 'signup') && (
              <div style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-4)' }}>
                <button
                  type="button"
                  className={`btn ${mode === 'signin' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => switchMode('signin')}
                >
                  SIGN IN
                </button>
                <button
                  type="button"
                  className={`btn ${mode === 'signup' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => switchMode('signup')}
                >
                  CREATE ACCOUNT
                </button>
              </div>
            )}

            {errorMessage && (
              <div
                role="alert"
                style={{
                  background: 'rgba(252, 13, 18, 0.15)',
                  borderLeft: '3px solid var(--red)',
                  padding: 'var(--space-2)',
                  marginBottom: 'var(--space-3)',
                  fontSize: '0.85rem',
                  color: '#ff8888',
                }}
              >
                {errorMessage}
              </div>
            )}

            {successMessage && (
              <div
                role="status"
                style={{
                  background: 'rgba(40, 167, 69, 0.15)',
                  borderLeft: '3px solid #28a745',
                  padding: 'var(--space-2)',
                  marginBottom: 'var(--space-3)',
                  fontSize: '0.85rem',
                  color: '#85e89d',
                }}
              >
                {successMessage}
              </div>
            )}

            {mode === 'recovery' && (recoveryCallbackError || !hasRecoverySession) ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                <div
                  role="alert"
                  style={{
                    background: 'rgba(252, 13, 18, 0.15)',
                    borderLeft: '3px solid var(--red)',
                    padding: 'var(--space-3)',
                    fontSize: '0.85rem',
                    color: '#ff8888',
                  }}
                >
                  {recoveryCallbackError ||
                    'This password reset link is invalid or has expired. Please request a new reset link.'}
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '0.75rem' }}
                  onClick={() => switchMode('forgot')}
                >
                  REQUEST NEW RESET LINK
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '0.65rem' }}
                  onClick={() => {
                    onExitRecovery?.();
                    switchMode('signin');
                  }}
                >
                  BACK TO SIGN IN
                </button>
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                noValidate
                style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
              >
                {mode === 'forgot' && (
                  <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--grey)', lineHeight: 1.5 }}>
                    Enter your studio email address and we will send a password recovery link if an account exists.
                  </p>
                )}

                {mode === 'signup' && (
                  <label className="field">
                    <span>FULL NAME <b>REQUIRED</b></span>
                    <input
                      type="text"
                      required
                      className="input"
                      placeholder="e.g. Full Name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                    />
                  </label>
                )}

                {(mode === 'signin' || mode === 'signup' || mode === 'forgot') && (
                  <label className="field">
                    <span>EMAIL ADDRESS <b>REQUIRED</b></span>
                    <input
                      type="email"
                      required
                      className="input"
                      placeholder="name@aspireworld.in"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                )}

                {(mode === 'signin' || mode === 'signup') && (
                  <div>
                    <label className="field">
                      <span>PASSWORD <b>REQUIRED</b></span>
                      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                        <input
                          type={showPassword ? 'text' : 'password'}
                          required
                          className="input"
                          style={{ paddingRight: '4.25rem', width: '100%' }}
                          placeholder="••••••••"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          style={{
                            position: 'absolute',
                            right: '0.5rem',
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--grey)',
                            cursor: 'pointer',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            padding: '0.25rem 0.35rem',
                          }}
                        >
                          {showPassword ? 'HIDE' : 'SHOW'}
                        </button>
                      </div>
                    </label>
                    {mode === 'signin' && (
                      <div style={{ textAlign: 'right', marginTop: '0.35rem' }}>
                        <button
                          type="button"
                          onClick={() => switchMode('forgot')}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--grey)',
                            cursor: 'pointer',
                            fontSize: '0.8rem',
                            textDecoration: 'underline',
                            padding: 0,
                          }}
                        >
                          Forgot password?
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {mode === 'recovery' && (
                  <>
                    <label className="field">
                      <span>NEW PASSWORD <b>REQUIRED</b></span>
                      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                        <input
                          type={showNewPassword ? 'text' : 'password'}
                          required
                          className="input"
                          style={{ paddingRight: '4.25rem', width: '100%' }}
                          placeholder="At least 8 characters"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword((prev) => !prev)}
                          aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                          style={{
                            position: 'absolute',
                            right: '0.5rem',
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--grey)',
                            cursor: 'pointer',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            padding: '0.25rem 0.35rem',
                          }}
                        >
                          {showNewPassword ? 'HIDE' : 'SHOW'}
                        </button>
                      </div>
                    </label>

                    <label className="field">
                      <span>CONFIRM NEW PASSWORD <b>REQUIRED</b></span>
                      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                        <input
                          type={showConfirmPassword ? 'text' : 'password'}
                          required
                          className="input"
                          style={{ paddingRight: '4.25rem', width: '100%' }}
                          placeholder="Re-enter new password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword((prev) => !prev)}
                          aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                          style={{
                            position: 'absolute',
                            right: '0.5rem',
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--grey)',
                            cursor: 'pointer',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            padding: '0.25rem 0.35rem',
                          }}
                        >
                          {showConfirmPassword ? 'HIDE' : 'SHOW'}
                        </button>
                      </div>
                    </label>
                  </>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="btn btn-primary"
                  style={{ marginTop: 'var(--space-2)', padding: '0.75rem' }}
                >
                  {loading
                    ? mode === 'forgot'
                      ? 'SENDING RESET LINK...'
                      : mode === 'recovery'
                        ? 'UPDATING PASSWORD...'
                        : 'AUTHENTICATING...'
                    : mode === 'forgot'
                      ? errorMessage
                        ? 'TRY AGAIN'
                        : 'SEND RESET LINK'
                      : mode === 'recovery'
                        ? 'UPDATE PASSWORD'
                        : mode === 'signin'
                          ? 'SIGN IN TO STUDIO'
                          : 'REGISTER ACCOUNT'}
                </button>

                {mode === 'forgot' && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '0.65rem' }}
                    onClick={() => switchMode('signin')}
                  >
                    BACK TO SIGN IN
                  </button>
                )}
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
