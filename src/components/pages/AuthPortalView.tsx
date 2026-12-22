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
  Building2, UserRound, Eye, EyeOff,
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
  initialToken?: string;
  initialMode?: AuthMode;
  onAuthenticated?: (company: boolean) => void;
  onExploreDemo?: () => void;
}

export const AuthPortalView: React.FC<AuthPortalViewProps> = ({
  initialToken = '',
  initialMode = 'landing',
  onAuthenticated,
  onExploreDemo
}) => {
  const { login, register, authBackendAvailable, sessionExpiredBanner, clearSessionExpiredBanner } =
    usePlatform();

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [company, setCompany] = useState(false);
  const [visible, setVisible] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [token, setToken] = useState(initialToken);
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
      onAuthenticated?.(company);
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
      setPassword('');
      setVisible(false);
      if (res.verificationRequired) {
        setSuccessMsg(
          'If your account is eligible, open the verification link in your email. Already registered? Sign in or request a new link.'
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

  const signingIn = mode === 'landing' || mode === 'login';
  const changeMode = (next: AuthMode) => {
    resetMessages();
    setVisible(false);
    setToken('');
    setPassword('');
    setNewPassword('');
    setMode(next);
  };

  return (
    <div className="min-h-screen bg-[#080808] text-[#F5F1E8] grid lg:grid-cols-2">
      <aside className="relative overflow-hidden flex flex-col justify-between p-6 sm:p-10 lg:p-16 lg:border-r border-white/10 lg:bg-[radial-gradient(ellipse_at_bottom_left,#392915,transparent_75%)]">
        <StudioPulseLogo size="md" showSubtitle={false} />
        <div className="hidden lg:block">
          <div aria-hidden="true" className="flex h-44 items-center gap-1 mb-10">
            {Array.from({ length: 72 }, (_, i) => (
              <span key={i} className="flex-1 rounded-full bg-gradient-to-b from-[#F6DA9F] to-[#93672B]"
                style={{ height: 4 + Math.sin(i / 22.6) ** 2 * (24 + 120 * Math.cos(i / 5) ** 4) }} />
            ))}
          </div>
          <h1 className="font-display text-5xl leading-tight">Explore your videos.<br /><em className="text-[#E1C27A]">Understand the signals.</em></h1>
        </div>
        {onExploreDemo && <button type="button" disabled={isSubmitting} onClick={onExploreDemo}
          className="hidden lg:flex items-center gap-2 text-sm text-[#D6C6AC] hover:underline">
          {initialToken ? 'Return to StudioPulse' : 'Explore the P.1203 sample dataset'} <ArrowRight size={16} />
        </button>}
      </aside>
      <main className="flex items-center justify-center px-6 pb-12 lg:py-12">
        <section className="w-full max-w-md space-y-6 [&_input]:text-sm [&_input]:py-3 [&_button]:cursor-pointer [&_button:disabled]:cursor-wait [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-[#E1C27A]">
          {(signingIn || mode === 'register') && <>
            <h2 className="text-3xl font-semibold tracking-tight">{signingIn ? 'Welcome back' : 'Create your account'}</h2>
            <div role="group" aria-label="Workspace type" className="flex rounded-xl bg-[#161616] p-1 border border-white/10">
              {[false, true].map(team => (
                <button key={String(team)} type="button" aria-pressed={team === company} disabled={isSubmitting}
                  onClick={() => setCompany(team)}
                  className={`flex flex-1 items-center justify-center gap-2 rounded-lg py-3 text-sm font-semibold ${team === company ? 'bg-[#302718] text-[#F4D69A]' : 'text-[#B7B3AA]'}`}>
                  {team ? <Building2 size={17}/> : <UserRound size={17}/>} {team ? 'Company' : 'Personal'}
                </button>
              ))}
            </div>
            <p className="text-sm text-[#BBB6AD]">{company ? 'Sign in with your own email to open, join or create a company workspace.' : 'Access your private projects and video analyses.'}</p>
          </>}
          {!authBackendAvailable && <p role="alert">Sign-in is temporarily unavailable. Please try again later.</p>}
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


              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">Email Address</span>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#6F6A63] absolute left-3 top-3.5" />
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
                  <Lock className="w-4 h-4 text-[#6F6A63] absolute left-3 top-3.5" />
                  <input
                    type={visible ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    minLength={12}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg pl-9 pr-12 py-2 text-xs text-[#F5F1E8] outline-none"
                  />
                  <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} className="absolute right-3 top-3 text-[#C8A45D]" onClick={() => setVisible(!visible)}>
                    {visible ? <EyeOff size={18}/> : <Eye size={18}/>}
                  </button>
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
                    changeMode('forgot-password');
                  }}
                  className="hover:text-[#C8A45D] transition"
                >
                  Forgot password?
                </button>
                <button
                  type="button"
                  onClick={() => {
                    changeMode('register');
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
                  type="password" autoComplete="new-password"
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
                  {token ? 'Confirm below to verify your email.' : 'Open the link in your email or request a new one.'}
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
                  type="password"
                  autoComplete="off"
                  required
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste verification token"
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
                  Enter your email to request a password reset code.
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
                <span>{isSubmitting ? 'Sending instructions...' : 'Send reset link'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  changeMode('reset-password');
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
                  type="password"
                  autoComplete="off"
                  required
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste reset token"
                  className="w-full bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs font-mono text-[#F5F1E8] outline-none"
                />
              </label>

              <label className="block space-y-1.5 text-xs">
                <span className="text-[#A7A29A] font-mono">New Password (min 12 chars)</span>
                <input
                  type="password" autoComplete="new-password"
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
          <div className="flex flex-wrap gap-5 text-sm text-[#E1C27A]">
            {!signingIn && <button disabled={isSubmitting} onClick={() => changeMode('login')}>Back to sign in</button>}
            {signingIn && <button disabled={isSubmitting} onClick={() => changeMode('verify-email')}>Verify email</button>}
            {onExploreDemo && <button disabled={isSubmitting} className="lg:hidden" onClick={onExploreDemo}>{initialToken ? 'Return to StudioPulse' : 'Explore sample data'}</button>}
          </div>
        </section>
      </main>
    </div>
  );
};
