import React, { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Brain,
  CheckCircle2,
  Database,
  Download,
  HelpCircle,
  Home,
  Loader2,
  MessageSquarePlus,
  Moon,
  Settings,
  Shield,
  Sparkles,
  Sun,
  Swords,
  Trophy,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import type { AchievementItem, LiveEvent } from '../types/chess';
import { InfoTooltip } from './InfoTooltip';

export type NavTab = 'home' | 'database' | 'analyzer' | 'trainer' | 'play' | 'spar' | 'openings' | 'insights' | 'achievements' | 'settings' | 'admin';

interface LayoutProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  isAdmin?: boolean;
  openFeedbackCount?: number;
  dueCount: number;
  unseenBriefings: number;
  unseenAchievements?: number;
  syncStatus: {
    is_syncing: boolean;
    sync_progress?: { platform: string; username: string; fetched: number; inserted: number; full_history: boolean } | null;
    currently_analyzing: string | null;
    pending_analysis: number;
  } | null;
  soundEnabled: boolean;
  onToggleSound: () => void;
  uiTheme?: 'dark' | 'light';
  onToggleUiTheme?: () => void;
  saveState?: 'saved' | 'saving' | 'error';
  lastSavedAt?: number | null;
  onOpenGuide?: () => void;
  onOpenFeedback?: () => void;
  toastEvent: LiveEvent | null;
  onDismissToast: () => void;
  achievementToast?: AchievementItem[] | null;
  onDismissAchievementToast?: () => void;
  onOpenGame: (gameId: string) => void;
  children: React.ReactNode;
}

