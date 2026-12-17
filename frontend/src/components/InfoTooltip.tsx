import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';

interface InfoTooltipProps {
  title?: string;
  body: string;
  children?: React.ReactNode;
  iconClassName?: string;
  className?: string;
  maxWidth?: number;
  /** Set true when wrapping an already-clickable button so clicks trigger the button instead of toggling the tooltip */
  hoverOnly?: boolean;
}

/**
 * Viewport-safe, non-blocking tooltip rendered via portal using bottom/top
 * anchoring (never overwritten by CSS transform animations) so it never covers
 * or blocks buttons.
 */
export const InfoTooltip: React.FC<InfoTooltipProps> = ({
  title,
  body,
  children,
  iconClassName = 'w-3.5 h-3.5',
  className = '',
  maxWidth = 280,
  hoverOnly = false,
}) => {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearTimers = () => {
    if (openTimerRef.current) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const gap = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(maxWidth, vw - pad * 2);
    const centerLeft = rect.left + rect.width / 2 - width / 2;
    const left = Math.max(pad, Math.min(vw - width - pad, centerLeft));
    const above = rect.top > 150;
    if (above) {
      setCoords({ bottom: vh - rect.top + gap, left });
    } else {
      setCoords({ top: rect.bottom + gap, left });
    }
  }, [maxWidth]);

  const handleOpen = (delayMs = 0) => {
    clearTimers();
    if (delayMs > 0) {
      openTimerRef.current = window.setTimeout(() => {
        updatePosition();
        setOpen(true);
      }, delayMs);
    } else {
      updatePosition();
      setOpen(true);
    }
  };

  const handleClose = (delayMs = 80) => {
    clearTimers();
    if (delayMs > 0) {
      closeTimerRef.current = window.setTimeout(() => setOpen(false), delayMs);
    } else {
      setOpen(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => updatePosition();
    const onDocDown = (e: MouseEvent | TouchEvent) => {
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('touchstart', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('touchstart', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, updatePosition]);

  useEffect(() => () => clearTimers(), []);

  return (
    <span
      ref={triggerRef}
      className={`inline-flex items-center align-middle ${className}`}
      onMouseEnter={() => handleOpen(hoverOnly ? 220 : 120)}
      onMouseLeave={() => handleClose(70)}
    >
      {children ? (
        hoverOnly ? (
          <span
            onFocus={() => handleOpen(0)}
            onBlur={() => handleClose(0)}
            onClick={() => handleClose(0)}
            className="inline-flex items-center"
          >
            {children}
          </span>
        ) : (
          <span
            role="button"
            tabIndex={0}
            onFocus={() => handleOpen(0)}
            onBlur={() => handleClose(80)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (open) handleClose(0);
                else handleOpen(0);
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (open) handleClose(0);
              else handleOpen(0);
            }}
            className="inline-flex items-center gap-1 cursor-help"
          >
            {children}
          </span>
        )
      ) : (
        <button
          type="button"
          onFocus={() => handleOpen(0)}
          onBlur={() => handleClose(80)}
          onClick={(e) => {
            e.stopPropagation();
            if (open) handleClose(0);
            else handleOpen(0);
          }}
          aria-label={title ? `Explain ${title}` : 'More info'}
          className="inline-flex items-center justify-center text-slate-500 hover:text-emerald-300 focus:text-emerald-300 transition p-0.5 rounded-full"
        >
          <HelpCircle className={iconClassName} />
        </button>
      )}

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="tooltip"
            style={{
              position: 'fixed',
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              width: Math.min(maxWidth, window.innerWidth - 24),
              zIndex: 9999,
            }}
            className="rounded-xl bg-[#151924]/98 backdrop-blur-md border border-white/15 shadow-2xl px-3 py-2.5 text-left pointer-events-none"
          >
            {title && (
              <div className="text-[11px] font-semibold text-emerald-300 tracking-wide mb-1">
                {title}
              </div>
            )}
            <p className="text-[11.5px] leading-relaxed whitespace-pre-line text-slate-200 font-normal normal-case tracking-normal">
              {body}
            </p>
          </div>,
          document.body,
        )}
    </span>
  );
};

