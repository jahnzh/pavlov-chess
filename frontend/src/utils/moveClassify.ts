import type { PlyRecord } from '../types/chess';

export type MoveClassification =
  | 'brilliant'
  | 'great'
  | 'best'
  | 'excellent'
  | 'good'
  | 'book'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'
  | 'miss';

export interface BoardMoveBadge {
  square: string;
  kind: MoveClassification;
  label: string;
  detail?: string;
  san?: string;
}

export interface MoveBadgeVisual {
  bg: string;
  surface: string;
  tint: string;
  border: string;
  ring: string;
  text: string;
  squareTint: string;
  symbol: string;
  title: string;
  isReward: boolean;
}

/** Pavlov-native obsidian-glass & luminous-accent move classification palette */
export const MOVE_BADGE_VISUALS: Record<MoveClassification, MoveBadgeVisual> = {
  brilliant: {
    bg: '#22d3ee',
    surface: '#082630',
    tint: 'rgba(34, 211, 238, 0.14)',
    border: 'rgba(34, 211, 238, 0.44)',
    ring: '#67e8f9',
    text: '#ecfeff',
    squareTint: 'rgba(34, 211, 238, 0.34)',
    symbol: '!!',
    title: 'Brilliant',
    isReward: true,
  },
  great: {
    bg: '#38bdf8',
    surface: '#0a2033',
    tint: 'rgba(56, 189, 248, 0.14)',
    border: 'rgba(56, 189, 248, 0.42)',
    ring: '#7dd3fc',
    text: '#f0f9ff',
    squareTint: 'rgba(56, 189, 248, 0.32)',
    symbol: '!',
    title: 'Great Move',
    isReward: true,
  },
  best: {
    bg: '#34d399',
    surface: '#08241c',
    tint: 'rgba(52, 211, 153, 0.14)',
    border: 'rgba(52, 211, 153, 0.42)',
    ring: '#6ee7b7',
    text: '#ecfdf5',
    squareTint: 'rgba(52, 211, 153, 0.30)',
    symbol: '✦',
    title: 'Best Move',
    isReward: true,
  },
  excellent: {
    bg: '#4ade80',
    surface: '#0b2217',
    tint: 'rgba(74, 222, 128, 0.13)',
    border: 'rgba(74, 222, 128, 0.38)',
    ring: '#86efac',
    text: '#f0fdf4',
    squareTint: 'rgba(74, 222, 128, 0.24)',
    symbol: '✓',
    title: 'Excellent',
    isReward: true,
  },
  good: {
    bg: '#5eead4',
    surface: '#0c201f',
    tint: 'rgba(94, 234, 212, 0.12)',
    border: 'rgba(94, 234, 212, 0.34)',
    ring: '#99f6e4',
    text: '#f0fdfa',
    squareTint: 'rgba(94, 234, 212, 0.20)',
    symbol: '✓',
    title: 'Good',
    isReward: true,
  },
  book: {
    bg: '#d6b88e',
    surface: '#1d1812',
    tint: 'rgba(214, 184, 142, 0.12)',
    border: 'rgba(214, 184, 142, 0.34)',
    ring: '#e8d5b7',
    text: '#fef3c7',
    squareTint: 'rgba(214, 184, 142, 0.26)',
    symbol: 'book',
    title: 'Book',
    isReward: false,
  },
  inaccuracy: {
    bg: '#fbbf24',
    surface: '#261c07',
    tint: 'rgba(251, 191, 36, 0.14)',
    border: 'rgba(251, 191, 36, 0.40)',
    ring: '#fde68a',
    text: '#fffbeb',
    squareTint: 'rgba(251, 191, 36, 0.32)',
    symbol: '?!',
    title: 'Inaccuracy',
    isReward: false,
  },
  mistake: {
    bg: '#fb923c',
    surface: '#281508',
    tint: 'rgba(251, 146, 60, 0.14)',
    border: 'rgba(251, 146, 60, 0.42)',
    ring: '#fed7aa',
    text: '#fff7ed',
    squareTint: 'rgba(251, 146, 60, 0.34)',
    symbol: '?',
    title: 'Mistake',
    isReward: false,
  },
  blunder: {
    bg: '#f43f5e',
    surface: '#2a0b14',
    tint: 'rgba(244, 63, 94, 0.15)',
    border: 'rgba(244, 63, 94, 0.45)',
    ring: '#fda4af',
    text: '#fff1f2',
    squareTint: 'rgba(244, 63, 94, 0.36)',
    symbol: '??',
    title: 'Blunder',
    isReward: false,
  },
  miss: {
    bg: '#fb7185',
    surface: '#2b0f18',
    tint: 'rgba(251, 113, 133, 0.14)',
    border: 'rgba(251, 113, 133, 0.42)',
    ring: '#fecdd3',
    text: '#fff1f2',
    squareTint: 'rgba(251, 113, 133, 0.34)',
    symbol: '✕',
    title: 'Missed Win',
    isReward: false,
  },
};

