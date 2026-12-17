import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  Copy,
  Database,
  Download,
  HardDrive,
  KeyRound,
  Link2,
  LogOut,
  MessageSquarePlus,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import {
  api,
  type AdminStorageSummary,
  type AdminUserRecord,
  type AuthUser,
  type FeedbackReport,
  type InviteRecord,
} from '../api/client';

interface AdminPageProps {
  authUser: AuthUser;
  onFeedbackCountChange?: (openCount: number) => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatRelativeTime(tsMs: number): string {
  if (!tsMs) return 'Never';
  const diff = Math.max(0, Date.now() - tsMs);
  if (diff < 60_000) return 'just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(tsMs).toLocaleDateString();
}

function generateTempPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$';
  const buf = new Uint32Array(14);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

export const AdminPage: React.FC<AdminPageProps> = ({ authUser, onFeedbackCountChange }) => {
  const [section, setSection] = useState<'users' | 'invites' | 'feedback'>('users');
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [invites, setInvites] = useState<InviteRecord[]>([]);
  const [storage, setStorage] = useState<AdminStorageSummary>({
    users_bytes: 0,
    shared_bytes: 0,
    total_bytes: 0,
    books_bytes: 0,
  });
  const [feedback, setFeedback] = useState<FeedbackReport[]>([]);
  const [openFeedbackCount, setOpenFeedbackCount] = useState(0);
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);

  // Create User form
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'admin'>('user');
  const [creatingUser, setCreatingUser] = useState(false);

  // Reset Password modal
  const [resetTarget, setResetTarget] = useState<AdminUserRecord | null>(null);
  const [resetPw, setResetPw] = useState('');
  const [resetSaving, setResetSaving] = useState(false);

