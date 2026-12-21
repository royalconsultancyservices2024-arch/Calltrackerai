import React, { useEffect, useState } from 'react';
import { PhoneCall, ShieldCheck, Sun, Moon, Eye, EyeOff, ArrowRight } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase.ts';
import { apiRequest, setMemoryToken } from '../lib/api.ts';
import type { AuthUser } from '../types.ts';
import { Button, Input } from './ui/Primitives.tsx';

import HERO_IMG from '../assets/images/login_enterprise_office_1797836425718.jpg';

export function LoginView({
  dark,
  onToggleDark,
  onAuthenticated,
}: {
  dark: boolean;
  onToggleDark: () => void;
  onAuthenticated: (user: AuthUser) => void;
}) {
  const [needsSetup, setNeedsSetup] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [userType, setUserType] = useState<'auto' | 'admin' | 'employee'>('auto');

  // Bootstrap setup fields
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupMobile, setSetupMobile] = useState('');
  const [setupPassword, setSetupPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    fetch('/api/auth/status')
      .then((r) => r.json())
      .then((d) => {
        if (d?.needsSetup) setNeedsSetup(true);
      })
      .catch(() => {})
      .finally(() => setLoadingStatus(false));
  }, []);

  async function handleGoogleLogin() {
    setError('');
    setSubmitting(true);
    try {
      setMemoryToken(null);
      await signInWithGoogle();
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/me');
      onAuthenticated(res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePasswordLogin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password, userType }),
      });
      setMemoryToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSetupSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: JSON.stringify({
          name: setupName,
          email: setupEmail,
          mobile: setupMobile,
          password: setupPassword,
        }),
      });
      setMemoryToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to initialize Super Admin account.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-12 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Left Brand / Architectural Visual Panel */}
      <div className="hidden lg:flex lg:col-span-6 relative overflow-hidden bg-slate-900 items-stretch">
        {!imgFailed ? (
          <img
            src={HERO_IMG}
            alt="Modern enterprise headquarters atrium"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-blue-950 via-blue-900 to-slate-900" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-900/50 to-slate-900/35" />
        <div className="relative z-10 flex flex-col justify-between p-12 text-white w-full">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center shadow-lg">
              <PhoneCall className="w-5 h-5 text-white" />
            </div>
            <span className="text-xl font-bold tracking-tight font-display">CallTracker</span>
          </div>

          <div className="max-w-md space-y-5">
            <h1 className="text-4xl font-bold tracking-tight leading-tight font-display [text-wrap:balance]">
              Field operations, calls, and payroll in one workspace.
            </h1>
            <p className="text-sm text-slate-200 leading-relaxed">
              Manage PACS follow-ups, daily visits, attendance, GPS routes, leave approvals, and monthly payroll backed by PostgreSQL and role-based access control.
            </p>
            <div className="pt-4 border-t border-white/20 flex items-center gap-6 text-xs text-slate-200">
              <span>PostgreSQL Backed</span>
              <span aria-hidden="true">·</span>
              <span>Role-Based Access</span>
              <span aria-hidden="true">·</span>
              <span>Live GPS Tracking</span>
            </div>
          </div>

          <p className="text-xs text-slate-300">
            Royal Consultancy Services · Enterprise Call Tracker
          </p>
        </div>
      </div>

      {/* Right Authentication Form Panel */}
      <div className="lg:col-span-6 flex flex-col">
        <div className="flex items-center justify-between p-6">
          <div className="flex items-center gap-2.5 lg:invisible">
            <div className="w-8 h-8 rounded-lg bg-blue-700 flex items-center justify-center">
              <PhoneCall className="w-4 h-4 text-white" />
            </div>
            <span className="text-base font-bold font-display">CallTracker</span>
          </div>
          <button
            onClick={onToggleDark}
            aria-label="Toggle dark mode"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>

        <div className="flex-1 flex items-center justify-center px-6 pb-12">
          <div className="w-full max-w-md space-y-6">
            <div>
              <h2 className="text-2xl font-bold tracking-tight font-display text-slate-900 dark:text-slate-50">
                {needsSetup ? 'Initialize Super Admin' : 'Sign in to your account'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
                {needsSetup
                  ? 'Set up the first administrator account for your organization. This form locks automatically after completion.'
                  : 'Enter your administrator email, employee code, or mobile number.'}
              </p>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-4 py-3 text-sm text-rose-700 dark:text-rose-200">
                {error}
              </div>
            )}

            {loadingStatus ? (
              <div className="py-12 text-center text-sm text-slate-500">Checking workspace setup...</div>
            ) : needsSetup ? (
              <div className="space-y-5">
                <form onSubmit={handleSetupSubmit} className="space-y-4">
                  <Input
                    label="Full Name"
                    required
                    placeholder="Administrator name"
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                  />
                  <Input
                    label="Work Email"
                    type="email"
                    required
                    placeholder="admin@company.com"
                    value={setupEmail}
                    onChange={(e) => setSetupEmail(e.target.value)}
                  />
                  <Input
                    label="Mobile Number (optional)"
                    placeholder="10-digit mobile number"
                    value={setupMobile}
                    onChange={(e) => setSetupMobile(e.target.value)}
                  />
                  <Input
                    label="Create Password (min 8 characters)"
                    type="password"
                    required
                    minLength={8}
                    placeholder="Choose a strong password"
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                  />
                  <Button type="submit" disabled={submitting} className="w-full py-2.5">
                    <ShieldCheck className="w-4 h-4" />
                    {submitting ? 'Creating Account...' : 'Create Super Admin Account'}
                  </Button>
                </form>

                <div className="relative">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-slate-200 dark:border-slate-800" />
                  </div>
                  <div className="relative flex justify-center text-xs">
                    <span className="bg-slate-50 dark:bg-slate-950 px-3 text-slate-500">or claim with Google</span>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  disabled={submitting}
                  onClick={handleGoogleLogin}
                  className="w-full py-2.5"
                >
                  Continue with Google
                </Button>
              </div>
            ) : (
              <div className="space-y-5">
                {/* Role selector tabs */}
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
                  {[
                    { id: 'auto', label: 'Auto' },
                    { id: 'admin', label: 'Admin' },
                    { id: 'employee', label: 'Employee' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setUserType(tab.id as 'auto' | 'admin' | 'employee')}
                      className={`py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                        userType === tab.id
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <form onSubmit={handlePasswordLogin} className="space-y-4">
                  <Input
                    label="Email, Employee Code, or Mobile"
                    required
                    autoComplete="username"
                    placeholder="you@company.com or EMP001"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                  />
                  <div className="relative">
                    <Input
                      label="Password"
                      type={showPwd ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPwd(!showPwd)}
                      aria-label={showPwd ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-7 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <Button type="submit" disabled={submitting} className="w-full py-2.5">
                    {submitting ? 'Signing in...' : 'Sign In'}
                    <ArrowRight className="w-4 h-4" />
                  </Button>
                </form>

                <div className="relative">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-slate-200 dark:border-slate-800" />
                  </div>
                  <div className="relative flex justify-center text-xs">
                    <span className="bg-slate-50 dark:bg-slate-950 px-3 text-slate-500">or continue with SSO</span>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  disabled={submitting}
                  onClick={handleGoogleLogin}
                  className="w-full py-2.5"
                >
                  Continue with Google
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
