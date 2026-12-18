import React, { useCallback, useEffect, useState } from 'react';
import { api, subscribeLiveEvents, type AuthUser } from './api/client';
import { AuthGate } from './components/AuthGate';
import { FeedbackModal } from './components/FeedbackModal';
import { Layout, type NavTab } from './components/Layout';
import { OnboardingModal } from './components/OnboardingModal';
import { AchievementsPage } from './pages/AchievementsPage';
import { AdminPage } from './pages/AdminPage';
import { DashboardPage } from './pages/DashboardPage';
import { DatabasePage } from './pages/DatabasePage';
import { GameAnalyzerPage } from './pages/GameAnalyzerPage';
import { InsightsPage } from './pages/InsightsPage';
import { OpeningsPage } from './pages/OpeningsPage';
import { SettingsPage } from './pages/SettingsPage';
import { PlayPage } from './pages/PlayPage';
import { LiveGame } from './pages/LiveGame';
import { play, type ActiveGame } from './api/play';
import { SparringPage, type SparringSeed } from './pages/SparringPage';
import { TrainerPage } from './pages/TrainerPage';
import type { AchievementItem, LearnerProfile, LiveEvent } from './types/chess';
import { soundEngine } from './utils/sound';

const VALID_TABS: NavTab[] = ['home', 'database', 'analyzer', 'trainer', 'play', 'spar', 'openings', 'insights', 'achievements', 'settings', 'admin'];

