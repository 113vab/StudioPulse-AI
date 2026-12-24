import React, { useState } from 'react';
import { ApiClientError, authApi } from '../../lib/apiClient';
import { usePlatform } from '../../context/PlatformContext';
import { StudioPulseLogo } from '../common/StudioPulseLogo';
import { ArrowRight, Building2, UserRound, Eye, EyeOff, MailCheck } from 'lucide-react';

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

  const [mode, setMode] = useState<AuthMode>(initialMode === 'landing' ? 'login' : initialMode);
  const [company, setCompany] = useState(false);
  const [visible, setVisible] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [token, setToken] = useState(initialToken);
  const [challenge, setChallenge] = useState('');
  const [otp, setOtp] = useState('');
  const [confirm, setConfirm] = useState('');
  const [isSubmitting, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [wait, setWait] = useState(0);
  const loginPage = mode === 'login';
  const signup = mode === 'register';
  const verify = mode === 'verify-email';
  const reset = mode === 'reset-password';
  const proof = Boolean(token || challenge);
  const needsCode = (verify || reset) && !token && Boolean(challenge);
  const creatingPassword = signup || reset;
  const field = 'w-full rounded-xl border border-white/20 bg-white/[.035] px-4 py-3 text-base text-[#FAF6ED] placeholder:text-[#898581] focus:border-[#E1C27A] focus:outline-none';
  const link = 'text-[#E1C27A] hover:underline font-medium';
  const title = loginPage ? 'Welcome back' : signup ? 'Create your account' : verify ? 'Verify your email' : reset ? 'Choose a new password' : 'Forgot your password?';
  const action = loginPage ? 'Sign in' : signup ? 'Create account' : verify && proof ? 'Verify email' : reset ? 'Reset password' : 'Send code';

  React.useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait(w => Math.max(0, w - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  function go(next: AuthMode, message = '') {
    setMode(next);
    setOtp('');
    setToken('');
    setChallenge('');
    setPassword('');
    setConfirm('');
    setVisible(false);
    setError('');
    setNotice(message);
    clearSessionExpiredBanner();
  }

  function promptCode(next: 'verify-email' | 'reset-password', id: string) {
    go(next, 'If eligible, you’ll receive a 6-digit code and a link. Use either within 10 minutes.');
    setChallenge(id);
    setWait(60);
  }

  async function run(resend = false) {
    if (isSubmitting) return;
    setBusy(true);
    setError('');
    setNotice('');
    const address = email.trim();
    try {
      if (creatingPassword && !resend && password !== confirm) {
        setError('Passwords do not match.');
        return;
      }
      if (loginPage) {
        await login(address, password);
        onAuthenticated?.(company);
      } else if (signup) {
        const result = await register({ displayName: displayName.trim(), email: address, password });
        if (result.verificationRequired) promptCode('verify-email', result.challenge);
        else go('login', 'You can now sign in.');
      } else if (resend || !proof) {
        const result = verify ? await authApi.requestVerification(address) : await authApi.requestPasswordReset(address);
        promptCode(verify ? 'verify-email' : 'reset-password', result.challenge);
      } else if (verify) {
        await authApi.confirmVerification(token, token ? undefined : { otp, challenge });
        go('login', 'Email verified. Sign in to continue.');
      } else {
        await authApi.confirmPasswordReset(token ? { token, newPassword: password } : { otp, challenge, newPassword: password });
        go('login', 'Password updated. Sign in with your new password.');
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'EMAIL_VERIFICATION_REQUIRED') {
        go('verify-email', 'Verify your email before signing in. Request a fresh code below.');
      } else if (err instanceof ApiClientError && err.code === 'INVALID_OR_EXPIRED_TOKEN') {
        setError('This code or link is invalid or expired. Check the most recent email or request a new code.');
      } else if (err instanceof ApiClientError && err.status === 429) {
        setError('Too many attempts. Please wait before trying again.');
      } else {
        setError(err instanceof ApiClientError ? err.message : 'Could not reach StudioPulse. Check your connection and try again.');
      }
    } finally {
      setBusy(false);
    }
  }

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
          <h1 className="font-display text-5xl leading-tight">See where playback breaks.<br /><em className="text-[#E1C27A]">Find out why.</em></h1>
        </div>
        {onExploreDemo && <button type="button" disabled={isSubmitting} onClick={onExploreDemo}
          className="hidden lg:flex items-center gap-2 text-sm text-[#D6C6AC] hover:underline">
          {initialToken ? 'Return to StudioPulse' : 'Explore the P.1203 sample dataset'} <ArrowRight size={16} />
        </button>}
      </aside>
      <main className="flex items-center justify-center px-6 pb-12 lg:py-12">
        <section className="w-full max-w-[420px] space-y-6 text-sm [&_button]:cursor-pointer [&_button:disabled]:opacity-60 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-[#E1C27A]">
          <header className="space-y-2">
            {(verify || reset) && <MailCheck className="text-[#E1C27A] mb-4" size={30} />}
            <h2 className="text-3xl font-semibold tracking-tight">{title}</h2>
            <p className="text-[#BFBAB2] leading-relaxed break-words">
              {loginPage || signup ? company ? 'Use your work email to join or create a company workspace.' : 'Access your private projects and video analyses.'
                : needsCode ? email : token ? 'Your email link is ready. Confirm below to continue.'
                : 'Enter your account email to receive a one-time code.'}
            </p>
          </header>
          <form onSubmit={event => { event.preventDefault(); void run(); }} aria-busy={isSubmitting}>
            <fieldset disabled={isSubmitting} className="space-y-5 min-w-0">
              {(loginPage || signup) && <div className="flex p-1 bg-[#161616] rounded-xl border border-white/10" role="group" aria-label="Workspace type">
                {[false, true].map(team => <button type="button" key={String(team)} aria-pressed={company === team}
                  onClick={() => setCompany(team)}
                  className="flex flex-1 justify-center items-center gap-2 rounded-lg py-3 text-[#BDB8B0] aria-pressed:bg-[#33291A] aria-pressed:text-[#F4D69A]">
                  {team ? <Building2 size={17}/> : <UserRound size={17}/>} {team ? 'Company' : 'Personal'}
                </button>)}
              </div>}
              {!authBackendAvailable && <p role="alert">Account services are temporarily unavailable.</p>}
              {sessionExpiredBanner && <p role="status">{sessionExpiredBanner}</p>}
              {notice && <p role="status" className="leading-relaxed text-[#D9C49A]">{notice}</p>}
              {signup && <label className="block space-y-2"><span>Full name</span>
                <input required autoComplete="name" name="name" maxLength={120} pattern=".*\S.*" className={field} value={displayName} onChange={e => setDisplayName(e.target.value)} />
              </label>}
              {!proof && <label className="block space-y-2"><span>{company ? 'Work email' : 'Email address'}</span>
                <input required type="email" autoComplete="username" name="email" placeholder={company ? 'you@company.com' : 'you@example.com'} className={field} value={email} onChange={e => setEmail(e.target.value)} />
              </label>}
              {needsCode && <div className="space-y-2">
                <label htmlFor="email-otp">6-digit code</label>
                <input id="email-otp" type="text" required inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" placeholder="000000"
                  className={field + ' text-center font-mono tracking-[0.45em]'} value={otp}
                  onChange={e => setOtp(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))} />
                <div className="flex justify-between">
                  <button type="button" className={link} onClick={() => go(verify ? 'verify-email' : 'forgot-password')}>Change email</button>
                  <button type="button" disabled={wait > 0} className={link} onClick={() => void run(true)}>{wait ? `Resend in ${wait}s` : 'Resend code'}</button>
                </div>
              </div>}
              {(loginPage || creatingPassword) && <div className="space-y-2">
                <div className="flex justify-between">
                  <label htmlFor="auth-pass">{reset ? 'New password' : 'Password'}</label>
                  {loginPage && <button type="button" className={link} onClick={() => go('forgot-password')}>Forgot password?</button>}
                </div>
                <div className="relative">
                  <input id="auth-pass" name="password" className={field + ' pr-12'} required type={visible ? 'text' : 'password'}
                    minLength={creatingPassword ? 12 : undefined} maxLength={128} autoComplete={loginPage ? 'current-password' : 'new-password'}
                    value={password} onChange={e => setPassword(e.target.value)} />
                  <button type="button" className="absolute inset-y-0 right-0 px-4 text-[#C1BAAF]" aria-label={visible ? 'Hide passwords' : 'Show passwords'} onClick={() => setVisible(!visible)}>
                    {visible ? <EyeOff size={18}/> : <Eye size={18}/>}
                  </button>
                </div>
                {creatingPassword && <p className="text-xs text-[#BFBAB2]">Use 12–128 characters. A unique passphrase works well.</p>}
              </div>}
              {creatingPassword && <label className="block space-y-2"><span>Confirm password</span>
                <input className={field} required type={visible ? 'text' : 'password'} autoComplete="new-password" maxLength={128} value={confirm} onChange={e => setConfirm(e.target.value)} />
              </label>}
              {error && <p role="alert" className="text-[#FFADA5]">{error}</p>}
              <button type="submit" className="flex items-center justify-center gap-2 bg-[#E1C27A] hover:bg-[#F2D598] text-[#181103] py-3.5 font-bold w-full rounded-xl">
                {isSubmitting ? 'Please wait…' : action} <ArrowRight size={17}/>
              </button>
              {token && <button type="button" className={link} onClick={() => go(verify ? 'verify-email' : 'forgot-password')}>Request another code</button>}
              <div className="text-center text-[#C1BAAF]">
                {loginPage ? <>New to StudioPulse? <button type="button" className={link} onClick={() => go('register')}>Create account</button></>
                  : <button type="button" className={link} onClick={() => go('login')}>Back to sign in</button>}
              </div>
              {loginPage && <button type="button" className="block mx-auto text-[#C1BAAF] hover:underline" onClick={() => go('verify-email')}>Verify an existing account</button>}
            </fieldset>
          </form>
          {onExploreDemo && <button className="lg:hidden block mx-auto" onClick={onExploreDemo} disabled={isSubmitting}>{initialToken ? 'Return to StudioPulse' : 'Explore sample data'}</button>}
        </section>
      </main>
    </div>
  );
};