  // Delete User modal
  const [deleteTarget, setDeleteTarget] = useState<AdminUserRecord | null>(null);
  const [deleteWipeData, setDeleteWipeData] = useState(true);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingUser, setDeletingUser] = useState(false);

  // Create Invite form
  const [inviteLabel, setInviteLabel] = useState('');
  const [inviteRole, setInviteRole] = useState<'user' | 'admin'>('user');
  const [inviteMaxUses, setInviteMaxUses] = useState(1);
  const [inviteDays, setInviteDays] = useState(14);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedToken, setCopiedToken] = useState('');

  const showToast = (text: string, isError = false) => {
    setToast({ text, isError });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, fb] = await Promise.all([api.getAdminOverview(), api.listAdminFeedback()]);
      setUsers(ov.users);
      setInvites(ov.invites);
      setStorage(ov.storage_summary);
      setFeedback(fb.reports);
      setOpenFeedbackCount(fb.open_count);
      onFeedbackCountChange?.(fb.open_count);
    } catch (err: any) {
      showToast(err?.message || 'Failed to load admin console', true);
    } finally {
      setLoading(false);
    }
  }, [onFeedbackCountChange]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const buildInviteUrl = (tok: string) => `${window.location.origin}/?invite=${encodeURIComponent(tok)}`;

  const handleCopyText = async (val: string, tokenKey?: string) => {
    try {
      await navigator.clipboard.writeText(val);
      if (tokenKey) {
        setCopiedToken(tokenKey);
        setTimeout(() => setCopiedToken(''), 2000);
      } else {
        showToast('Copied to clipboard.');
      }
    } catch {
      window.prompt('Copy:', val);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim() || !newPassword.trim()) return;
    setCreatingUser(true);
    try {
      const res = await api.adminCreateUser({
        username: newUsername.trim(),
        display_name: newDisplayName.trim(),
        password: newPassword,
        role: newRole,
      });
      showToast(`Created @${res.user.username} with a fresh isolated database.`);
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setNewRole('user');
      setShowCreateUser(false);
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Could not create user', true);
    } finally {
      setCreatingUser(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget || !resetPw.trim()) return;
    setResetSaving(true);
    try {
      const res = await api.adminResetPassword(resetTarget.id, resetPw);
      showToast(
        `Password updated for @${resetTarget.username} (${res.revoked_sessions} active session${
          res.revoked_sessions === 1 ? '' : 's'
        } signed out).`
      );
      setResetTarget(null);
      setResetPw('');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Password reset failed', true);
    } finally {
      setResetSaving(false);
    }
  };

  const handleDeleteUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    if (deleteConfirmText.trim().toLowerCase() !== deleteTarget.username.toLowerCase()) {
      showToast(`Type "${deleteTarget.username}" to confirm deletion.`, true);
      return;
    }
    setDeletingUser(true);
    try {
      const res = await api.adminDeleteUser(deleteTarget.id, deleteWipeData);
      showToast(
        res.wiped_data
          ? `Deleted @${res.deleted_username} and wiped ${res.wiped_files.length} data file(s).`
          : `Deleted @${res.deleted_username} (database kept archived on disk).`
      );
      setDeleteTarget(null);
      setDeleteConfirmText('');
      await loadAll();
    } catch (err: any) {
      showToast(err?.message || 'Failed to delete user', true);
    } finally {
      setDeletingUser(false);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingInvite(true);
    try {
      const res = await api.createInvite({
        label: inviteLabel.trim(),
        role: inviteRole,
        max_uses: inviteMaxUses,
        expires_days: inviteDays > 0 ? inviteDays : null,
      });
      setInviteLabel('');
      await loadAll();
      await handleCopyText(buildInviteUrl(res.invite.token), res.invite.token);
      showToast('Invite link created and copied to clipboard.');
    } catch (err: any) {
      showToast(err?.message || 'Failed to create invite link', true);
    } finally {
      setCreatingInvite(false);
    }
  };

  const activeUsersCount = users.filter((u) => Boolean(u.is_active)).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-white flex items-center gap-2.5">
            <Shield className="w-6 h-6 text-amber-400" />
            Admin Console
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            User accounts, isolated SQLite databases, backups, invites, and feedback inbox.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSection('users');
              setShowCreateUser((v) => !v);
              if (!newPassword) setNewPassword(generateTempPassword());
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            New User
          </button>
          <button
            type="button"
            onClick={async () => {
              if (!window.confirm('Show the visual onboarding guide on next load for all users?')) return;
              try {
                const res = await api.adminTriggerAllOnboarding();
                showToast(`Re-enabled onboarding for ${res.updated_users} user(s).`);
                loadAll();
              } catch (err: any) {
                showToast(err?.message || 'Failed to reset onboarding', true);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg surface-2 hover:bg-white/10 text-xs text-slate-200 transition cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
            Re-trigger All Onboarding
          </button>
          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className="p-2 rounded-lg surface-2 hover:bg-white/10 text-slate-300 transition cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {toast && (
        <div
          className={`rounded-xl px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 border ${
            toast.isError
              ? 'bg-rose-500/15 border-rose-500/35 text-rose-200'
              : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Storage & Account Telemetry Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="surface-1 rounded-xl p-3.5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-emerald-400" /> Accounts
          </div>
          <div className="text-xl font-mono font-semibold text-white mt-1 tabular-nums">
            {activeUsersCount} <span className="text-sm text-slate-400 font-normal">/ {users.length} active</span>
          </div>
        </div>
        <div className="surface-1 rounded-xl p-3.5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-sky-400" /> User Databases
          </div>
          <div className="text-xl font-mono font-semibold text-white mt-1 tabular-nums">
            {formatBytes(storage.users_bytes)}
          </div>
          <div className="text-[10.5px] text-slate-500 mt-0.5">Isolated per user</div>
        </div>
        <div className="surface-1 rounded-xl p-3.5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5 text-violet-400" /> Shared &amp; Total
          </div>
          <div className="text-xl font-mono font-semibold text-white mt-1 tabular-nums">
            {formatBytes(storage.total_bytes)}
          </div>
          <div className="text-[10.5px] text-slate-500 mt-0.5">
            {formatBytes(storage.shared_bytes)} shared assets
          </div>
        </div>
        <div className="surface-1 rounded-xl p-3.5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <MessageSquarePlus className="w-3.5 h-3.5 text-amber-400" /> Feedback
          </div>
          <div className="text-xl font-mono font-semibold text-white mt-1 tabular-nums">
            {openFeedbackCount}{' '}
            <span className="text-sm text-slate-400 font-normal">open / {feedback.length}</span>
          </div>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-white/[0.08] pb-2">
        {([
          { id: 'users', label: `Users & Data (${users.length})` },
          { id: 'invites', label: `Invite Links (${invites.length})` },
          { id: 'feedback', label: `Feedback Inbox (${openFeedbackCount} open)` },
        ] as const).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSection(t.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              section === t.id
                ? 'bg-amber-500/20 text-amber-200 border border-amber-500/35'
                : 'surface-1 text-slate-400 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* SECTION 1: USERS & DATA */}
      {section === 'users' && (
        <div className="space-y-4">
          {showCreateUser && (
            <form onSubmit={handleCreateUser} className="surface-1 rounded-2xl p-4 sm:p-5 border border-emerald-500/30 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold text-white flex items-center gap-2">
                  <UserPlus className="w-4 h-4 text-emerald-400" />
                  Create User Directly
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateUser(false)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <input
                  type="text"
                  required
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="Username (3-32 chars)"
                  className="rounded-xl surface-2 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/60"
                />
                <input
                  type="text"
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  placeholder="Display name (optional)"
                  className="rounded-xl surface-2 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/60"
                />
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Password (min 8 chars)"
                    className="flex-1 min-w-0 rounded-xl surface-2 px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/60"
                  />
                  <button
                    type="button"
                    onClick={() => setNewPassword(generateTempPassword())}
                    title="Generate strong password"
                    className="px-2 rounded-xl surface-2 hover:bg-white/10 text-slate-300 text-[11px] cursor-pointer shrink-0"
                  >
                    Gen
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyText(newPassword)}
                    title="Copy password"
                    className="px-2 rounded-xl surface-2 hover:bg-white/10 text-slate-300 cursor-pointer shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex gap-2">
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as 'user' | 'admin')}
                    className="rounded-xl surface-2 px-2.5 py-2 text-xs text-white"
                  >
                    <option value="user">Role: User</option>
                    <option value="admin">Role: Admin</option>
                  </select>
                  <button
                    type="submit"
                    disabled={creatingUser}
                    className="flex-1 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
                  >
                    {creatingUser ? 'Creating…' : 'Create'}
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                Creates an isolated SQLite database for this user immediately and enables onboarding for their first login.
              </p>
            </form>
          )}

          <div className="space-y-3">
            {users.map((u) => {
              const isSelf = u.id === authUser.id;
              return (
                <div
                  key={u.id}
                  className={`surface-1 rounded-2xl p-4 space-y-3 ${
                    !u.is_active ? 'opacity-70 border-rose-500/25' : ''
                  }`}
                >
                  {/* Top identity & status row */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-sm shrink-0 ${
                          u.role === 'admin'
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                            : 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                        }`}
                      >
                        {(u.display_name || u.username)[0]?.toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-sm text-white">{u.display_name}</span>
                          <span className="font-mono text-xs text-slate-400">@{u.username}</span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono uppercase font-semibold ${
                              u.role === 'admin'
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                : 'bg-white/[0.06] text-slate-300'
                            }`}
                          >
                            {u.role}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono uppercase ${
                              u.is_active
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {u.is_active ? 'Active' : 'Disabled'}
                          </span>
                          {isSelf && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-sky-500/15 text-sky-300">
                              You
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Last login: <span className="text-slate-300">{formatRelativeTime(u.last_login_at)}</span>
                          {' · '}
                          Sessions: <span className="font-mono text-slate-300">{u.active_sessions}</span>
                          {' · '}
                          Joined {new Date(u.created_at || 0).toLocaleDateString()}
                        </div>
                      </div>
                    </div>

                    {/* Storage pill */}
                    <div className="text-right font-mono">
                      <div className="text-sm font-semibold text-white tabular-nums">
                        {formatBytes(u.db_size_bytes)}
                      </div>
                      <div className="text-[10.5px] text-slate-500">{u.db_filename}</div>
                    </div>
                  </div>

                  {/* Per-user Data Telemetry Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11.5px]">
                    <div className="surface-2 rounded-lg px-2.5 py-1.5">
                      <div className="text-[10px] text-slate-400">Games</div>
                      <div className="font-mono text-slate-100 tabular-nums">
                        {u.games_analyzed} / {u.games_total}
                        <span className="text-[10px] text-slate-500 ml-1">analyzed</span>
                      </div>
                    </div>
                    <div className="surface-2 rounded-lg px-2.5 py-1.5">
                      <div className="text-[10px] text-slate-400">FSRS Drills</div>
                      <div className="font-mono text-slate-100 tabular-nums">
                        {u.cards_total} <span className="text-[10px] text-slate-500">· {u.reviews_total} rev</span>
                      </div>
                    </div>
                    <div className="surface-2 rounded-lg px-2.5 py-1.5">
                      <div className="text-[10px] text-slate-400">Linked Accounts</div>
                      <div className="text-slate-200 truncate">
                        {u.sync_accounts.length > 0
                          ? u.sync_accounts.map((a) => `${a.platform}: ${a.username}`).join(', ')
                          : 'None'}
                      </div>
                    </div>
                    <div className="surface-2 rounded-lg px-2.5 py-1.5">
                      <div className="text-[10px] text-slate-400">AI Coach Key</div>
                      <div className="flex items-center gap-1 text-slate-200">
                        <Bot className="w-3 h-3 text-violet-300 shrink-0" />
                        {u.llm_configured ? (
                          <span className="text-emerald-300 font-mono text-[11px]">{u.llm_provider} ✓</span>
                        ) : (
                          <span className="text-slate-500">Not set</span>
                        )}
                      </div>
                    </div>
                    <div className="surface-2 rounded-lg px-2.5 py-1.5">
                      <div className="text-[10px] text-slate-400">Onboarding</div>
                      <div className={u.onboarding_seen ? 'text-slate-400' : 'text-emerald-300 font-medium'}>
                        {u.onboarding_seen ? 'Completed' : 'Will show next load'}
                      </div>
                    </div>
                  </div>

                  {/* Lifecycle & Data Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/[0.06]">
                    <button
                      type="button"
                      onClick={() => {
                        setResetTarget(u);
                        setResetPw(generateTempPassword());
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg surface-2 hover:bg-white/10 text-[11px] text-slate-200 cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3 text-amber-300" />
                      Reset Password
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const res = await api.adminSignOutUser(u.id);
                          showToast(`Revoked ${res.revoked_sessions} session(s) for @${u.username}.`);
                          loadAll();
                        } catch (err: any) {
                          showToast(err?.message || 'Sign-out failed', true);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg surface-2 hover:bg-white/10 text-[11px] text-slate-200 cursor-pointer"
                    >
                      <LogOut className="w-3 h-3 text-slate-400" />
                      Force Sign-Out
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.adminTriggerOnboarding(u.id);
                          showToast(`Onboarding will open on next load for @${u.username}.`);
                          loadAll();
                        } catch (err: any) {
                          showToast(err?.message || 'Could not trigger onboarding', true);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg surface-2 hover:bg-white/10 text-[11px] text-slate-200 cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3 text-emerald-400" />
                      Trigger Onboarding
                    </button>

                    <a
                      href={api.adminBackupUserUrl(u.id, false)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg surface-2 hover:bg-white/10 text-[11px] text-sky-300 cursor-pointer"
                      title="Download full atomic SQLite backup (.db)"
                    >
                      <Download className="w-3 h-3" />
                      Backup DB
                    </a>

                    <a
                      href={api.adminBackupUserUrl(u.id, true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg surface-2 hover:bg-white/10 text-[11px] text-slate-300 cursor-pointer"
                      title="Download SQLite backup with LLM API key & sync tokens stripped"
                    >
                      <Download className="w-3 h-3 text-slate-400" />
                      Sanitized Backup
                    </a>

                    {!isSelf && (
                      <>
                        <div className="flex-1" />
                        <button
                          type="button"
                          onClick={async () => {
                            const nextRole = u.role === 'admin' ? 'user' : 'admin';
                            if (!window.confirm(`Change @${u.username}'s role to ${nextRole}?`)) return;
                            try {
                              await api.adminUpdateUser(u.id, { role: nextRole });
                              showToast(`Updated @${u.username} to ${nextRole}.`);
                              loadAll();
                            } catch (err: any) {
                              showToast(err?.message || 'Role update failed', true);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg surface-2 hover:bg-amber-500/15 text-[11px] text-amber-200 cursor-pointer"
                        >
                          <Shield className="w-3 h-3" />
                          {u.role === 'admin' ? 'Demote' : 'Make Admin'}
                        </button>

                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.adminUpdateUser(u.id, { is_active: !u.is_active });
                              showToast(u.is_active ? `Disabled @${u.username}.` : `Re-enabled @${u.username}.`);
                              loadAll();
                            } catch (err: any) {
                              showToast(err?.message || 'Status update failed', true);
                            }
                          }}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] cursor-pointer ${
                            u.is_active
                              ? 'surface-2 hover:bg-rose-500/20 text-slate-200 hover:text-rose-200'
                              : 'bg-emerald-500/20 text-emerald-300'
                          }`}
                        >
                          {u.is_active ? <UserX className="w-3 h-3" /> : <UserCheck className="w-3 h-3" />}
                          {u.is_active ? 'Disable' : 'Enable'}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setDeleteTarget(u);
                            setDeleteWipeData(true);
                            setDeleteConfirmText('');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-[11px] text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SECTION 2: INVITE LINKS */}
      {section === 'invites' && (
        <div className="surface-1 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Link2 className="w-4 h-4 text-amber-400" />
              Invite Links
            </div>
            <span className="text-[11px] text-slate-400">Copy &amp; send links directly — no email server needed</span>
          </div>

          <form onSubmit={handleCreateInvite} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
            <input
              type="text"
              value={inviteLabel}
              onChange={(e) => setInviteLabel(e.target.value)}
              placeholder="Label (e.g. For Alex)"
              className="sm:col-span-2 rounded-xl surface-2 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
            />
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as 'user' | 'admin')}
              className="rounded-xl surface-2 px-2.5 py-2 text-xs text-white"
            >
              <option value="user">Role: User</option>
              <option value="admin">Role: Admin</option>
            </select>
            <select
              value={inviteMaxUses}
              onChange={(e) => setInviteMaxUses(Number(e.target.value))}
              className="rounded-xl surface-2 px-2.5 py-2 text-xs text-white"
            >
              <option value={1}>1 use</option>
              <option value={5}>5 uses</option>
              <option value={10}>10 uses</option>
              <option value={25}>25 uses</option>
            </select>
            <div className="flex gap-2">
              <select
                value={inviteDays}
                onChange={(e) => setInviteDays(Number(e.target.value))}
                className="flex-1 rounded-xl surface-2 px-2 py-2 text-xs text-white"
              >
                <option value={7}>7d</option>
                <option value={14}>14d</option>
                <option value={30}>30d</option>
                <option value={0}>No exp</option>
              </select>
              <button
                type="submit"
                disabled={creatingInvite}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs whitespace-nowrap cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                Create
              </button>
            </div>
          </form>

          {invites.length === 0 ? (
            <div className="text-xs text-slate-500 py-2">No invite links generated yet.</div>
          ) : (
            <div className="space-y-1.5">
              {invites.map((inv) => {
                const exhausted = inv.uses_count >= inv.max_uses;
                const expired = inv.expires_at !== null && inv.expires_at < Date.now();
                const inactive = Boolean(inv.revoked) || exhausted || expired;
                return (
                  <div
                    key={inv.token}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2.5 surface-2 text-xs ${
                      inactive ? 'opacity-60' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-200 flex flex-wrap items-center gap-1.5">
                        <span>{inv.label || 'Untitled invite'}</span>
                        {inv.role === 'admin' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-amber-500/20 text-amber-300">
                            admin
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-slate-400">
                          ({inv.uses_count}/{inv.max_uses} used
                          {inv.revoked ? ' · revoked' : expired ? ' · expired' : ''})
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-slate-500 truncate">
                        {buildInviteUrl(inv.token)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {!inactive && (
                        <button
                          type="button"
                          onClick={() => handleCopyText(buildInviteUrl(inv.token), inv.token)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg surface-1 hover:bg-white/10 text-slate-100 text-[11px] cursor-pointer"
                        >
                          {copiedToken === inv.token ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              Copy
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          const perm = Boolean(inv.revoked) || exhausted || expired;
                          const msg = perm
                            ? 'Remove this invite link from the list?'
                            : 'Revoke this invite link so it can no longer be used?';
                          if (!window.confirm(msg)) return;
                          await api.revokeInvite(inv.token, perm);
                          loadAll();
                        }}
                        className="p-1.5 rounded-lg surface-1 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                        title={inactive ? 'Remove invite' : 'Revoke invite'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: FEEDBACK INBOX */}
      {section === 'feedback' && (
        <div className="surface-1 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <MessageSquarePlus className="w-4 h-4 text-amber-400" />
              User Feedback &amp; Bug Reports
            </div>
            {openFeedbackCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/35 text-amber-200 text-[10.5px] font-mono">
                {openFeedbackCount} open
              </span>
            )}
          </div>
          {feedback.length === 0 ? (
            <div className="text-xs text-slate-500 py-2">No user feedback submitted yet.</div>
          ) : (
            <div className="space-y-2">
              {feedback.map((fb) => (
                <div
                  key={fb.id}
                  className={`rounded-xl px-3.5 py-2.5 surface-2 text-xs space-y-1.5 ${
                    fb.status === 'resolved' ? 'opacity-65' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono uppercase font-semibold ${
                          fb.category === 'bug'
                            ? 'bg-rose-500/20 text-rose-300'
                            : fb.category === 'ui'
                              ? 'bg-amber-500/20 text-amber-300'
                              : fb.category === 'analysis'
                                ? 'bg-violet-500/20 text-violet-300'
                                : 'bg-emerald-500/20 text-emerald-300'
                        }`}
                      >
                        {fb.category}
                      </span>
                      <span className="font-medium text-slate-200">{fb.display_name}</span>
                      <span className="font-mono text-[10.5px] text-slate-400">@{fb.username}</span>
                      <span className="text-[10.5px] text-slate-500">
                        · {fb.page || 'app'}
                        {fb.context?.viewport ? ` · ${fb.context.viewport}` : ''}
                        {' · '}
                        {new Date(fb.created_at).toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await api.updateFeedbackStatus(fb.id, fb.status === 'open' ? 'resolved' : 'open');
                          loadAll();
                        }}
                        className={`px-2 py-0.5 rounded-lg text-[10.5px] font-medium cursor-pointer ${
                          fb.status === 'open'
                            ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300'
                            : 'surface-1 hover:bg-white/10 text-slate-300'
                        }`}
                      >
                        {fb.status === 'open' ? 'Resolve' : 'Reopen'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm('Delete this feedback report permanently?')) return;
                          await api.deleteFeedback(fb.id);
                          loadAll();
                        }}
                        className="p-1 rounded-lg surface-1 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                        title="Delete report"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-slate-200 whitespace-pre-wrap leading-relaxed">{fb.message}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* RESET PASSWORD MODAL */}
      {resetTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          onClick={() => setResetTarget(null)}
        >
          <form
            onSubmit={handleResetPassword}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md surface-1 rounded-2xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-amber-400" />
                Reset Password for @{resetTarget.username}
              </h3>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2">
              <div className="flex gap-1.5">
                <input
                  type="text"
                  required
                  minLength={8}
                  value={resetPw}
                  onChange={(e) => setResetPw(e.target.value)}
                  className="flex-1 rounded-xl surface-2 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  onClick={() => setResetPw(generateTempPassword())}
                  className="px-2.5 rounded-xl surface-2 hover:bg-white/10 text-xs text-slate-200 cursor-pointer"
                >
                  New
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyText(resetPw)}
                  className="px-2.5 rounded-xl surface-2 hover:bg-white/10 text-slate-200 cursor-pointer"
                  title="Copy password"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                All existing sessions for @{resetTarget.username} will be signed out immediately.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="px-3 py-1.5 rounded-lg surface-2 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resetSaving}
                className="px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                {resetSaving ? 'Saving…' : 'Set Password'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DELETE USER MODAL */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          onClick={() => setDeleteTarget(null)}
        >
          <form
            onSubmit={handleDeleteUser}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md surface-1 rounded-2xl p-5 border border-rose-500/35 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-rose-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" />
                Delete @{deleteTarget.username}
              </h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-slate-300">
              <p>
                This removes <strong>{deleteTarget.display_name}</strong> (
                <code className="font-mono text-slate-200">@{deleteTarget.username}</code>) and revokes all sessions.
              </p>
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteWipeData}
                  onChange={(e) => setDeleteWipeData(e.target.checked)}
                  className="mt-0.5 accent-rose-500"
                />
                <span>
                  <strong className="text-rose-200">Permanently wipe user database</strong> (
                  <span className="font-mono">{deleteTarget.db_filename}</span> ·{' '}
                  {formatBytes(deleteTarget.db_size_bytes)}) and uploaded opening books. Uncheck to keep the SQLite file
                  archived on disk.
                </span>
              </label>

              <div className="space-y-1">
                <div className="text-[11px] text-slate-400">
                  Type <span className="font-mono text-white">{deleteTarget.username}</span> to confirm:
                </div>
                <input
                  type="text"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder={deleteTarget.username}
                  className="w-full rounded-xl surface-2 px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-rose-500"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-1.5 rounded-lg surface-2 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  deletingUser || deleteConfirmText.trim().toLowerCase() !== deleteTarget.username.toLowerCase()
                }
                className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white font-semibold text-xs cursor-pointer"
              >
                {deletingUser ? 'Deleting…' : deleteWipeData ? 'Delete & Wipe DB' : 'Delete Account'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