/** Classify an analyzed game ply into a Chess.com-style move badge with encouraging explanation */
export function classifyPlyRecord(p: PlyRecord): BoardMoveBadge | null {
  if (!p?.uci || p.uci.length < 4) return null;
  const square = p.uci.slice(2, 4);
  const motifs = p.motifs || [];
  const moveStr = `${p.move_number}${p.color === 'white' ? '.' : '…'}${p.san}`;

  // Opening theory (first 4 plies where Stockfish skips)
  if (p.ply < 4) {
    return {
      square,
      kind: 'book',
      label: 'Book',
      san: p.san,
      detail: `${moveStr} — Opening book move`,
    };
  }

  // Do not classify unanalyzed plies
  if (!p.sf_best_uci) return null;

  // Brilliant (!!): peer outperformer or clutch only-move
  if (motifs.includes('peer_outperformer') || motifs.includes('clutch_only_move')) {
    const why = motifs.includes('clutch_only_move')
      ? `Clutch only-move (+${Math.round(p.only_move_gap)}% gap over 2nd best)`
      : `Found by only ${Math.max(1, Math.round(p.played_human_prob * 100))}% of peers at your Elo`;
    return {
      square,
      kind: 'brilliant',
      label: 'Brilliant',
      san: p.san,
      detail: `${moveStr}!! — ${why}`,
    };
  }

  // Great (!): standout motif or sharp only-move accuracy
  if (
    motifs.includes('deep_think_payoff') ||
    motifs.includes('master_instinct') ||
    motifs.includes('pressure_setter') ||
    motifs.includes('quiet_gem') ||
    motifs.includes('fortress_defense') ||
    (p.only_move_gap >= 10 && p.delta_win < 1.5)
  ) {
    const tag = motifs.includes('master_instinct')
      ? 'Master instinct'
      : motifs.includes('quiet_gem')
        ? 'Quiet positional gem'
        : motifs.includes('deep_think_payoff')
          ? 'Deep calculation paid off'
          : motifs.includes('pressure_setter')
            ? 'Posed a tough practical problem'
            : motifs.includes('fortress_defense')
              ? 'Tenacious defense'
              : `Only move (+${Math.round(p.only_move_gap)}% over 2nd best)`;
    return {
      square,
      kind: 'great',
      label: 'Great',
      san: p.san,
      detail: `${moveStr}! — ${tag}`,
    };
  }

  // Mistakes & Blunders
  if (p.mistake_type === 'personal_blindspot' || p.delta_win >= 17) {
    return {
      square,
      kind: 'blunder',
      label: 'Blunder',
      san: p.san,
      detail: `${moveStr}?? (−${p.delta_win.toFixed(0)}% win) — Best was ${p.sf_best_san}`,
    };
  }
  if (p.delta_win >= 10 && p.only_move_gap >= 12) {
    return {
      square,
      kind: 'miss',
      label: 'Miss',
      san: p.san,
      detail: `${moveStr} — Missed strong ${p.sf_best_san} (−${p.delta_win.toFixed(0)}% win)`,
    };
  }
  if (p.delta_win >= 9) {
    return {
      square,
      kind: 'mistake',
      label: 'Mistake',
      san: p.san,
      detail: `${moveStr}? (−${p.delta_win.toFixed(0)}% win) — Best was ${p.sf_best_san}`,
    };
  }
  if (p.mistake_type === 'shared_human_trap' || p.mistake_type === 'mild_personal_leak' || p.delta_win >= 4.5) {
    return {
      square,
      kind: 'inaccuracy',
      label: 'Inaccuracy',
      san: p.san,
      detail: `${moveStr}?! (−${p.delta_win.toFixed(0)}% win) — ${p.sf_best_san} was sharper`,
    };
  }

  // Rewarding positive moves: Best (★), Excellent (✓), Good (✓)
  if (p.uci === p.sf_best_uci || p.delta_win < 0.8) {
    return {
      square,
      kind: 'best',
      label: 'Best',
      san: p.san,
      detail: `${moveStr} ✦ — Top Stockfish move (${Math.round(p.lichess_acc)}% acc)`,
    };
  }
  if (p.delta_win < 2.2) {
    return {
      square,
      kind: 'excellent',
      label: 'Excellent',
      san: p.san,
      detail: `${moveStr} — Strong choice (${Math.round(p.lichess_acc)}% acc)`,
    };
  }
  return {
    square,
    kind: 'good',
    label: 'Good',
    san: p.san,
    detail: `${moveStr} — Solid move (${Math.round(p.lichess_acc)}% acc)`,
  };
}

