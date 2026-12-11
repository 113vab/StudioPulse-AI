import React, { useState } from 'react';
import { ApiClientError, authApi } from '../../lib/apiClient';
import { usePlatform } from '../../context/PlatformContext';
import { StudioPulseLogo } from '../common/StudioPulseLogo';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Sparkles,
  UserPlus
} from 'lucide-react';

export type AuthMode =
  | 'landing'
  | 'login'
  | 'register'
  | 'verify-email'
  | 'forgot-password'
  | 'reset-password';

interface AuthPortalViewProps {
  initialMode?: AuthMode;
  onAuthenticated?: () => void;
  onExploreDemo?: () => void;
}

export const AuthPortalView: React.FC<AuthPortalViewProps> = ({
  initialMode = 'landing',
  onAuthenticated,
  onExploreDemo
}) => {
  const { login, register, authBackendAvailable, sessionExpiredBanner, clearSessionExpiredBanner } =
    usePlatform();

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const resetMessages = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    clearSessionExpiredBanner();
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    setIsSubmitting(true);
    try {
      await login(email, password);
      onAuthenticated?.();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Unable to sign in right now. Verify connection and try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    setIsSubmitting(true);
    try {
      const res = await register({ email, password, displayName });
      if (res.verificationRequired) {
        setSuccessMsg(
          'Account and personal workspace created. Check your inbox (or dev email outbox) for your verification token.'
        );
        setMode('verify-email');
      } else {
        setSuccessMsg('Registration succeeded. You may now sign in.');
        setMode('login');
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to register account.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifyRequest = async () => {
    resetMessages();
    setIsSubmitting(true);
    try {
      const res = await authApi.requestVerification(email || undefined);
      setSuccessMsg(res.message);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Failed to request verification email.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifyConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    setIsSubmitting(true);
    try {
      await authApi.confirmVerification(token);
      setSuccessMsg('Email verified successfully. You can sign in and accept shared workspace invites.');
      setToken('');
      setMode('login');
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Verification failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    setIsSubmitting(true);
    try {
      const res = await authApi.requestPasswordReset(email);
      setSuccessMsg(res.message);
      setMode('reset-password');
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Password reset request failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    setIsSubmitting(true);
    try {
      const res = await authApi.confirmPasswordReset({ token, newPassword });
      setSuccessMsg(
        `Password updated cleanly (${res.sessionsRevoked} prior session(s) revoked). Please sign in.`
      );
      setToken('');
      setNewPassword('');
      setMode('login');
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Password reset failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070707] text-[#F5F1E8] flex flex-col justify-between p-6 sm:p-10 font-sans">
      {/* Top Bar */}
      <header className="max-w-6xl w-full mx-auto flex flex-wrap items-center justify-between gap-4 border-b border-[#292929] pb-5">
        <StudioPulseLogo size="lg" showSubtitle={true} />
        <div className="flex items-center gap-3 text-xs">
          <button
            type="button"
            onClick={() => {
              resetMessages();
              setMode('login');
            }}
            className={`px-4 py-2 rounded-lg border transition font-semibold ${
              mode === 'login'
                ? 'bg-[#181412] border-[#C8A45D] text-[#E1C27A]'
                : 'bg-[#111111] border-[#292929] text-[#A7A29A] hover:text-[#F5F1E8]'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              resetMessages();
              setMode('register');
            }}
            className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold transition"
          >
            Create Account
          </button>
          {onExploreDemo && (
            <button
              type="button"
              onClick={onExploreDemo}
              className="px-4 py-2 rounded-lg border border-[#292929] bg-[#0D0D0D] hover:border-[#C8A45D]/50 text-[#A7A29A] hover:text-[#F5F1E8] transition font-mono"
            >
              P.1203 Benchmark Preview →
            </button>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 py-10 items-start">
        {/* Left Editorial Narrative */}
        <section className="lg:col-span-7 space-y-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#161616] border border-[#292929] text-[10px] font-mono uppercase tracking-widest text-[#C8A45D]">
            <Sparkles className="w-3 h-3" />
            <span>From Anomaly to Action — Autonomously</span>
          </div>

          <h1 className="text-4xl sm:text-5xl font-display font-bold leading-tight text-[#F5F1E8]">
            StudioPulse doesn&apos;t just show what&apos;s wrong.{' '}
            <span className="text-[#C8A45D]">It investigates why.</span>
          </h1>

          <p className="text-sm sm:text-base text-[#A7A29A] leading-relaxed max-w-2xl">
            Universal Data &amp; Video Intelligence Platform with tenant-isolated personal and
            shared team workspaces, real statistical &amp; predictive analytics, ITU-T P.1203 media QoE,
            and evidence-grounded AI investigations.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
            <div className="p-4 rounded-xl bg-[#111111] border border-[#292929] space-y-1.5">
              <span className="text-[10px] font-mono text-[#C8A45D] uppercase">
                Data Intelligence
              </span>
              <p className="text-xs text-[#F5F1E8] font-semibold">CSV, XLSX, JSON &amp; Parquet</p>
              <p className="text-[11px] text-[#A7A29A]">
                Inferential tests, multiple regression, clustering &amp; forecasting.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[#111111] border border-[#292929] space-y-1.5">
              <span className="text-[10px] font-mono text-[#3FAF7A] uppercase">
                Video &amp; QoE
              </span>
              <p className="text-xs text-[#F5F1E8] font-semibold">ITU-T P.1203 &amp; Transcripts</p>
              <p className="text-[11px] text-[#A7A29A]">
                Scene boundaries, keyframes, telemetry &amp; official MOS provenance.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[#111111] border border-[#292929] space-y-1.5">
              <span className="text-[10px] font-mono text-[#E1C27A] uppercase">
                Tenant Security
              </span>
              <p className="text-xs text-[#F5F1E8] font-semibold">PostgreSQL RLS + RBAC</p>
              <p className="text-[11px] text-[#A7A29A]">
                HttpOnly cookie sessions, CSRF protection &amp; immutable audit logs.
              </p>
            </div>
          </div>

          {!authBackendAvailable && (
            <div className="p-4 rounded-xl bg-[#351416]/70 border border-[#9E2F2F] text-xs text-[#F5F1E8] flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 text-[#C84A4A] shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">PostgreSQL Authentication Backend Unavailable</p>
                <p className="text-[#A7A29A] mt-0.5">
                  Configure <code>DATABASE_URL</code> and run PostgreSQL migrations v1–v8 for
                  multi-tenant sign-in, or use P.1203 Benchmark Preview for local read-only demo views.
                </p>
              </div>
            </div>
          )}
        </section>

        {/* Right Auth Panel */}
        <section className="lg:col-span-5 surface-card p-6 sm:p-7 space-y-5 shadow-2xl">
          <div className="flex flex-wrap gap-1.5 border-b border-[#292929] pb-4 text-[11px] font-mono">
            {(
              [
                ['login', 'Sign In'],
                ['register', 'Sign Up'],
                ['verify-email', 'Verify'],
                ['forgot-password', 'Recover']
              ] as const
            ).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  resetMessages();
                  setMode(tab);
                }}
                className={`px-3 py-1.5 rounded-lg border transition ${
                  mode === tab || (mode === 'landing' && tab === 'login') || (mode === 'reset-password' && tab === 'forgot-password')
                    ? 'bg-[#181412] border-[#C8A45D] text-[#E1C27A] font-semibold'
                    : 'bg-[#0D0D0D] border-[#292929] text-[#A7A29A] hover:text-[#F5F1E8]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {sessionExpiredBanner && (
            <div className="p-3 rounded-lg bg-[#351416]/70 border border-[#C84A4A]/50 text-xs text-[#F5F1E8] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[#C84A4A] shrink-0 mt-0.5" />
              <span>{sessionExpiredBanner}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-[#351416] border border-[#C84A4A] text-xs text-[#F5F1E8] flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-[#C84A4A] shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-lg bg-[#11261C] border border-[#3FAF7A]/60 text-xs text-[#F5F1E8] flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#3FAF7A] shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {(mode === 'landing' || mode === 'login') && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <h2 className="text-lg font-display font-bold text-[#F5F1E8]">
                  Sign in to StudioPulse
                </h2>
                <p className="text-xs text-[#A7A29A] mt-0.5">
                  Authenticated via HttpOnly PostgreSQL server session cookies.
                </p>
              </div>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Email Address</span>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#6F6A63] absolute left-3 top-2.5" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="analyst@company.com"
                    className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg pl-9 pr-3 py-2 text-xs text-[#F5F1E8] outline-none"
                  />
                </div>
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Password</span>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#6F6A63] absolute left-3 top-2.5" />
                  <input
                    type="password"
                    required
                    minLength={12}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 12 characters"
                    className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg pl-9 pr-3 py-2 text-xs text-[#F5F1E8] outline-none"
                  />
                </div>
              </label>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs flex items-center justify-center gap-2 transition"
              >
                <span>{isSubmitting ? 'Signing in...' : 'Sign In'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>

              <div className="flex items-center justify-between text-[11px] text-[#A7A29A] pt-1">
                <button
                  type="button"
                  onClick={() => {
                    resetMessages();
                    setMode('forgot-password');
                  }}
                  className="hover:text-[#C8A45D] transition"
                >
                  Forgot password?
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetMessages();
                    setMode('register');
                  }}
                  className="hover:text-[#C8A45D] transition"
                >
                  Need an account? Sign up
                </button>
              </div>
            </form>
          )}

          {mode === 'register' && (
            <form onSubmit={handleRegister} className="space-y-4">
              <div>
                <h2 className="text-lg font-display font-bold text-[#F5F1E8]">
                  Create StudioPulse Account
                </h2>
                <p className="text-xs text-[#A7A29A] mt-0.5">
                  Automatically provisions your private personal workspace and default project.
                </p>
              </div>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Display Name</span>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                />
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Work or Personal Email</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alex@company.com"
                  className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                />
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Password (min 12 chars)</span>
                <input
                  type="password"
                  required
                  minLength={12}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Use a strong unique passphrase"
                  className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                />
              </label>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs flex items-center justify-center gap-2 transition"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{isSubmitting ? 'Creating workspace...' : 'Create Account'}</span>
              </button>
            </form>
          )}

          {mode === 'verify-email' && (
            <form onSubmit={handleVerifyConfirm} className="space-y-4">
              <div>
                <h2 className="text-lg font-display font-bold text-[#F5F1E8]">Verify Email</h2>
                <p className="text-xs text-[#A7A29A] mt-0.5">
                  Paste your verification token or request a new email link.
                </p>
              </div>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Account Email (for resend)</span>
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="alex@company.com"
                    className="flex-1 bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleVerifyRequest}
                    disabled={isSubmitting || !email}
                    className="px-3 py-2 rounded-lg bg-[#161616] border border-[#292929] hover:border-[#C8A45D] text-xs font-mono text-[#E1C27A] disabled:opacity-50"
                  >
                    Resend
                  </button>
                </div>
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Verification Token</span>
                <input
                  type="text"
                  required
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste opaque verification token"
                  className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs font-mono text-[#F5F1E8] outline-none"
                />
              </label>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 rounded-lg bg-[#3FAF7A] hover:bg-[#4ec58d] disabled:opacity-50 text-[#070707] font-bold text-xs flex items-center justify-center gap-2 transition"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{isSubmitting ? 'Verifying...' : 'Confirm Verification'}</span>
              </button>
            </form>
          )}

          {mode === 'forgot-password' && (
            <form onSubmit={handleForgotPassword} className="space-y-4">
              <div>
                <h2 className="text-lg font-display font-bold text-[#F5F1E8]">
                  Reset Password
                </h2>
                <p className="text-xs text-[#A7A29A] mt-0.5">
                  Request a single-use password reset token. Response is enumeration-safe.
                </p>
              </div>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Account Email</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alex@company.com"
                  className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                />
              </label>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs flex items-center justify-center gap-2 transition"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{isSubmitting ? 'Sending instructions...' : 'Send Reset Token'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  resetMessages();
                  setMode('reset-password');
                }}
                className="text-[11px] font-mono text-[#C8A45D] hover:underline"
              >
                Already have a reset token? Enter token →
              </button>
            </form>
          )}

          {mode === 'reset-password' && (
            <form onSubmit={handleResetConfirm} className="space-y-4">
              <div>
                <h2 className="text-lg font-display font-bold text-[#F5F1E8]">
                  Complete Password Reset
                </h2>
                <p className="text-xs text-[#A7A29A] mt-0.5">
                  Revokes all active sessions upon completion.
                </p>
              </div>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Reset Token</span>
                <input
                  type="text"
                  required
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste opaque reset token"
                  className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs font-mono text-[#F5F1E8] outline-none"
                />
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">New Password (min 12 chars)</span>
                <input
                  type="password"
                  required
                  minLength={12}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Enter new strong passphrase"
                  className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                />
              </label>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs transition"
              >
                {isSubmitting ? 'Updating password...' : 'Update Password & Revoke Sessions'}
              </button>
            </form>
          )}
        </section>
      </main>

      <footer className="max-w-6xl w-full mx-auto border-t border-[#292929] pt-4 text-[11px] font-mono text-[#6F6A63] flex flex-wrap justify-between gap-2">
        <span>StudioPulse AI • Multi-Tenant Data &amp; Video Intelligence</span>
        <span>Cookie Auth • Strict CSRF • PostgreSQL RLS • ITU-T P.1203</span>
      </footer>
    </div>
  );
};