function parseHashRoute(): { tab: NavTab; gameId: string | null } {
  try {
    const raw = window.location.hash.replace(/^#\/?/, '').trim();
    if (!raw) return { tab: 'home', gameId: null };
    const [first, second] = raw.split('/');
    if (first === 'analyzer' && second) {
      return { tab: 'analyzer', gameId: decodeURIComponent(second) };
    }
    if ((VALID_TABS as string[]).includes(first) && first !== 'analyzer') {
      return { tab: first as NavTab, gameId: null };
    }
  } catch {
    // ignore malformed hash
  }
  return { tab: 'home', gameId: null };
}

export function App() {
  const initialRoute = parseHashRoute();
  const [authLoading, setAuthLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTabState] = useState<NavTab>(initialRoute.tab);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(initialRoute.gameId);
  const [selectedGamePly, setSelectedGamePly] = useState<number | null>(null);
  const [exploreSeed, setExploreSeed] = useState<{ fen: string; orientation: 'white' | 'black'; tick: number } | null>(null);
  const [practiceRep, setPracticeRep] = useState(false);
  const [liveGame, setLiveGame] = useState<ActiveGame | null>(null);
  useEffect(() => {
    if (!authUser || liveGame) return;
    let stale = false;
    const recover = () => {
      play.status().then(({ username, gameId }) => {
        if (!stale && username && gameId) setLiveGame({ username, gameId });
      }).catch(() => {});
    };
    recover();
    window.addEventListener('focus', recover);
    return () => { stale = true; window.removeEventListener('focus', recover); };
  }, [authUser, liveGame]);

  const [sparringSeed, setSparringSeed] = useState<SparringSeed | null>(null);
  const [motifBankSeed, setMotifBankSeed] = useState<{ theme: string; tick: number } | null>(null);
  const [repertoireSeed, setRepertoireSeed] = useState<{ repId: string | null; tick: number } | null>(null);

  const setActiveTab = useCallback((nextTab: NavTab, gameIdOverride?: string | null) => {
    setActiveTabState(nextTab);
    try {
      const targetHash =
        nextTab === 'analyzer' && (gameIdOverride || selectedGameId)
          ? `#analyzer/${encodeURIComponent(gameIdOverride || selectedGameId || '')}`
          : `#${nextTab}`;
      if (window.location.hash !== targetHash) {
        window.history.pushState(null, '', targetHash);
      }
    } catch {
      // ignore history errors
    }
  }, [selectedGameId]);

  useEffect(() => {
    const onHash = () => {
      const parsed = parseHashRoute();
      setActiveTabState(parsed.tab);
      if (parsed.gameId) setSelectedGameId(parsed.gameId);
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
    };
  }, []);
  const [profile, setProfile] = useState<LearnerProfile | null>(null);
  const [syncStatus, setSyncStatus] = useState<{
    is_syncing: boolean;
    sync_progress?: { platform: string; username: string; fetched: number; inserted: number; full_history: boolean } | null;
    currently_analyzing: string | null;
    pending_analysis: number;
  } | null>(null);
  const [dueCount, setDueCount] = useState(0);
  const [unseenBriefings, setUnseenBriefings] = useState(0);
  const [unseenAchievements, setUnseenAchievements] = useState(0);
  const [openFeedbackCount, setOpenFeedbackCount] = useState(0);
  const [trophyStats, setTrophyStats] = useState<{ unlocked: number; total: number } | null>(null);
  const [toastEvent, setToastEvent] = useState<LiveEvent | null>(null);
  const [achievementToast, setAchievementToast] = useState<AchievementItem[] | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [showFeedback, setShowFeedback] = useState(false);
  const [uiTheme, setUiTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('pavlov_theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('light', uiTheme === 'light');
    root.classList.toggle('dark', uiTheme === 'dark');
    try {
      localStorage.setItem('pavlov_theme', uiTheme);
    } catch {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', uiTheme === 'light' ? '#f6f5f1' : '#0b0d11');
    }
  }, [uiTheme]);

  const handleToggleUiTheme = () => setUiTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => {
    try {
      return localStorage.getItem('caissa_onboarding_v1') !== 'seen';
    } catch {
      return false;
    }
  });

  const handleCloseOnboarding = () => {
    setShowOnboarding(false);
    try {
      localStorage.setItem('caissa_onboarding_v1', 'seen');
    } catch {}
    api.updateSettings({ onboarding_seen: true }).catch(() => {});
  };

  const markSaved = useCallback((ts?: number) => {
    setSaveState('saved');
    setLastSavedAt(ts || Date.now());
  }, []);

  const syncHeaderCounters = useCallback(async () => {
    try {
      const [p, st, q, b, ach] = await Promise.all([
        api.getProfile(),
        api.getSyncStatus(),
        api.getQueue('all', '', false),
        api.getBriefings(6),
        api.getAchievements(),
      ]);
      setProfile(p);
      if (p.progress?.last_saved_at) {
        setLastSavedAt((prev) => Math.max(prev || 0, p.progress!.last_saved_at));
      }
      soundEngine.soundEnabled = Boolean(p.sound_enabled);
      soundEngine.hapticsEnabled = Boolean(p.haptics_enabled);
      setSyncStatus(st);
      setDueCount(q.counts.due_total);
      setUnseenBriefings(b.unseen_count);
      setUnseenAchievements(ach.summary.unseen_count);
      setTrophyStats({ unlocked: ach.summary.unlocked_count, total: ach.summary.total_count });
    } catch {
      // gracefully degrade if offline
    }
  }, []);

  useEffect(() => {
    api
      .getAuthMe()
      .then((res) => {
        setNeedsSetup(res.needs_setup);
        setAuthUser(res.authenticated ? res.user : null);
      })
      .catch(() => {
        setAuthUser(null);
      })
      .finally(() => setAuthLoading(false));
  }, []);

  useEffect(() => {
    if (!authUser) return;
    syncHeaderCounters();
    api
      .getSettings()
      .then((s) => {
        if (s?.onboarding_seen === 'false') {
          setShowOnboarding(true);
        }
      })
      .catch(() => {});
    if (authUser.role === 'admin') {
      api
        .listAdminFeedback()
        .then((fb) => setOpenFeedbackCount(fb.open_count || 0))
        .catch(() => {});
    } else if (activeTab === 'admin') {
      setActiveTab('home');
    }
    const timer = setInterval(() => {
      api.getSyncStatus().then(setSyncStatus).catch(() => {});
    }, 10000);
    return () => clearInterval(timer);
  }, [authUser, syncHeaderCounters]);

  // Real-time SSE stream for instant post-game analysis notifications!
  useEffect(() => {
    if (!authUser) return;
    const unsub = subscribeLiveEvents((ev) => {
      if (ev.type === 'sync_progress') {
        setSyncStatus((prev) => ({
          is_syncing: true,
          currently_analyzing: prev?.currently_analyzing ?? null,
          pending_analysis: prev?.pending_analysis ?? 0,
          sync_progress: {
            platform: ev.platform,
            username: ev.username,
            fetched: ev.fetched || 0,
            inserted: ev.inserted || 0,
            full_history: Boolean(ev.full_history),
          },
        }));
        if ((ev.fetched || 0) % 150 === 0) {
          setRefreshTick((t) => t + 1);
        }
      }
      if (ev.type === 'analysis_started' || ev.type === 'sync_started' || ev.type === 'sync_complete') {
        api.getSyncStatus().then(setSyncStatus).catch(() => {});
        if (ev.type === 'sync_complete') {
          setRefreshTick((t) => t + 1);
          syncHeaderCounters();
        }
      }
      if (ev.type === 'achievement_unlocked' && Array.isArray(ev.achievements) && ev.achievements.length > 0) {
        setAchievementToast(ev.achievements);
        soundEngine.playAchievementUnlock();
        syncHeaderCounters();
      }
      if (ev.type === 'analysis_complete') {
        setToastEvent(ev);
        setRefreshTick((t) => t + 1);
        syncHeaderCounters();
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            new Notification(`Pavlov: ${ev.accuracy}% acc (${ev.opening})`, {
              body: ev.headline || 'Your post-game briefing and drills are ready.',
              icon: '/icons/icon-192.png',
            });
          } catch {
            // ignore on browsers requiring SW registration
          }
        }
      }
    });
    return unsub;
  }, [authUser, syncHeaderCounters]);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthUser(null);
    setProfile(null);
    setSyncStatus(null);
    setActiveTab('home');
  };

  const handleOpenGame = (gameId: string, ply?: number) => {
    setSelectedGameId(gameId);
    setSelectedGamePly(typeof ply === 'number' ? ply : null);
    setActiveTab('analyzer', gameId);
  };

  const handleToggleSound = async () => {
    const next = !(profile?.sound_enabled ?? 1);
    soundEngine.soundEnabled = next;
    setSaveState('saving');
    try {
      const p = await api.updateProfile({ sound_enabled: next });
      setProfile(p);
      markSaved();
    } catch {
      setSaveState('error');
      setProfile((prev) => (prev ? { ...prev, sound_enabled: next ? 1 : 0 } : prev));
    }
  };

  const boardTheme = profile?.board_theme || 'walnut';

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center text-sm">
        Loading Pavlov…
      </div>
    );
  }

  if (!authUser) {
    return (
      <AuthGate
        needsSetup={needsSetup}
        onAuthenticated={(u) => {
          setNeedsSetup(false);
          setAuthUser(u);
          setRefreshTick((t) => t + 1);
        }}
      />
    );
  }

  if (liveGame) {
    return <LiveGame game={liveGame} theme={boardTheme} onFinish={id => {
      setLiveGame(null);
      if (id) {
        setRefreshTick(n => n + 1);
        handleOpenGame(id);
      } else setActiveTab('play');
    }}/>;
  }

  return (
    <Layout
      activeTab={activeTab}
      onSelectTab={(t) => setActiveTab(t)}
      isAdmin={authUser.role === 'admin'}
      openFeedbackCount={openFeedbackCount}
      dueCount={dueCount}
      unseenBriefings={unseenBriefings}
      unseenAchievements={unseenAchievements}
      syncStatus={syncStatus}
      soundEnabled={Boolean(profile?.sound_enabled ?? 1)}
      onToggleSound={handleToggleSound}
      uiTheme={uiTheme}
      onToggleUiTheme={handleToggleUiTheme}
      saveState={saveState}
      lastSavedAt={lastSavedAt}
      onOpenGuide={() => setShowOnboarding(true)}
      onOpenFeedback={() => setShowFeedback(true)}
      toastEvent={toastEvent}
      onDismissToast={() => setToastEvent(null)}
      achievementToast={achievementToast}
      onDismissAchievementToast={() => setAchievementToast(null)}
      onOpenGame={handleOpenGame}
    >
      {activeTab === 'home' && (
        <DashboardPage
          profile={profile}
          boardTheme={boardTheme}
          trophyStats={trophyStats}
          onOpenGame={handleOpenGame}
          onNavigate={setActiveTab}
          onOpenGuide={() => setShowOnboarding(true)}
          refreshTick={refreshTick}
          onGlobalRefresh={() => {
            setRefreshTick((t) => t + 1);
            syncHeaderCounters();
            markSaved();
          }}
        />
      )}

      {activeTab === 'database' && (
        <DatabasePage onOpenGame={handleOpenGame} refreshTick={refreshTick} />
      )}

      {activeTab === 'analyzer' && selectedGameId && (
        <GameAnalyzerPage
          gameId={selectedGameId}
          initialPly={selectedGamePly}
          boardTheme={boardTheme}
          onBack={() => setActiveTab('database')}
          onOpenGame={handleOpenGame}
          onSparPosition={(seed) => {
            setSparringSeed({ ...seed, tick: Date.now() });
            setActiveTab('spar');
          }}
        />
      )}

      {activeTab === 'play' && (
        <PlayPage onGame={setLiveGame} practice={mode => {
          if (mode === 'puzzles') {
            setMotifBankSeed(null);
            setRepertoireSeed(null);
            setActiveTab('trainer');
            return;
          }
          setSparringSeed(null);
          setPracticeRep(mode === 'repertoire');
          setActiveTab('spar');
        }}/>
      )}
      {activeTab === 'spar' && (
        <SparringPage
          boardTheme={boardTheme}
          initialMode={practiceRep && !sparringSeed ? 'repertoire' : 'free'}
          seed={sparringSeed}
          onOpenGame={handleOpenGame}
        />
      )}

      {activeTab === 'trainer' && (
        <TrainerPage
          boardTheme={boardTheme}
          profile={profile}
          onProfileUpdated={(p) => {
            setProfile(p);
            soundEngine.soundEnabled = Boolean(p.sound_enabled);
            soundEngine.hapticsEnabled = Boolean(p.haptics_enabled);
            markSaved();
            syncHeaderCounters();
          }}
          onSaveStateChange={(st) => {
            setSaveState(st);
            if (st === 'saved') setLastSavedAt(Date.now());
          }}
          onAchievementsUnlocked={(unlocked) => {
            if (unlocked.length > 0) {
              setAchievementToast(unlocked);
              soundEngine.playAchievementUnlock();
              syncHeaderCounters();
            }
          }}
          onOpenGame={handleOpenGame}
          onExploreFen={(fen, orientation) => {
            setExploreSeed({ fen, orientation, tick: Date.now() });
            setActiveTab('openings');
          }}
          onSparPosition={(fen, orientation, label) => {
            setSparringSeed({ fen, orientation, label, tick: Date.now() });
            setActiveTab('spar');
          }}
          motifBankSeed={motifBankSeed}
          repertoireSeed={repertoireSeed}
          refreshTick={refreshTick}
        />
      )}

      {activeTab === 'openings' && (
        <OpeningsPage
          boardTheme={boardTheme}
          onNavigateTrainer={(repId) => {
            setRepertoireSeed({ repId: repId ?? null, tick: Date.now() });
            setActiveTab('trainer');
          }}
          onOpenGame={handleOpenGame}
          onSparPosition={(seed) => {
            setSparringSeed({ ...seed, tick: Date.now() });
            setActiveTab('spar');
          }}
          exploreSeed={exploreSeed}
        />
      )}

      {activeTab === 'insights' && (
        <InsightsPage
          onOpenGame={handleOpenGame}
          onDrillMotif={(theme) => {
            setMotifBankSeed({ theme, tick: Date.now() });
            setActiveTab('trainer');
          }}
          refreshTick={refreshTick}
        />
      )}

      {activeTab === 'achievements' && (
        <AchievementsPage
          onOpenGame={handleOpenGame}
          onSeenUpdated={() => setUnseenAchievements(0)}
          refreshTick={refreshTick}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsPage
          profile={profile}
          authUser={authUser}
          uiTheme={uiTheme}
          onChangeUiTheme={setUiTheme}
          onLogout={handleLogout}
          onOpenAdmin={() => setActiveTab('admin')}
          onProfileUpdated={(p) => {
            setProfile(p);
            soundEngine.soundEnabled = Boolean(p.sound_enabled);
            soundEngine.hapticsEnabled = Boolean(p.haptics_enabled);
            markSaved();
          }}
          onGlobalRefresh={() => {
            setRefreshTick((t) => t + 1);
            syncHeaderCounters();
            markSaved();
          }}
        />
      )}

      {activeTab === 'admin' && authUser.role === 'admin' && (
        <AdminPage authUser={authUser} onFeedbackCountChange={setOpenFeedbackCount} />
      )}

      <OnboardingModal
        open={showOnboarding}
        profile={profile}
        onClose={handleCloseOnboarding}
        onNavigate={(tab) => setActiveTab(tab)}
        onAccountConnected={() => {
          setRefreshTick((t) => t + 1);
          syncHeaderCounters();
          markSaved();
        }}
      />

      <FeedbackModal
        open={showFeedback}
        onClose={() => setShowFeedback(false)}
        activeTab={activeTab}
        selectedGameId={selectedGameId}
      />
    </Layout>
  );
}

export default App;