export const MOTIF_EXPLANATIONS: Record<string, { title: string; body: string }> = {
  personal_blindspot: {
    title: 'Personal Blindspot',
    body: 'A mistake that players at your own rating usually avoid — fixing these yields the fastest rating gains.',
  },
  beginner_magnet: {
    title: 'Beginner Trap',
    body: 'A tempting move that 900-rated players frequently fall for while 2500-rated players strongly avoid.',
  },
  defensive_save: {
    title: 'Defensive Save / Interposition',
    body: 'One of your pieces is directly threatened — the solution rescues, blocks, or counter-attacks to neutralize the danger.',
  },
  tactical_threat: {
    title: 'Active Tactical Threat',
    body: 'Creates a direct threat against enemy material (fork, pin, discovered attack, or loose piece) rather than passive play.',
  },
  impulsive_high_voc: {
    title: 'Rushed Critical Move',
    body: 'You moved very quickly in a critical position where pausing to calculate had a big payoff.',
  },
  low_voc_clock_burn: {
    title: 'Clock Burn on Easy Move',
    body: 'Spent a long time thinking when multiple moves scored almost identically — burning clock for little reward.',
  },
  missed_backward_move: {
    title: 'Missed Backward Move',
    body: 'Human brains bias toward forward moves; the best move here retreats to hold or ambush a key square.',
  },
  missed_quiet_move: {
    title: 'Missed Quiet Move',
    body: 'A calm positional or prophylactic move (no check, capture, or direct threat) beats forcing play here.',
  },
  forcing_check: {
    title: 'Forcing Check',
    body: 'Delivers check to seize the initiative and limit the opponent’s legal replies.',
  },
  missed_fork: {
    title: 'Double Attack / Fork',
    body: 'Attacks two valuable enemy targets simultaneously so the opponent cannot save both.',
  },
  opening_leak_patch: {
    title: 'Opening Leak Patch',
    body: 'Auto-extracted from a recurring early-game position where your historical win rate drops below your baseline.',
  },
  anti_einstellung: {
    title: 'Habit-Breaker Drill',
    body: 'Trains you to break an automatic opening habit in a specific move order where a stronger practical move exists.',
  },
  resignation_rescue: {
    title: 'Resignation Rescue',
    body: 'Extracted from a game you resigned while still winning or very fightable — practice spotting the saving resource.',
  },
  premature_liquidation: {
    title: 'Premature Liquidation',
    body: 'Trading pieces too early released the tension in your opponent’s favor instead of keeping the pressure.',
  },
  human_unequal_trap: {
    title: 'Practical Trap Position',
    body: 'Objectively balanced for Stockfish, yet overwhelmingly dangerous for humans to defend over the board.',
  },
  peer_outperformer: {
    title: 'Outplayed Your Rating',
    body: 'You nailed a position where players at your rating average a major mistake — genuine above-rating play!',
  },
  deep_think_payoff: {
    title: 'Deep-Think Payoff',
    body: 'You recognized a critical moment, invested real clock time, and found the strongest move.',
  },
  clutch_only_move: {
    title: 'Clutch Only-Move',
    body: 'Every alternative collapsed by ≥11% win chance, and you threaded the exact narrow needle.',
  },
  master_instinct: {
    title: 'Master Instinct',
    body: 'A strong move that 2500-rated players choose far more often than club players — and you found it over the board.',
  },
  pressure_setter: {
    title: 'Practical Pressure / Trap Setter',
    body: 'Sound move that posed a wicked practical problem — opponents at this level average a large error replying to it.',
  },
  quiet_gem: {
    title: 'Quiet / Retreating Gem',
    body: 'A subtle non-forcing or retreating move spotted by fewer than 42% of peers at your rating.',
  },
  fortress_defense: {
    title: 'Nerves of Steel (Resilient Defense)',
    body: 'Found accurate defensive resources in a position that feels overwhelmingly scary to human defenders.',
  },
};
