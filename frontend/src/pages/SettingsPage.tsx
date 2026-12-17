import React, { useEffect, useState } from 'react';
import { ArrowRight, Bell, BookOpen, Bot, CheckCircle2, LogOut, Moon, RefreshCw, Shield, Sun, Trash2, Upload, Zap } from 'lucide-react';
import { api, type AuthUser } from '../api/client';
import type { BoardTheme, LearnerProfile } from '../types/chess';

interface SettingsPageProps {
  profile: LearnerProfile | null;
  authUser: AuthUser;
  uiTheme?: 'dark' | 'light';
  onChangeUiTheme?: (theme: 'dark' | 'light') => void;
  onLogout: () => void;
  onOpenAdmin?: () => void;
  onProfileUpdated: (p: LearnerProfile) => void;
  onGlobalRefresh: () => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  profile,
  authUser,
  uiTheme = 'dark',
  onChangeUiTheme,
  onLogout,
  onOpenAdmin,
  onProfileUpdated,
  onGlobalRefresh,
}) => {
  const [accounts, setAccounts] = useState<Array<Record<string, any>>>([]);
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [books, setBooks] = useState<Array<{ id: string; name: string; size_bytes: number }>>([]);
  const [platform, setPlatform] = useState<'lichess' | 'chesscom'>('lichess');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [maxGames, setMaxGames] = useState(0); // 0 = All lifetime games streamed in background!
  const [adding, setAdding] = useState(false);
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [llmStatus, setLlmStatus] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [notifPerm, setNotifPerm] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  const load = async () => {
    const [a, s, b] = await Promise.all([api.listAccounts(), api.getSettings(), api.listBooks()]);
    setAccounts(a.accounts);
    setSettings(s);
    setBooks(b.books);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) return;
    setAdding(true);
    setStatusMsg(null);
    try {
      const res = await api.addAccount({
        platform,
        username: username.trim(),
        token: token.trim(),
        initial_max_games: maxGames,
      });
      setStatusMsg({
        text: res.background_sync || res.sync_result?.background
          ? `Connected ${platform} (${username.trim()}) — streaming your full lifetime game history in the background! Opening Book, Leak Radar & Trajectory update live as chunks arrive.`
          : `Connected ${platform} (${username.trim()}) — synced ${res.sync_result?.inserted ?? 0} new game(s) (${res.sync_result?.fetched ?? 0} fetched) and started automatic analysis!`,
      });
      setUsername('');
      setToken('');
      await load();
      onGlobalRefresh();
    } catch (err: any) {
      const raw = String(err?.message || 'Failed to connect account');
      const isOffline = /networkerror|failed to fetch|load failed/i.test(raw);
      setStatusMsg({
        text: isOffline
          ? 'Cannot reach the Pavlov backend — check that pavlov.service is running and retry.'
          : raw,
        isError: true,
      });
    } finally {
      setAdding(false);
    }
  };

  const handleUploadBook = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await api.uploadBook(file);
      setStatusMsg({ text: `Uploaded Polyglot book "${res.name}" (${(res.size_bytes / 1024).toFixed(0)} KB).` });
      load();
    } catch (err: any) {
      setStatusMsg({ text: err.message || 'Upload failed', isError: true });
    }
  };

  return (
    <div className="px-3.5 sm:px-6 pt-4 sm:pt-6 space-y-5 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-white">Setup</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Synced accounts, board theme, books, and AI Coach settings.
          </p>
        </div>
        <div className="flex items-center gap-2.5 bg-slate-900/90 border border-slate-800 rounded-xl px-3 py-2">
          <div className="text-right">
            <div className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
              {authUser.display_name}
              {authUser.role === 'admin' && (
                <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                  Admin
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-400 font-mono">@{authUser.username}</div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>

      {authUser.role === 'admin' && onOpenAdmin && (
        <div className="surface-1 rounded-2xl px-4 py-3 border border-amber-500/25 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs">
            <Shield className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-slate-200">
              <strong>Admin Console</strong> — manage user accounts, isolated SQLite backups, invites &amp; feedback.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenAdmin}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/35 text-amber-200 font-semibold text-xs transition cursor-pointer shrink-0"
          >
            Open Admin <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {statusMsg && (
        <div
          className={`surface-2 rounded-xl px-3.5 py-2.5 text-xs flex justify-between items-center gap-3 border ${
            statusMsg.isError
              ? 'border-rose-500/40 text-rose-300 bg-rose-500/10'
              : 'border-emerald-500/30 text-emerald-300'
          }`}
        >
          <span>{statusMsg.text}</span>
          <button type="button" onClick={() => setStatusMsg(null)} className="text-slate-400 hover:text-white shrink-0">✕</button>
        </div>
      )}

      {/* 1. Lichess / Chess.com Auto-Sync Accounts */}
      <div className="surface-1 rounded-xl p-4 space-y-4">
        <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
          <Zap className="w-4 h-4" /> Connected Accounts (Zero-Touch Background Auto-Sync)
        </div>

        <form onSubmit={handleAddAccount} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <select
            value={platform}
            onChange={(e) => setPlatform(e.target.value as 'lichess' | 'chesscom')}
            className="sm:col-span-3 px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs text-white"
          >
            <option value="lichess">Lichess</option>
            <option value="chesscom">Chess.com</option>
          </select>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Username"
            className="sm:col-span-4 px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs text-white"
          />
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            disabled={platform !== 'lichess'}
            placeholder={platform === 'lichess' ? 'Lichess Token (optional)' : 'No token needed for Chess.com'}
            className="sm:col-span-3 px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs text-white disabled:opacity-45"
          />
          <button
            type="submit"
            disabled={adding || !username.trim()}
            className="sm:col-span-2 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs"
          >
            {adding ? 'Syncing…' : 'Connect'}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
          <span>Initial sync:</span>
          {([
            [30, '30 games'],
            [60, '60 games'],
            [120, '120 games'],
            [0, 'All games (stream)'],
          ] as Array<[number, string]>).map(([n, lbl]) => (
            <button
              key={n}
              type="button"
              onClick={() => setMaxGames(n)}
              className={`px-2 py-0.5 rounded font-mono transition ${
                maxGames === n
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                  : 'surface-2 text-slate-400 hover:text-white'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {accounts.length > 0 && (
          <div className="divide-y divide-white/[0.06] border-t border-white/[0.06] pt-2">
            {accounts.map((a) => (
              <div key={a.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                <div>
                  <span className="uppercase font-mono text-[10px] px-1.5 py-0.5 rounded bg-white/10 mr-2">{a.platform}</span>
                  <strong className="text-white">{a.username}</strong>
                  <span className="text-slate-500 ml-2">
                    {a.last_synced_at ? `Synced ${new Date(a.last_synced_at).toLocaleTimeString()}` : 'Never synced'}
                  </span>
                  {a.last_error && <div className="text-rose-400 text-[11px] mt-0.5">{a.last_error}</div>}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={syncingId === a.id}
                    onClick={async () => {
                      setSyncingId(a.id);
                      try {
                        const r = await api.syncAccountNow(a.id, 60, false);
                        setStatusMsg({ text: `Synced ${r.inserted} new game(s) from ${a.username}.` });
                        load();
                        onGlobalRefresh();
                      } catch (err: any) {
                        setStatusMsg({ text: err?.message || 'Sync failed', isError: true });
                      } finally {
                        setSyncingId(null);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg surface-2 hover:bg-white/10 text-slate-200 flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${syncingId === a.id ? 'animate-spin' : ''}`} /> Sync
                  </button>
                  <button
                    type="button"
                    disabled={syncingId === a.id}
                    onClick={async () => {
                      setSyncingId(a.id);
                      try {
                        await api.syncAccountNow(a.id, 0, true);
                        setStatusMsg({
                          text: `Streaming full lifetime archive for ${a.username} in the background — watch the live counter in the sidebar!`,
                        });
                        onGlobalRefresh();
                      } catch (err: any) {
                        setStatusMsg({ text: err?.message || 'Full history sync failed', isError: true });
                      } finally {
                        setSyncingId(null);
                      }
                    }}
                    title="Stream and index your entire lifetime game history in the background"
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-medium flex items-center gap-1"
                  >
                    All History
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(`Disconnect ${a.username} (${a.platform})? Existing analyzed games will remain.`)) return;
                      await api.deleteAccount(a.id);
                      load();
                    }}
                    className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-300 cursor-pointer"
                    title="Disconnect account"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. Board Craft, Sound, Haptics & Post-Game Notifications */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="surface-1 rounded-xl p-4 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">Appearance &amp; Board Theme</div>
          {onChangeUiTheme && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onChangeUiTheme('dark')}
                className={`py-2 px-3 rounded-lg border text-xs font-medium flex items-center justify-center gap-2 transition cursor-pointer ${
                  uiTheme === 'dark' ? 'border-emerald-400 bg-emerald-500/12 text-emerald-300' : 'border-white/10 surface-2 text-slate-400 hover:text-white'
                }`}
              >
                <Moon className="w-3.5 h-3.5" /> Dark
              </button>
              <button
                type="button"
                onClick={() => onChangeUiTheme('light')}
                className={`py-2 px-3 rounded-lg border text-xs font-medium flex items-center justify-center gap-2 transition cursor-pointer ${
                  uiTheme === 'light' ? 'border-emerald-400 bg-emerald-500/12 text-emerald-300' : 'border-white/10 surface-2 text-slate-400 hover:text-white'
                }`}
              >
                <Sun className="w-3.5 h-3.5" /> Light
              </button>
            </div>
          )}
          <div className="grid grid-cols-3 gap-2">
            {([
              ['walnut', 'Walnut', '#f0d9b5', '#b58863'],
              ['sage', 'Classic Green', '#ebecd0', '#739552'],
              ['slate', 'Slate', '#dee3e6', '#788a9b'],
            ] as Array<[BoardTheme, string, string, string]>).map(([id, name, c1, c2]) => (
              <button
                key={id}
                type="button"
                onClick={async () => {
                  const p = await api.updateProfile({ board_theme: id });
                  onProfileUpdated(p);
                }}
                className={`p-2 rounded-lg border text-center transition ${
                  profile?.board_theme === id ? 'border-emerald-400 bg-emerald-500/10' : 'border-white/10 surface-2'
                }`}
              >
                <div className="w-full h-7 rounded overflow-hidden grid grid-cols-2 mb-1.5">
                  <div style={{ background: c1 }} />
                  <div style={{ background: c2 }} />
                </div>
                <span className="text-xs font-medium">{name}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between pt-1 text-xs">
            <span>Procedural Wood Foley Sound</span>
            <input
              type="checkbox"
              checked={Boolean(profile?.sound_enabled)}
              onChange={async (e) => {
                const p = await api.updateProfile({ sound_enabled: e.target.checked });
                onProfileUpdated(p);
              }}
              className="accent-emerald-500 w-4 h-4"
            />
          </div>
          <div className="flex items-center justify-between text-xs">
            <span>Mobile Haptics (Vibrate)</span>
            <input
              type="checkbox"
              checked={Boolean(profile?.haptics_enabled)}
              onChange={async (e) => {
                const p = await api.updateProfile({ haptics_enabled: e.target.checked });
                onProfileUpdated(p);
              }}
              className="accent-emerald-500 w-4 h-4"
            />
          </div>
          <div className="pt-2 border-t border-white/[0.06] space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-300">Sensory Reward Policy</span>
              <select
                value={profile?.sensory_policy || 'auto'}
                onChange={async (e) => {
                  const p = await api.updateProfile({ sensory_policy: e.target.value });
                  onProfileUpdated(p);
                }}
                className="px-2 py-1 rounded-md bg-[#0d1017] border border-white/10 text-[11px] text-emerald-300"
              >
                <option value="auto">Auto Co-Optimize (Bandit)</option>
                <option value="tactile_zen">Pin: Tactile Zen</option>
                <option value="harmonic_combo">Pin: Harmonic Combo</option>
                <option value="crisp_kinetic">Pin: Crisp Kinetic</option>
                <option value="affirmative_glow">Pin: Affirmative Glow</option>
              </select>
            </div>
            <div className="flex items-center justify-between text-xs gap-3">
              <span className="text-slate-300">Reward Intensity Cap</span>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={30}
                  max={100}
                  step={5}
                  value={Math.round((profile?.sensory_intensity_cap ?? 0.9) * 100)}
                  onChange={async (e) => {
                    const p = await api.updateProfile({ sensory_intensity_cap: Number(e.target.value) / 100 });
                    onProfileUpdated(p);
                  }}
                  className="w-24 accent-emerald-400"
                />
                <span className="font-mono text-[11px] text-emerald-300 tabular-nums w-8 text-right">
                  {Math.round((profile?.sensory_intensity_cap ?? 0.9) * 100)}%
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="surface-1 rounded-xl p-4 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
            <Bell className="w-3.5 h-3.5 text-emerald-400" /> Zero-Touch Automation &amp; Alerts
          </div>
          {[
            ['auto_sync_enabled', 'Auto-poll Lichess / Chess.com in background'],
            ['auto_analyze_enabled', 'Auto-analyze every new game without asking'],
            ['auto_extract_puzzles', 'Auto-extract Personal Puzzles & Rescues'],
          ].map(([k, lbl]) => (
            <label key={k} className="flex items-center justify-between text-xs cursor-pointer">
              <span className="text-slate-300">{lbl}</span>
              <input
                type="checkbox"
                checked={settings[k] === 'true'}
                onChange={async (e) => {
                  const s = await api.updateSettings({ [k]: e.target.checked });
                  setSettings(s);
                }}
                className="accent-emerald-500 w-4 h-4"
              />
            </label>
          ))}
          <div className="pt-1">
            <button
              type="button"
              disabled={notifPerm === 'denied' || notifPerm === 'unsupported'}
              onClick={async () => {
                if (typeof Notification !== 'undefined') {
                  const p = await Notification.requestPermission();
                  setNotifPerm(p);
                }
              }}
              className="w-full py-2 rounded-lg surface-2 hover:bg-white/10 disabled:opacity-55 text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
            >
              <Bell className="w-3.5 h-3.5 text-emerald-400" />
              {notifPerm === 'granted'
                ? 'Post-Game Browser Notifications Active ✓'
                : notifPerm === 'denied'
                  ? 'Notifications Blocked in Browser Settings'
                  : notifPerm === 'unsupported'
                    ? 'Browser Notifications Unavailable'
                    : 'Enable Post-Game Push Notifications'}
            </button>
          </div>
        </div>
      </div>

      {/* 3. Optional Grounded AI / LLM Coach (OpenAI, Claude, Gemini, OpenRouter, or Ollama) */}
      <div className="surface-1 rounded-xl p-4 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-violet-300 flex items-center gap-1.5">
          <Bot className="w-4 h-4" /> AI Position Coach &amp; LLM Settings (BYOK — Saved Privately to Your Account)
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <select
            value={settings.llm_provider || 'none'}
            onChange={(e) => {
              const p = e.target.value;
              const presets: Record<string, { url: string; model: string }> = {
                openai: { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
                anthropic: { url: 'https://api.anthropic.com', model: 'claude-sonnet-4-20250514' },
                gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
                openrouter: { url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4' },
                ollama: { url: 'http://localhost:11434', model: 'llama3.2' },
                openai_compatible: { url: settings.llm_base_url || 'https://api.openai.com/v1', model: settings.llm_model || 'gpt-4o-mini' },
              };
              const pr = presets[p];
              setSettings((s) => ({
                ...s,
                llm_provider: p,
                ...(pr ? { llm_base_url: pr.url, llm_model: pr.model } : {}),
              }));
            }}
            className="px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs text-white"
          >
            <option value="none">Built-in Coach (Offline)</option>
            <option value="openai">OpenAI (GPT-4o / o3)</option>
            <option value="anthropic">Anthropic (Claude)</option>
            <option value="gemini">Google Gemini</option>
            <option value="openrouter">OpenRouter</option>
            <option value="ollama">Local Ollama</option>
            <option value="openai_compatible">Custom OpenAI-Compatible API</option>
          </select>
          <input
            type="text"
            value={settings.llm_base_url || ''}
            onChange={(e) => setSettings((s) => ({ ...s, llm_base_url: e.target.value }))}
            placeholder="https://api.openai.com/v1"
            className="px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs text-white"
          />
          <input
            type="text"
            value={settings.llm_model || ''}
            onChange={(e) => setSettings((s) => ({ ...s, llm_model: e.target.value }))}
            placeholder="gpt-4o-mini / claude-sonnet-4-20250514"
            className="px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs text-white"
          />
          <input
            type="password"
            value={settings.llm_api_key || ''}
            onChange={(e) => setSettings((s) => ({ ...s, llm_api_key: e.target.value }))}
            placeholder="API key (sk-..., sk-ant-..., AIza...)"
            className="px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs text-white"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              setLlmStatus('Testing connection…');
              try {
                await api.updateSettings({
                  llm_provider: settings.llm_provider,
                  llm_base_url: settings.llm_base_url,
                  llm_model: settings.llm_model,
                  llm_api_key: settings.llm_api_key,
                });
                const r = await api.testLlm();
                setLlmStatus(r.ok === false ? `Error: ${r.message}` : r.message);
              } catch (err: any) {
                setLlmStatus(`Error: ${err?.message || 'Could not test AI coach.'}`);
              }
            }}
            className="px-3.5 py-1.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/35 text-violet-200 text-xs font-semibold cursor-pointer"
          >
            Save &amp; Test Coach
          </button>
          {llmStatus && (
            <span className={`text-xs flex items-center gap-1 ${llmStatus.startsWith('Error:') ? 'text-rose-300' : 'text-slate-300'}`}>
              {!llmStatus.startsWith('Error:') && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
              {llmStatus}
            </span>
          )}
        </div>
      </div>

      {/* 4. Polyglot .bin Opening Book Upload */}
      <div className="surface-1 rounded-xl p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5 text-amber-300" /> Polyglot (.bin) Opening Books
          </span>
          <label className="px-3 py-1.5 rounded-lg surface-2 hover:bg-white/10 text-xs font-medium text-slate-200 cursor-pointer flex items-center gap-1.5">
            <Upload className="w-3.5 h-3.5" /> Upload .bin
            <input type="file" accept=".bin" onChange={handleUploadBook} className="hidden" />
          </label>
        </div>
        {books.length === 0 ? (
          <div className="text-xs text-slate-400">No custom Polyglot .bin books uploaded (Personal Book + Lichess Explorer + ECO Encyclopedia work automatically).</div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {books.map((b) => (
              <span key={b.id} className="px-2.5 py-1 rounded-lg surface-2 text-xs font-mono text-slate-300">
                {b.name} ({(b.size_bytes / 1024).toFixed(0)} KB)
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