/** Classify a Sparring feedback object into a BoardMoveBadge */
export function classifySparringFeedback(
  fb: Record<string, any> | null,
  square: string | null
): BoardMoveBadge | null {
  if (!fb || !square) return null;
  if (fb.repertoire_check?.in_book) {
    return {
      square,
      kind: 'book',
      label: 'Book',
      san: fb.played_san,
      detail: `${fb.played_san} — Matched your repertoire book!`,
    };
  }
  const lbl = String(fb.label || '').toLowerCase();
  if (lbl === 'best') {
    return {
      square,
      kind: 'best',
      label: 'Best',
      san: fb.played_san,
      detail: `${fb.played_san} ★ — Top engine move!`,
    };
  }
  if (lbl === 'good') {
    return {
      square,
      kind: 'excellent',
      label: 'Good',
      san: fb.played_san,
      detail: `${fb.played_san} — Solid move`,
    };
  }
  if (lbl === 'inaccuracy') {
    return {
      square,
      kind: 'inaccuracy',
      label: 'Inaccuracy',
      san: fb.played_san,
      detail: `${fb.played_san}?! — ${fb.best_san} was stronger`,
    };
  }
  if (lbl === 'mistake') {
    return {
      square,
      kind: 'mistake',
      label: 'Mistake',
      san: fb.played_san,
      detail: `${fb.played_san}? — Best was ${fb.best_san}`,
    };
  }
  if (lbl === 'blunder') {
    return {
      square,
      kind: 'blunder',
      label: 'Blunder',
      san: fb.played_san,
      detail: `${fb.played_san}?? — Best was ${fb.best_san}`,
    };
  }
  return null;
}

const START_COUNTS: Record<'Q' | 'R' | 'B' | 'N' | 'P', number> = {
  Q: 1,
  R: 2,
  B: 2,
  N: 2,
  P: 8,
};
const PIECE_VALS: Record<'Q' | 'R' | 'B' | 'N' | 'P', number> = {
  Q: 9,
  R: 5,
  B: 3,
  N: 3,
  P: 1,
};
const ORDER: Array<'Q' | 'R' | 'B' | 'N' | 'P'> = ['Q', 'R', 'B', 'N', 'P'];

/** Compute captured pieces & material advantage for White and Black directly from a FEN */
export function computeCapturedMaterial(fen: string): {
  capturedByWhite: string[]; // black pieces captured by White, e.g. ['bQ', 'bR', 'bP']
  capturedByBlack: string[]; // white pieces captured by Black, e.g. ['wN', 'wP']
  whiteAdv: number;          // > 0 means White is up material
  blackAdv: number;          // > 0 means Black is up material
} {
  const placement = (fen || '').split(' ')[0] || '';
  const wOnBoard: Record<'Q' | 'R' | 'B' | 'N' | 'P', number> = { Q: 0, R: 0, B: 0, N: 0, P: 0 };
  const bOnBoard: Record<'Q' | 'R' | 'B' | 'N' | 'P', number> = { Q: 0, R: 0, B: 0, N: 0, P: 0 };

  for (const ch of placement) {
    if (ch in wOnBoard) wOnBoard[ch as 'Q' | 'R' | 'B' | 'N' | 'P'] += 1;
    else {
      const up = ch.toUpperCase();
      if (up !== ch && up in bOnBoard) bOnBoard[up as 'Q' | 'R' | 'B' | 'N' | 'P'] += 1;
    }
  }

  let wMat = 0;
  let bMat = 0;
  const capturedByWhite: string[] = [];
  const capturedByBlack: string[] = [];

  for (const t of ORDER) {
    wMat += wOnBoard[t] * PIECE_VALS[t];
    bMat += bOnBoard[t] * PIECE_VALS[t];
    const missingB = Math.max(0, START_COUNTS[t] - bOnBoard[t]);
    const missingW = Math.max(0, START_COUNTS[t] - wOnBoard[t]);
    for (let i = 0; i < missingB; i++) capturedByWhite.push(`b${t}`);
    for (let i = 0; i < missingW; i++) capturedByBlack.push(`w${t}`);
  }

  return {
    capturedByWhite,
    capturedByBlack,
    whiteAdv: Math.max(0, wMat - bMat),
    blackAdv: Math.max(0, bMat - wMat),
  };
}
