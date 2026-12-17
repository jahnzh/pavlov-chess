import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Eye,
  KeyRound,
  Layers,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { api } from '../api/client';
import type { BoardOverlay } from '../types/chess';
import { fenPositionKey, type BoardHoverFocus } from '../utils/chessRefs';
import { MarkdownText } from './MarkdownText';

interface ChatTurn {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  fen: string;
  overlay?: BoardOverlay;
  tool_calls?: Array<{ name: string; summary: string }>;
}

interface PositionAgentPanelProps {
  fen: string;
  context?: Record<string, any>;
  activeOverlay: BoardOverlay | null;
  onOverlayChange: (overlay: BoardOverlay | null) => void;
  onHoverFocus?: (focus: BoardHoverFocus | null) => void;
  autoPrompt?: { id: number; text: string } | null;
  compact?: boolean;
  fillHeight?: boolean;
}

const PROVIDER_PRESETS: Record<string, { label: string; base_url: string; model: string; needsKey: boolean }> = {
  openai: {
    label: 'OpenAI',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    needsKey: true,
  },
  anthropic: {
    label: 'Anthropic (Claude)',
    base_url: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    needsKey: true,
  },
  gemini: {
    label: 'Google Gemini',
    base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    needsKey: true,
  },
  openrouter: {
    label: 'OpenRouter',
    base_url: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-sonnet-4',
    needsKey: true,
  },
  ollama: {
    label: 'Local Ollama',
    base_url: 'http://localhost:11434',
    model: 'llama3.2',
    needsKey: false,
  },
  openai_compatible: {
    label: 'Custom OpenAI-Compatible',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    needsKey: true,
  },
};

const QUICK_PROMPTS = [
  {
    label: 'Explain position & plan',
    prompt: 'Give a concise plan for the side to move, and annotate the key moves and pieces on the board.',
  },
  {
    label: 'Threats & targets',
    prompt: 'Point out the immediate tactical threats and hanging/pinned pieces concisely, marking key targets on the board.',
  },
  {
    label: 'Piece activity',
    prompt: 'Visualize piece activity (SHAP) on the board with color and opacity, and concisely highlight the 2–3 best and worst pieces.',
  },
  {
    label: 'Square control & king safety',
    prompt: 'Show key square control and king-zone pressure as a clean board heatmap with a short legend, and summarize the main weakness.',
  },
  {
    label: 'Engine vs Human (Maia)',
    prompt: 'Concisely compare Stockfish’s best move against Maia-3’s top human moves and show both on the board.',
  },
];

function hasOverlayData(ov?: BoardOverlay | null): boolean {
  if (!ov) return false;
  return (
    (ov.arrows?.length || 0) > 0 ||
    (ov.squares?.length || 0) > 0 ||
    (ov.markers?.length || 0) > 0 ||
    (ov.legend?.length || 0) > 0
  );
}

function fen4Key(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.slice(0, 4).join(' ');
}

// Client-side hot caches so switching tabs or stepping back restores saved coach threads & ready status in 0ms
const threadClientCache = new Map<string, ChatTurn[]>();
const engineReadyClientCache = new Map<string, { source: string; hasShap: boolean }>();