function formatSavedAgo(ts?: number | null, nowMs?: number): string {
  if (!ts) return 'Local SQLite';
  const diff = Math.max(0, (nowMs || Date.now()) - ts);
  if (diff < 20_000) return 'just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export const Layout: React.FC<LayoutProps> = ({
  activeTab,
  onSelectTab,
  isAdmin = false,
  openFeedbackCount = 0,
  dueCount,
  unseenBriefings,
  unseenAchievements = 0,
  syncStatus,
  soundEnabled,
  onToggleSound,
  uiTheme = 'dark',
  onToggleUiTheme,
  saveState = 'saved',
  lastSavedAt = null,
  onOpenGuide,
  onOpenFeedback,
  toastEvent,
  onDismissToast,
  achievementToast = null,
  onDismissAchievementToast,
  onOpenGame,
  children,
}) => {
  const [isOffline, setIsOffline] = useState(typeof navigator !== 'undefined' ? !navigator.onLine : false);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [clockTick, setClockTick] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setClockTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onOff = () => setIsOffline(true);
    const onOn = () => setIsOffline(false);
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener('offline', onOff);
    window.addEventListener('online', onOn);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => {
      window.removeEventListener('offline', onOff);
      window.removeEventListener('online', onOn);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
    };
  }, []);

  const navItems: Array<{
    id: NavTab;
    label: string;
    short: string;
    icon: React.ReactNode;
    badge?: number;
    badgeTitle?: string;
    badgeBody?: string;
  }> = [
    {
      id: 'home',
      label: 'Home',
      short: 'Home',
      icon: <Home className="w-[18px] h-[18px]" />,
      badge: unseenBriefings || undefined,
      badgeTitle: `${unseenBriefings} Unread Briefing${unseenBriefings === 1 ? '' : 's'}`,
      badgeBody: 'Newly analyzed games you have not opened yet.',
    },
    {
      id: 'trainer',
      label: 'Train',
      short: 'Train',
      icon: <Brain className="w-[18px] h-[18px]" />,
      badge: dueCount || undefined,
      badgeTitle: `${dueCount} Due Drill${dueCount === 1 ? '' : 's'}`,
      badgeBody: 'Personal puzzles and opening lines ready for review.',
    },
    { id: 'database', label: 'Games', short: 'Games', icon: <Database className="w-[18px] h-[18px]" /> },
    { id: 'play', label: 'Play', short: 'Play', icon: <Swords className="w-[18px] h-[18px]" /> },
    { id: 'openings', label: 'Openings', short: 'Book', icon: <BookOpen className="w-[18px] h-[18px]" /> },
    { id: 'insights', label: 'Insights', short: 'Insights', icon: <Activity className="w-[18px] h-[18px]" /> },
    {
      id: 'achievements',
      label: 'Trophies',
      short: 'Trophies',
      icon: <Trophy className="w-[18px] h-[18px]" />,
      badge: unseenAchievements || undefined,
      badgeTitle: `${unseenAchievements} New Troph${unseenAchievements === 1 ? 'y' : 'ies'}`,
      badgeBody: 'Newly unlocked achievements.',
    },
    { id: 'settings', label: 'Setup', short: 'Setup', icon: <Settings className="w-[18px] h-[18px]" /> },
    ...(isAdmin
      ? [
          {
            id: 'admin' as NavTab,
            label: 'Admin',
            short: 'Admin',
            icon: <Shield className="w-[18px] h-[18px] text-amber-400" />,
            badge: openFeedbackCount || undefined,
            badgeTitle: `${openFeedbackCount} Open Feedback Report${openFeedbackCount === 1 ? '' : 's'}`,
            badgeBody: 'User bug reports and feedback waiting in the Admin Console.',
          },
        ]
      : []),
  ];

  const mobileTabs = navItems.slice(0, 5);

  const isWorking = Boolean(syncStatus?.is_syncing || syncStatus?.currently_analyzing || (syncStatus?.pending_analysis || 0) > 0);

  return (
    <div className="h-[100dvh] w-full flex flex-col md:flex-row bg-[#0b0d11] text-[#eef1f6] overflow-hidden">
      {/* Desktop Left Sidebar */}
      <aside className="hidden md:flex md:flex-col w-56 shrink-0 bg-[#10131a] border-r border-white/[0.06] px-3 py-4 justify-between select-none">
        <div>
          <button
            type="button"
            onClick={() => onSelectTab('home')}
            className="w-full flex items-center gap-2.5 px-2.5 py-2 mb-6 rounded-xl hover:bg-white/[0.04] transition text-left cursor-pointer"
          >
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-emerald-400 to-emerald-600 flex items-center justify-center text-slate-950 font-extrabold text-sm shadow-inner">
              P
            </div>
            <span className="font-semibold text-[15px] tracking-tight text-white">Pavlov</span>
          </button>

          <nav className="space-y-0.5">
            {navItems.map((item) => {
              const active = activeTab === item.id || (item.id === 'database' && activeTab === 'analyzer');
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-[14px] font-medium transition cursor-pointer ${
                    active
                      ? 'bg-white/[0.08] text-white'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04]'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    {item.icon}
                    {item.label}
                  </span>
                  {item.badge ? (
                    item.badgeBody ? (
                      <InfoTooltip hoverOnly title={item.badgeTitle} body={item.badgeBody}>
                        <span className="text-xs font-mono font-semibold tabular-nums text-emerald-300">
                          {item.badge}
                        </span>
                      </InfoTooltip>
                    ) : (
                      <span className="text-xs font-mono font-semibold tabular-nums text-emerald-300">
                        {item.badge}
                      </span>
                    )
                  ) : null}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2 pt-3 border-t border-white/[0.06]">
          {isWorking && (
            <div className="px-2.5 py-2 rounded-lg bg-white/[0.04] text-xs text-slate-300 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 text-emerald-400 animate-spin shrink-0" />
              <span className="truncate tabular-nums">
                {syncStatus?.is_syncing
                  ? syncStatus.sync_progress?.fetched
                    ? `Syncing (${syncStatus.sync_progress.fetched})…`
                    : 'Syncing…'
                  : `Analyzing ${(syncStatus?.pending_analysis || 0) + (syncStatus?.currently_analyzing ? 1 : 0)}…`}
              </span>
            </div>
          )}

          {installPrompt && (
            <button
              type="button"
              onClick={async () => {
                installPrompt.prompt();
                await installPrompt.userChoice;
                setInstallPrompt(null);
              }}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-200 text-xs font-medium transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Install App
            </button>
          )}

          <div className="flex items-center justify-between px-2 py-1 text-xs text-slate-400">
            <InfoTooltip
              title="Local Auto-Save"
              body={`All games, reviews, and schedules save automatically to your local database (${formatSavedAgo(lastSavedAt, clockTick)}).`}
            >
              <span className="flex items-center gap-1.5">
                {saveState === 'saving' ? (
                  <Loader2 className="w-3 h-3 text-cyan-400 animate-spin shrink-0" />
                ) : (
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isOffline ? 'bg-amber-400' : saveState === 'error' ? 'bg-rose-400' : 'bg-emerald-400'
                    }`}
                  />
                )}
                <span>{isOffline ? 'Offline' : saveState === 'saving' ? 'Saving…' : 'Saved'}</span>
              </span>
            </InfoTooltip>
            <div className="flex items-center gap-0.5">
              {onToggleUiTheme && (
                <button
                  type="button"
                  onClick={onToggleUiTheme}
                  title={uiTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  aria-label={uiTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                  className="p-1.5 rounded-md hover:bg-white/[0.07] text-slate-400 hover:text-amber-300 transition cursor-pointer"
                >
                  {uiTheme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </button>
              )}
              {onOpenFeedback && (
                <button
                  type="button"
                  onClick={onOpenFeedback}
                  className="p-1.5 rounded-md hover:bg-white/[0.07] text-slate-400 hover:text-amber-300 transition cursor-pointer"
                  aria-label="Send Feedback"
                  title="Send feedback or report an issue"
                >
                  <MessageSquarePlus className="w-4 h-4" />
                </button>
              )}
              {onOpenGuide && (
                <button
                  type="button"
                  onClick={onOpenGuide}
                  title="Quick-start guide"
                  className="p-1.5 rounded-md hover:bg-white/[0.07] text-slate-400 hover:text-emerald-300 transition cursor-pointer"
                >
                  <HelpCircle className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onToggleSound}
                title={soundEnabled ? 'Mute sounds' : 'Unmute sounds'}
                className="p-1.5 rounded-md hover:bg-white/[0.07] text-slate-400 hover:text-white transition cursor-pointer"
              >
                {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4 text-slate-500" />}
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Top Header */}
      <header className="md:hidden safe-pt shrink-0 h-13 px-3 bg-[#10131a]/95 backdrop-blur border-b border-white/[0.07] flex items-center justify-between">
        <button
          type="button"
          onClick={() => onSelectTab('home')}
          className="flex items-center gap-2"
        >
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-emerald-400 to-emerald-600 flex items-center justify-center text-slate-950 font-extrabold text-xs">
            P
          </div>
          <span className="font-semibold text-sm tracking-tight text-white">Pavlov</span>
        </button>

        <div className="flex items-center gap-1.5">
          {isOffline && (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[11px] border border-amber-500/25">
              <WifiOff className="w-3 h-3" /> Offline
            </span>
          )}
          {isWorking && (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.05] text-slate-300 text-[11px] border border-white/[0.08] tabular-nums">
              <Loader2 className="w-3 h-3 text-emerald-400 animate-spin" />
              {syncStatus?.is_syncing
                ? syncStatus.sync_progress?.fetched
                  ? `${syncStatus.sync_progress.fetched}`
                  : 'Sync'
                : `${(syncStatus?.pending_analysis || 0) + (syncStatus?.currently_analyzing ? 1 : 0)}`}
            </span>
          )}
          {!isOffline && !isWorking && (
            <InfoTooltip
              title="Continuous Local Auto-Save"
              body="All drill progress, FSRS intervals, games, and settings save automatically to your local SQLite database after every action."
            >
              <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 text-[10.5px] border border-emerald-500/20">
                {saveState === 'saving' ? (
                  <Loader2 className="w-3 h-3 animate-spin text-cyan-300" />
                ) : (
                  <CheckCircle2 className="w-3 h-3" />
                )}
                {saveState === 'saving' ? 'Saving' : 'Saved'}
              </span>
            </InfoTooltip>
          )}
          {onToggleUiTheme && (
            <button
              type="button"
              onClick={onToggleUiTheme}
              className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-white/[0.06] text-slate-300 hover:text-amber-300"
              aria-label={uiTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={uiTheme === 'dark' ? 'Light mode' : 'Dark mode'}
            >
              {uiTheme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => onSelectTab('insights')}
            className={`w-9 h-9 flex items-center justify-center rounded-lg ${
              activeTab === 'insights' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-300 hover:bg-white/[0.06] hover:text-emerald-300'
            }`}
            aria-label="Insights"
            title="Insights"
          >
            <Activity className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('achievements')}
            className={`relative w-9 h-9 flex items-center justify-center rounded-lg ${
              activeTab === 'achievements' ? 'bg-amber-500/20 text-amber-300' : 'text-slate-300 hover:bg-white/[0.06] hover:text-amber-300'
            }`}
            aria-label="Trophies"
          >
            <Trophy className="w-4 h-4" />
            {unseenAchievements > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-400" />
            )}
          </button>
          {onOpenFeedback && (
            <button
              type="button"
              onClick={onOpenFeedback}
              className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-white/[0.06] text-amber-300"
              aria-label="Send Feedback"
              title="Report Issue / Feedback"
            >
              <MessageSquarePlus className="w-4 h-4" />
            </button>
          )}
          {onOpenGuide && (
            <button
              type="button"
              onClick={onOpenGuide}
              className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-white/[0.06] text-slate-300 hover:text-emerald-300"
              aria-label="Open Guide"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleSound}
            className="w-10 h-10 flex items-center justify-center rounded-lg hover:bg-white/[0.06] text-slate-300"
            aria-label="Toggle Sound"
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4 text-slate-500" />}
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => onSelectTab('admin')}
              className={`relative w-9 h-9 flex items-center justify-center rounded-lg ${
                activeTab === 'admin'
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'text-amber-300/80 hover:bg-white/[0.06] hover:text-amber-300'
              }`}
              aria-label="Admin Console"
              title="Admin Console"
            >
              <Shield className="w-4 h-4" />
              {openFeedbackCount > 0 && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-400" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => onSelectTab('settings')}
            className={`w-10 h-10 flex items-center justify-center rounded-lg ${
              activeTab === 'settings' ? 'bg-white/10 text-white' : 'text-slate-400 hover:bg-white/[0.06]'
            }`}
            aria-label="Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Scrollable Content Region */}
      <main className="flex-1 min-w-0 overflow-y-auto overscroll-y-contain relative">
        {/* Live Achievement Unlocked Celebration Toast */}
        {achievementToast && achievementToast.length > 0 && (
          <div className="sticky top-2 z-40 px-3 sm:px-6 pt-2 pointer-events-none">
            <div className="max-w-xl mx-auto pointer-events-auto rounded-xl px-4 py-3 shadow-2xl bg-[#18151f]/95 backdrop-blur-md border border-amber-400/45 flex items-center justify-between gap-3 animate-caissa-pop">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-amber-400/20 border border-amber-400/40 flex items-center justify-center shrink-0">
                  <Trophy className="w-4.5 h-4.5 text-amber-300" />
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                    Achievement Unlocked! {achievementToast.length > 1 ? `(+${achievementToast.length})` : ''}
                  </div>
                  <div className="text-xs font-semibold text-white truncate mt-0.5">
                    {achievementToast[0].title}{' '}
                    <span className="text-amber-200 font-mono font-normal">+{achievementToast[0].points} pts</span>
                  </div>
                  <div className="text-[11px] text-slate-300 truncate">{achievementToast[0].description}</div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    onSelectTab('achievements');
                    onDismissAchievementToast?.();
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs transition"
                >
                  Trophies
                </button>
                <button
                  type="button"
                  onClick={() => onDismissAchievementToast?.()}
                  className="p-1 text-slate-400 hover:text-white"
                  aria-label="Dismiss"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Live Zero-Touch Post-Game Briefing Toast */}
        {toastEvent && toastEvent.type === 'analysis_complete' && (
          <div className="sticky top-2 z-40 px-3 sm:px-6 pt-2 pointer-events-none">
            <div className="max-w-xl mx-auto pointer-events-auto surface-3 rounded-xl px-3.5 py-2.5 shadow-2xl border border-emerald-500/35 flex items-center justify-between gap-3 animate-caissa-pop">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  Post-Game Briefing Ready · {toastEvent.accuracy}% acc
                </div>
                <div className="text-xs text-slate-200 truncate mt-0.5">{toastEvent.headline}</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    onOpenGame(toastEvent.game_id);
                    onDismissToast();
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition"
                >
                  Inspect
                </button>
                <button
                  type="button"
                  onClick={onDismissToast}
                  className="p-1 text-slate-400 hover:text-white"
                  aria-label="Dismiss"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        <div
          className={`${
            activeTab === 'analyzer' || activeTab === 'trainer'
              ? 'w-full max-w-[2200px] mx-auto pb-24 md:pb-4'
              : activeTab === 'home' || activeTab === 'database' || activeTab === 'settings' || activeTab === 'achievements'
                ? 'max-w-[1140px] mx-auto pb-24 md:pb-12'
                : 'max-w-[1440px] mx-auto pb-24 md:pb-10'
          }`}
        >
          {children}
        </div>
      </main>

      {/* Mobile Bottom Tab Bar (Thumb-Zone >=44px targets!) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#10131a]/95 backdrop-blur-md border-t border-white/[0.08] safe-pb">
        <div className="grid grid-cols-5">
          {mobileTabs.map((item) => {
            const active = activeTab === item.id || (item.id === 'database' && activeTab === 'analyzer');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative min-h-[54px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium transition ${
                  active ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {item.icon}
                <span>{item.short}</span>
                {item.badge ? (
                  <span className="absolute top-1.5 right-1/2 translate-x-4 min-w-[16px] h-4 px-1 rounded-full bg-emerald-500 text-slate-950 text-[9.5px] font-bold flex items-center justify-center tabular-nums">
                    {item.badge > 99 ? '99+' : item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
