import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Ticket, UserPlus } from 'lucide-react';
import { api, type AuthUser } from '../api/client';

interface AuthGateProps {
  needsSetup: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ needsSetup, onAuthenticated }) => {
  const initialInvite = (() => {
    try {
      return new URLSearchParams(window.location.search).get('invite')?.trim() || '';
    } catch {
      return '';
    }
  })();

  const [mode, setMode] = useState<'setup' | 'login' | 'register'>(
    needsSetup ? 'setup' : initialInvite ? 'register' : 'login'
  );
  const [inviteToken, setInviteToken] = useState(initialInvite);
  const [inviteInfo, setInviteInfo] = useState<{
    valid: boolean;
    label?: string;
    remaining_uses?: number;
    reason?: string;
  } | null>(null);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (needsSetup) {
      setMode('setup');
    }
  }, [needsSetup]);

  useEffect(() => {
    if (mode !== 'register' || !inviteToken.trim()) {
      setInviteInfo(null);
      return;
    }
    let cancelled = false;
    api
      .checkInvite(inviteToken.trim())
      .then((res) => {
        if (!cancelled) setInviteInfo(res);
      })
      .catch(() => {
        if (!cancelled) setInviteInfo({ valid: false, reason: 'Could not verify invite link.' });
      });
    return () => {
      cancelled = true;
    };
  }, [mode, inviteToken]);

  const clearInviteFromUrl = () => {
    try {
      const u = new URL(window.location.href);
      if (u.searchParams.has('invite')) {
        u.searchParams.delete('invite');
        window.history.replaceState({}, '', u.pathname + u.search + u.hash);
      }
    } catch {
      // ignore
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (mode !== 'login' && password !== confirmPw) {
      setError('Passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'setup') {
        const res = await api.setupAdmin({
          username: username.trim(),
          display_name: displayName.trim(),
          password,
        });
        onAuthenticated(res.user);
      } else if (mode === 'register') {
        const res = await api.registerWithInvite({
          invite_token: inviteToken.trim(),
          username: username.trim(),
          display_name: displayName.trim(),
          password,
        });
        clearInviteFromUrl();
        onAuthenticated(res.user);
      } else {
        const res = await api.login({ username: username.trim(), password });
        clearInviteFromUrl();
        onAuthenticated(res.user);
      }
    } catch (err: any) {
      setError(String(err?.message || 'Authentication failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-slate-900/90 border border-slate-800 rounded-2xl p-6 sm:p-7 shadow-2xl space-y-5">
        <div className="space-y-1.5 text-center">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-gradient-to-br from-emerald-400 to-emerald-600 text-slate-950 font-extrabold text-xl shadow-inner mb-1">
            P
          </div>
          <h1 className="text-xl font-semibold tracking-tight">
            {mode === 'setup'
              ? 'Create Pavlov Admin Account'
              : mode === 'register'
                ? 'Accept Your Invite'
                : 'Sign In to Pavlov'}
          </h1>
          <p className="text-xs text-slate-400">
            {mode === 'setup'
              ? 'First-time setup: this owner account keeps all your existing games, drills, and settings.'
              : mode === 'register'
                ? 'Create your private chess training studio with isolated games, spaced-review queue, and insights.'
                : 'Invite-only adaptive chess training studio.'}
          </p>
        </div>

        {mode === 'register' && inviteInfo && (
          <div
            className={`text-xs rounded-xl px-3.5 py-2.5 border ${
              inviteInfo.valid
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            }`}
          >
            {inviteInfo.valid ? (
              <div className="flex items-center gap-2">
                <Ticket className="w-4 h-4 shrink-0" />
                <span>
                  Valid invite{inviteInfo.label ? `: "${inviteInfo.label}"` : ''} ({inviteInfo.remaining_uses}{' '}
                  use{inviteInfo.remaining_uses === 1 ? '' : 's'} remaining)
                </span>
              </div>
            ) : (
              <span>{inviteInfo.reason || 'Invalid invite link.'}</span>
            )}
          </div>
        )}

        {error && (
          <div className="text-xs rounded-xl px-3.5 py-2.5 bg-rose-500/10 border border-rose-500/30 text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'register' && (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Invite Token</label>
              <input
                type="text"
                required
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value)}
                placeholder="Paste invite token"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm font-mono focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Username</label>
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. player1"
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
            />
          </div>

          {mode !== 'login' && (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Display Name (optional)</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="How you appear in the app"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Password</label>
            <input
              type="password"
              required
              minLength={mode === 'login' ? 1 : 8}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'login' ? '••••••••' : 'At least 8 characters'}
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm focus:outline-none focus:border-amber-500"
            />
          </div>

          {mode !== 'login' && (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">Confirm Password</label>
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPw}
                onChange={(e) => setConfirmPw(e.target.value)}
                placeholder="Repeat password"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy || (mode === 'register' && inviteInfo !== null && !inviteInfo.valid)}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-sm py-2.5 transition-colors cursor-pointer"
          >
            {mode === 'setup' ? (
              <>
                <ShieldCheck className="w-4 h-4" />
                {busy ? 'Creating Admin...' : 'Create Owner Account'}
              </>
            ) : mode === 'register' ? (
              <>
                <UserPlus className="w-4 h-4" />
                {busy ? 'Creating Account...' : 'Create My Account'}
              </>
            ) : (
              <>
                <KeyRound className="w-4 h-4" />
                {busy ? 'Signing In...' : 'Sign In'}
              </>
            )}
          </button>
        </form>

        {!needsSetup && (
          <div className="pt-2 border-t border-slate-800 text-center text-xs text-slate-400">
            {mode === 'login' ? (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setMode('register');
                }}
                className="text-emerald-400 hover:underline cursor-pointer"
              >
                Have an invite link or token? Create an account
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setMode('login');
                }}
                className="text-emerald-400 hover:underline cursor-pointer"
              >
                Already have an account? Sign in
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