export const PositionAgentPanel: React.FC<PositionAgentPanelProps> = ({
  fen,
  context,
  activeOverlay,
  onOverlayChange,
  onHoverFocus,
  autoPrompt = null,
  compact = false,
  fillHeight = false,
}) => {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [provider, setProvider] = useState('openai');
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS.openai.base_url);
  const [model, setModel] = useState(PROVIDER_PRESETS.openai.model);
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [configMsg, setConfigMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [activeTurnId, setActiveTurnId] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [engineReady, setEngineReady] = useState<'warming' | 'ready' | 'idle'>('idle');
  const [engineMeta, setEngineMeta] = useState<{ source: string; hasShap: boolean }>({
    source: 'computed',
    hasShap: false,
  });
  const [error, setError] = useState('');
  const nextIdRef = useRef(1);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastAutoPromptIdRef = useRef<number>(0);

  const loadStatus = async () => {
    try {
      const st = await api.getAgentStatus();
      setConfigured(st.configured);
      const prov = st.provider && st.provider !== 'none' ? st.provider : 'openai';
      setProvider(prov);
      setBaseUrl(st.base_url || PROVIDER_PRESETS[prov]?.base_url || '');
      setModel(st.model || PROVIDER_PRESETS[prov]?.model || '');
      setHasKey(st.has_api_key);
      if (!st.configured) setShowConfig(true);
    } catch {
      setConfigured(false);
      setShowConfig(true);
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  useEffect(() => {
    onHoverFocus?.(null);
    let cancelled = false;
    const key = fen4Key(fen);

    const applyLoadedTurns = (loaded: ChatTurn[]) => {
      setTurns(loaded);
      const maxId = loaded.reduce((m, t) => Math.max(m, t.id || 0), 0);
      nextIdRef.current = Math.max(nextIdRef.current, maxId + 1);
      const lastVis = [...loaded].reverse().find((t) => t.role === 'assistant' && hasOverlayData(t.overlay));
      if (lastVis?.overlay) {
        onOverlayChange(lastVis.overlay);
        setActiveTurnId(lastVis.id);
      } else {
        setActiveTurnId(null);
      }
    };

    const cachedTurns = threadClientCache.get(key);
    if (cachedTurns) {
      applyLoadedTurns(cachedTurns);
    } else {
      setTurns([]);
      setActiveTurnId(null);
    }

    api
      .getAgentThread(fen)
      .then((res) => {
        if (cancelled) return;
        const loaded = (res.turns || []) as ChatTurn[];
        threadClientCache.set(key, loaded);
        applyLoadedTurns(loaded);
      })
      .catch(() => {});

    const preFen = typeof context?.pre_move_fen === 'string' ? context.pre_move_fen : undefined;
    const cachedMeta = engineReadyClientCache.get(key);
    let warmTimer: number | null = null;
    if (cachedMeta) {
      setEngineMeta(cachedMeta);
      setEngineReady('ready');
    } else {
      // Grace period avoids flashing a spinner when hydrating from initial game analysis or cache (<220ms)
      warmTimer = window.setTimeout(() => {
        if (!cancelled) setEngineReady('warming');
      }, 220);
    }
    api
      .precomputeAgent(fen, preFen)
      .then((res) => {
        if (warmTimer !== null) window.clearTimeout(warmTimer);
        if (cancelled) return;
        const meta = {
          source: res.source || 'computed',
          hasShap: Boolean(res.has_shap),
        };
        engineReadyClientCache.set(key, meta);
        setEngineMeta(meta);
        setEngineReady('ready');
      })
      .catch(() => {
        if (warmTimer !== null) window.clearTimeout(warmTimer);
        if (!cancelled && !cachedMeta) setEngineReady('idle');
      });
    return () => {
      cancelled = true;
      if (warmTimer !== null) window.clearTimeout(warmTimer);
      onHoverFocus?.(null);
    };
  }, [fen, context?.pre_move_fen]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, sending]);

  const handleProviderChange = (nextProv: string) => {
    setProvider(nextProv);
    const preset = PROVIDER_PRESETS[nextProv];
    if (preset) {
      setBaseUrl(preset.base_url);
      setModel(preset.model);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingKey(true);
    setConfigMsg(null);
    try {
      const payload: Record<string, any> = {
        llm_provider: provider,
        llm_base_url: baseUrl.trim(),
        llm_model: model.trim(),
      };
      if (apiKey.trim()) {
        payload.llm_api_key = apiKey.trim();
      }
      await api.updateSettings(payload);
      const test = await api.testLlm();
      setConfigMsg({ ok: test.ok, text: test.message });
      await loadStatus();
      if (test.ok) {
        setApiKey('');
        setShowConfig(false);
      }
    } catch (err: any) {
      setConfigMsg({ ok: false, text: err?.message || 'Failed to save API settings' });
    } finally {
      setSavingKey(false);
    }
  };

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setError('');
    const userTurn: ChatTurn = {
      id: nextIdRef.current++,
      role: 'user',
      content: trimmed,
      fen,
    };
    const nextTurns = [...turns, userTurn];
    setTurns(nextTurns);
    setInput('');
    setSending(true);
    try {
      const res = await api.chatWithAgent({
        fen,
        messages: nextTurns.map((t) => ({ role: t.role, content: t.content })),
        context,
      });
      const assistantTurn: ChatTurn = {
        id: nextIdRef.current++,
        role: 'assistant',
        content: res.reply,
        fen,
        overlay: res.overlay,
        tool_calls: res.tool_calls,
      };
      setTurns((prev) => {
        const updated = [...prev, assistantTurn];
        threadClientCache.set(fen4Key(fen), updated);
        return updated;
      });
      if (hasOverlayData(res.overlay)) {
        onOverlayChange(res.overlay);
        setActiveTurnId(assistantTurn.id);
      }
    } catch (err: any) {
      setTurns(turns);
      setInput(trimmed);
      setError(err?.message || 'Coach request failed. Your question was restored — try again.');
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (!autoPrompt || !autoPrompt.text || !configured || sending) return;
    if (lastAutoPromptIdRef.current === autoPrompt.id) return;
    lastAutoPromptIdRef.current = autoPrompt.id;
    sendMessage(autoPrompt.text);
  }, [autoPrompt?.id, configured, sending]);

  const handleClearChat = () => {
    setTurns([]);
    setActiveTurnId(null);
    setError('');
    onOverlayChange(null);
    onHoverFocus?.(null);
    threadClientCache.delete(fen4Key(fen));
    api.clearAgentThread(fen).catch(() => {});
  };

  return (
    <div
      className={`surface-1 rounded-xl border border-violet-500/20 overflow-hidden flex flex-col ${
        fillHeight ? 'flex-1 min-h-[460px] lg:min-h-0 h-full' : compact ? 'resize-y min-h-[320px]' : 'resize-y min-h-[420px]'
      }`}
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-white/[0.06] flex items-center justify-between gap-2 bg-violet-500/[0.06]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-violet-500/20 border border-violet-400/30 flex items-center justify-center text-violet-300 shrink-0">
            <Bot className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              AI Position Coach
              {configured && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 truncate max-w-[140px]">
                  {model}
                </span>
              )}
            </div>
            <div className="text-[10.5px] text-slate-400 truncate flex items-center gap-1.5">
              {engineReady === 'ready' ? (
                <span className="inline-flex items-center gap-1 text-emerald-300/90">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                  {engineMeta.source === 'game_analysis'
                    ? `Loaded from game analysis · Engine + Human${engineMeta.hasShap ? ' + Piece Impact' : ''}`
                    : `Stockfish + Maia${engineMeta.hasShap ? ' + Piece Impact' : ''} ready`}
                </span>
              ) : engineReady === 'warming' ? (
                <span className="inline-flex items-center gap-1 text-slate-400">
                  <Loader2 className="w-2.5 h-2.5 animate-spin text-emerald-400 shrink-0" />
                  Analyzing new position…
                </span>
              ) : (
                <span>Sees the live board · Stockfish + Maia + Piece Impact</span>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {hasOverlayData(activeOverlay) && (
            <button
              type="button"
              onClick={() => {
                onOverlayChange(null);
                setActiveTurnId(null);
              }}
              className="px-2 py-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
              title="Clear board overlays"
            >
              <Layers className="w-3 h-3 text-violet-300" />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}
          {turns.length > 0 && (
            <button
              type="button"
              onClick={handleClearChat}
              className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 cursor-pointer"
              title="Reset conversation"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowConfig((v) => !v)}
            className={`px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer transition ${
              showConfig
                ? 'bg-violet-500/25 text-violet-200 border border-violet-400/40'
                : 'bg-slate-800/80 hover:bg-slate-700 text-slate-200'
            }`}
            title="Configure API Key & Model"
          >
            <KeyRound className="w-3 h-3" />
            <span>{configured ? 'Key' : 'Setup Key'}</span>
          </button>
        </div>
      </div>

      {/* Collapsible Inline API Key Setup */}
      {showConfig && (
        <form onSubmit={handleSaveConfig} className="p-3.5 bg-slate-950/75 border-b border-white/[0.06] space-y-2.5">
          <div className="text-[11px] text-slate-300 flex items-center justify-between gap-2">
            <span>Bring your own API key (saved privately to your account):</span>
            {hasKey && <span className="text-emerald-400 font-mono text-[10px]">Key saved ✓</span>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <select
              value={provider}
              onChange={(e) => handleProviderChange(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
            >
              {Object.entries(PROVIDER_PRESETS).map(([k, p]) => (
                <option key={k} value={k}>
                  {p.label}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Model (e.g. gpt-4o-mini, claude-sonnet-4-20250514)"
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
            />
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder={hasKey ? 'Leave blank to keep saved key, or paste new key' : 'Paste API key (sk-..., sk-ant-..., AIza...)'}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
            />
            {(provider === 'ollama' || provider === 'openai_compatible') && (
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="Base URL"
                className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-300 font-mono"
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={savingKey}
              className="px-3 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {savingKey ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              Save &amp; Test
            </button>
            {configMsg && (
              <span className={`text-[11px] ${configMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                {configMsg.text}
              </span>
            )}
          </div>
        </form>
      )}

      {/* Quick Visual Prompts (auto-prioritizes Crossroads "Why does human move fail?" when SF & Maia disagree!) */}
      {(() => {
        const m0 = Array.isArray(context?.maia_top) ? context!.maia_top[0] : null;
        const sfSan = typeof context?.sf_best_san === 'string' ? context.sf_best_san : '';
        const sfUci = typeof context?.sf_best_uci === 'string' ? context.sf_best_uci : '';
        const voc = Number(context?.voc || 0);
        const isDisagree = Boolean(
          m0?.san && sfSan && (sfUci ? m0.uci !== sfUci : m0.san !== sfSan) && voc >= 8
        );
        const lurePct = m0?.prob ? Math.round(Number(m0.prob) * 100) : 0;
        const crossroadsPrompt = isDisagree
          ? {
              label: `Why ${m0.san} fails vs ${sfSan} (−${Math.round(voc)} pp)`,
              prompt: `Maia favors ${m0.san} (${lurePct}% probability), which loses ~${Math.round(voc)} percentage points of estimated win probability compared to Stockfish's ${sfSan}. Explain concisely why ${m0.san} fails (show the concrete refutation on the board) and what makes ${sfSan} work.`,
              highlight: true,
            }
          : null;
        return (
          <div className="px-3 pt-2.5 pb-1.5 flex flex-wrap gap-1.5 border-b border-white/[0.04]">
            {crossroadsPrompt && (
              <button
                type="button"
                disabled={sending || !configured}
                onClick={() => sendMessage(crossroadsPrompt.prompt)}
                className="px-2.5 py-1 rounded-full bg-amber-500/18 hover:bg-amber-500/28 border border-amber-400/45 text-[11px] font-semibold text-amber-200 transition cursor-pointer disabled:opacity-40 inline-flex items-center gap-1"
              >
                <Sparkles className="w-3 h-3 text-amber-300 shrink-0" />
                {crossroadsPrompt.label}
              </button>
            )}
            {QUICK_PROMPTS.map((qp) => (
              <button
                key={qp.label}
                type="button"
                disabled={sending || !configured}
                onClick={() => sendMessage(qp.prompt)}
                className="px-2.5 py-1 rounded-full bg-white/[0.05] hover:bg-violet-500/20 border border-white/[0.08] hover:border-violet-400/35 text-[11px] text-slate-200 transition cursor-pointer disabled:opacity-40 inline-flex items-center gap-1"
              >
                <Sparkles className="w-3 h-3 text-violet-300 shrink-0" />
                {qp.label}
              </button>
            ))}
          </div>
        );
      })()}

      {/* Chat Messages */}
      <div
        ref={scrollRef}
        onMouseLeave={() => onHoverFocus?.(null)}
        className={`p-3.5 sm:p-4 space-y-4 overflow-y-auto ${
          fillHeight ? 'flex-1 min-h-0' : compact ? 'max-h-[360px] flex-1' : 'max-h-[560px] min-h-[260px] flex-1'
        }`}
      >
        {turns.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-8 px-4 space-y-2">
            <div className="text-sm font-medium text-slate-200">
              {configured
                ? 'Ask anything about the board, or pick a quick visual analysis above.'
                : 'Add your OpenAI, Claude, Gemini, OpenRouter, or Ollama key above to start.'}
            </div>
            <div className="text-xs text-slate-400 max-w-md">
              The coach runs Stockfish 19, Maia-3, and Piece-SHAP live and draws color/opacity overlays directly on your board.
            </div>
          </div>
        ) : (
          turns.map((turn) => {
            const hasVis = hasOverlayData(turn.overlay);
            const isActiveVis = activeTurnId === turn.id;
            return (
              <div
                key={turn.id}
                className={`flex flex-col gap-1.5 ${turn.role === 'user' ? 'items-end' : 'items-stretch'}`}
              >
                {turn.role === 'user' ? (
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 text-[13px] leading-relaxed bg-violet-500/20 border border-violet-400/30 text-violet-50 whitespace-pre-wrap">
                    {turn.content}
                  </div>
                ) : (
                  <div className="w-full rounded-xl px-4 py-3 surface-2 border border-white/[0.07] text-slate-200">
                    <MarkdownText
                      content={turn.content}
                      fen={fenPositionKey(turn.fen) === fenPositionKey(fen) ? fen : null}
                      onHoverChessRef={
                        fenPositionKey(turn.fen) === fenPositionKey(fen) ? onHoverFocus : undefined
                      }
                    />
                  </div>
                )}

                {turn.role === 'assistant' && ((turn.tool_calls && turn.tool_calls.length > 0) || hasVis) && (
                  <div className="flex flex-wrap items-center gap-1.5 px-1">
                    {(turn.tool_calls || []).map((tc, i) => (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/90 border border-white/[0.06] text-[10px] font-mono text-slate-400"
                      >
                        <Wrench className="w-2.5 h-2.5 text-slate-500" />
                        {tc.summary}
                      </span>
                    ))}
                    {hasVis && (
                      <button
                        type="button"
                        onClick={() => {
                          onOverlayChange(turn.overlay!);
                          setActiveTurnId(turn.id);
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium cursor-pointer transition ${
                          isActiveVis
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                            : 'bg-violet-500/15 hover:bg-violet-500/25 text-violet-200 border border-violet-400/30'
                        }`}
                      >
                        <Eye className="w-3 h-3" />
                        {isActiveVis ? 'Shown on board' : 'Show on board'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}

        {sending && (
          <div className="flex items-center gap-2 text-xs text-violet-300 px-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            {engineReady === 'ready'
              ? 'Stockfish & Maia precomputed · Coach is writing response…'
              : 'Running Stockfish / Maia & preparing coach response…'}
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
      </div>

      {/* Input Bar */}
      <div className="p-2.5 border-t border-white/[0.06] bg-slate-950/50 flex items-end gap-2">
        <textarea
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage(input);
            }
          }}
          disabled={sending || !configured}
          placeholder={
            configured
              ? 'Ask about a move, plan, weakness, or data overlay…'
              : 'Configure your API key above to chat with the coach…'
          }
          className="flex-1 resize-none rounded-lg bg-slate-900 border border-slate-700 focus:border-violet-400 focus:outline-none px-3 py-2 text-xs text-white placeholder:text-slate-500 disabled:opacity-50"
        />
        <button
          type="button"
          disabled={sending || !configured || !input.trim()}
          onClick={() => sendMessage(input)}
          className="h-9 px-3 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition"
        >
          <Send className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Ask</span>
        </button>
      </div>
    </div>
  );
};
