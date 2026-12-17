import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';

export interface BoardHoverArrow {
  from: string;
  to: string;
  dashed?: boolean;
  color?: string;
}

export interface BoardHoverTactic {
  kind: 'pin' | 'skewer' | 'fork' | 'discovered' | 'xray' | 'deflection' | 'overload';
  label: string;
  color: string;
}

export interface BoardHoverFocus {
  squares: string[];
  arrow?: BoardHoverArrow | null;
  arrows?: BoardHoverArrow[];
  tactic?: BoardHoverTactic;
}

export interface ChessRefToken {
  text: string;
  focus: BoardHoverFocus | null;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

const PIECE_WORD_TO_TYPE: Record<string, PieceSymbol> = {
  king: 'k',
  queen: 'q',
  rook: 'r',
  rooks: 'r',
  bishop: 'b',
  bishops: 'b',
  knight: 'n',
  knights: 'n',
  pawn: 'p',
  pawns: 'p',
};

const PIECE_LETTER_TO_TYPE: Record<string, PieceSymbol> = {
  K: 'k',
  Q: 'q',
  R: 'r',
  B: 'b',
  N: 'n',
  P: 'p',
};

// Abstract chess nouns that turn a preceding piece word into a concept modifier
// (e.g. "your king safety", "your pawn structure", "the rook endgame").
const CONCEPT_FOLLOWERS = new Set([
  'safety',
  'structure',
  'chain',
  'storm',
  'shield',
  'majority',
  'minority',
  'island',
  'islands',
  'endgame',
  'endgames',
  'ending',
  'endings',
  'fork',
  'skewer',
  'pin',
  'sacrifice',
  'sac',
  'activity',
  'mobility',
  'coordination',
  'pair',
  'trade',
  'trades',
  'exchange',
  'exchanges',
  'break',
  'breaks',
  'push',
  'move',
  'moves',
  'check',
  'checks',
  'side',
  'hunt',
  'walk',
]);

export function fenPositionKey(fen?: string | null): string {
  if (!fen) return '';
  return fen.trim().split(/\s+/).slice(0, 2).join(' ');
}

function isLightSquare(sq: string): boolean {
  const f = FILES.indexOf(sq[0] as (typeof FILES)[number]);
  const r = parseInt(sq[1], 10) - 1;
  return (f + r) % 2 === 1;
}

function flipFenTurn(fen: string): string | null {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const flipped = [
    parts[0],
    parts[1] === 'w' ? 'b' : 'w',
    parts[2] || '-',
    '-', // clear en-passant target when artificially flipping side to move
    parts[4] || '0',
    parts[5] || '1',
  ].join(' ');
  try {
    new Chess(flipped);
    return flipped;
  } catch {
    return null;
  }
}

function tryChessMove(fen: string | null, sanOrObj: string | { from: string; to: string; promotion?: string }): { move: Move; nextFen: string } | null {
  if (!fen) return null;
  try {
    const c = new Chess(fen);
    const mv = c.move(sanOrObj as any);
    if (!mv) return null;
    return { move: mv, nextFen: c.fen() };
  } catch {
    return null;
  }
}

function getFenTurn(fen: string | null): Color | null {
  if (!fen) return null;
  const t = fen.trim().split(/\s+/)[1];
  return t === 'w' || t === 'b' ? t : null;
}

interface BoardIndex {
  valid: boolean;
  fen: string;
  flippedFen: string | null;
  turn: Color;
  perspective: Color;
  fullMove: number;
  bySquare: Map<Square, { type: PieceSymbol; color: Color }>;
  byColorType: Map<string, Square[]>;
  byType: Map<PieceSymbol, Square[]>;
  pawnsByFile: Map<string, { w: Square[]; b: Square[] }>;
}

export function buildBoardIndex(fen: string, perspective?: Color): BoardIndex {
  const bySquare = new Map<Square, { type: PieceSymbol; color: Color }>();
  const byColorType = new Map<string, Square[]>();
  const byType = new Map<PieceSymbol, Square[]>();
  const pawnsByFile = new Map<string, { w: Square[]; b: Square[] }>();

  for (const f of FILES) {
    pawnsByFile.set(f, { w: [], b: [] });
  }

  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return {
      valid: false,
      fen,
      flippedFen: null,
      turn: 'w',
      perspective: perspective || 'w',
      fullMove: 1,
      bySquare,
      byColorType,
      byType,
      pawnsByFile,
    };
  }

  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = board[r][c];
      if (!cell) continue;
      const sq = cell.square;
      bySquare.set(sq, { type: cell.type, color: cell.color });

      const ctKey = `${cell.color}:${cell.type}`;
      const ctList = byColorType.get(ctKey) || [];
      ctList.push(sq);
      byColorType.set(ctKey, ctList);

      const tList = byType.get(cell.type) || [];
      tList.push(sq);
      byType.set(cell.type, tList);

      if (cell.type === 'p') {
        const fileEntry = pawnsByFile.get(sq[0]);
        if (fileEntry) fileEntry[cell.color].push(sq);
      }
    }
  }

  const turn = chess.turn();
  const parts = fen.trim().split(/\s+/);
  const fullMove = Math.max(1, parseInt(parts[5] || '1', 10) || 1);

  return {
    valid: true,
    fen: chess.fen(),
    flippedFen: flipFenTurn(chess.fen()),
    turn,
    perspective: perspective || turn,
    fullMove,
    bySquare,
    byColorType,
    byType,
    pawnsByFile,
  };
}

export class VariationTracker {
  readonly board: BoardIndex;
  branchAnchor: string | null = null;
  lineFen: string;
  prevLineFen: string | null = null;
  lineDepth = 0;

  constructor(board: BoardIndex) {
    this.board = board;
    this.lineFen = board.fen;
  }

  startBlock(kind: 'paragraph' | 'list-item' | 'heading' | 'table-cell' | 'blockquote'): void {
    if (kind === 'list-item') {
      this.lineFen = this.branchAnchor || this.board.fen;
      this.prevLineFen = null;
      this.lineDepth = this.branchAnchor ? 1 : 0;
    } else if (kind === 'heading' || kind === 'table-cell') {
      this.branchAnchor = null;
      this.lineFen = this.board.fen;
      this.prevLineFen = null;
      this.lineDepth = 0;
    } else {
      this.lineFen = this.board.fen;
      this.prevLineFen = null;
      this.lineDepth = 0;
    }
  }

  endBlock(kind: 'paragraph' | 'list-item' | 'heading' | 'table-cell' | 'blockquote', rawText: string): void {
    const trimmed = rawText.trim().replace(/[*_`]+$/, '').trim();
    if (kind === 'paragraph' || kind === 'heading') {
      if (trimmed.endsWith(':') && this.lineDepth > 0 && this.lineFen !== this.board.fen) {
        // E.g. "After 1.Bxd5:" or "**After 1.Bxd5:**" — keep as anchor for following bullet variations
        this.branchAnchor = this.lineFen;
      } else if (!trimmed.endsWith(':')) {
        this.branchAnchor = null;
      }
    }
  }

  resolveSanMove(
    cleanSan: string,
    opts: { moveNum?: number; isBlackEllipsis?: boolean }
  ): { from: string; to: string; dashed: boolean } | null {
    const { moveNum, isBlackEllipsis } = opts;
    const baseFen = this.board.fen;
    const flippedFen = this.board.flippedFen;

    const tryCandidate = (
      candFen: string | null,
      expectedTurn: Color | null,
      mode: 'advance' | 'alt' | 'branch' | 'static'
    ): { from: string; to: string; dashed: boolean } | null => {
      if (!candFen) return null;
      if (expectedTurn && getFenTurn(candFen) !== expectedTurn) return null;
      const res = tryChessMove(candFen, cleanSan);
      if (!res) return null;

      if (mode === 'advance') {
        this.prevLineFen = candFen;
        this.lineFen = res.nextFen;
        this.lineDepth = candFen === baseFen ? 1 : this.lineDepth + 1;
      } else if (mode === 'branch') {
        this.prevLineFen = candFen;
        this.lineFen = res.nextFen;
        this.lineDepth = 2;
      }
      // mode === 'alt' keeps prevLineFen intact so sibling alternatives (e.g. Bd2/Bd8) resolve too!
      return {
        from: res.move.from,
        to: res.move.to,
        dashed: candFen !== baseFen,
      };
    };

    // 1. Explicit Black move number (e.g. "1...Rc3", "2...Kh5")
    if (isBlackEllipsis) {
      return (
        (this.lineDepth > 0 ? tryCandidate(this.lineFen, 'b', 'advance') : null) ||
        tryCandidate(this.prevLineFen, 'b', 'alt') ||
        tryCandidate(this.branchAnchor, 'b', 'branch') ||
        tryCandidate(baseFen, 'b', 'advance') ||
        tryCandidate(flippedFen, 'b', 'static')
      );
    }

    // 2. Explicit White/start move number (e.g. "1.Bxd5!", "2.Be4+!", "35.Bf4")
    if (moveNum !== undefined) {
      const startsFromBase = moveNum === 1 || moveNum === this.board.fullMove;
      if (startsFromBase) {
        const fromBase = tryCandidate(baseFen, null, 'advance');
        if (fromBase) return fromBase;
      }
      return (
        (this.lineDepth > 0 ? tryCandidate(this.lineFen, null, 'advance') : null) ||
        tryCandidate(this.prevLineFen, null, 'alt') ||
        tryCandidate(this.branchAnchor, null, 'branch') ||
        tryCandidate(baseFen, null, 'advance') ||
        tryCandidate(flippedFen, null, 'static')
      );
    }

    // 3. Unnumbered move token (e.g. "Bf4", "Nxf4!", "Bd2", "Bd8", "Nxe6", "Rc2")
    if (this.lineDepth > 0) {
      const cont = tryCandidate(this.lineFen, null, 'advance');
      if (cont) return cont;
      const alt = tryCandidate(this.prevLineFen, null, 'alt');
      if (alt) return alt;
    }

    return (
      tryCandidate(baseFen, null, 'advance') ||
      tryCandidate(this.branchAnchor, null, 'branch') ||
      tryCandidate(flippedFen, null, 'static')
    );
  }

  resolveCoordinateMove(from: Square, to: Square, promotion?: string): { from: string; to: string; dashed: boolean } | null {
    const baseFen = this.board.fen;
    const obj = { from, to, promotion: promotion ? promotion.toLowerCase() : undefined };

    const baseRes = tryChessMove(baseFen, obj);
    if (baseRes) {
      this.prevLineFen = baseFen;
      this.lineFen = baseRes.nextFen;
      this.lineDepth = 1;
      return { from, to, dashed: false };
    }

    if (this.lineDepth > 0) {
      const lineRes = tryChessMove(this.lineFen, obj);
      if (lineRes) {
        this.prevLineFen = this.lineFen;
        this.lineFen = lineRes.nextFen;
        this.lineDepth += 1;
        return { from, to, dashed: true };
      }
      const altRes = tryChessMove(this.prevLineFen, obj);
      if (altRes) {
        return { from, to, dashed: this.prevLineFen !== baseFen };
      }
    }

    const flipRes = tryChessMove(this.board.flippedFen, obj);
    if (flipRes) {
      return { from, to, dashed: true };
    }

    return null;
  }
}

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[A-Za-z0-9_]/.test(ch);
}

function nextWordAfter(text: string, idx: number): string {
  const rest = text.slice(idx);
  const m = rest.match(/^\s+([A-Za-z]+)/);
  return m ? m[1].toLowerCase() : '';
}

function ownerWordToColor(owner: string | undefined, board: BoardIndex): Color | null {
  if (!owner) return null;
  const low = owner.toLowerCase();
  if (low.startsWith('white')) return 'w';
  if (low.startsWith('black')) return 'b';
  if (low === 'your') return board.perspective;
  return null;
}

function parseMovePrefix(prefix: string | undefined): { moveNum?: number; isBlackEllipsis?: boolean } {
  if (!prefix) return {};
  const m = prefix.match(/^(\d+)\s*(\.\.\.|…|\.)/);
  if (!m) return {};
  const moveNum = parseInt(m[1], 10);
  const isBlackEllipsis = m[2] === '...' || m[2] === '…';
  return { moveNum, isBlackEllipsis };
}

// Compiled sticky regexes tried in strict priority order at each position.
const RE_URL = /https?:\/\/\S+/y;

// 1. "[Owner/the] [adj] <piece> on/at <sq>" e.g. "Black's knight on d5", "rook on c7"
const RE_PIECE_ON_SQ =
  /(?:(White's|Black's|white's|black's|White’s|Black’s|white’s|black’s|your|Your|the|The)\s+)?(?:(?:hanging|free|loose|trapped|passive|active|pinned|isolated|passed|backward|centralized|centralised|dark-squared|light-squared|bad|good|enemy|undefended|unprotected)\s+)?([Kk]ing|[Qq]ueen|[Rr]ook|[Bb]ishop|[Kk]night|[Pp]awn)\s+(?:on|at)\s+([a-h][1-8])/y;

// 2. "<sq> <piece>" e.g. "e6 bishop", "g5 bishop", "d5 knight"
const RE_SQ_PIECE = /([a-h][1-8])\s+([Kk]ing|[Qq]ueen|[Rr]ook|[Bb]ishop|[Kk]night|[Pp]awn)\b/y;

// 3. Explicit coordinate move: "e6xd5", "1.e6-d5!", "g5→f4", or strict legal 4-char UCI "e6d5"
const RE_LONG_MOVE =
  /(\d+\s*(?:\.\.\.|…|\.)\s*)?([a-h][1-8])\s*(x|-|→)?\s*([a-h][1-8])(?:=([QRBNqrbn]))?([+#])?([!?]{1,2})?/y;

// 4. Castling: "15.O-O!", "O-O-O", "0-0"
const RE_CASTLE =
  /(\d+\s*(?:\.\.\.|…|\.)\s*)?(O-O-O|O-O|0-0-0|0-0)([+#])?([!?]{1,2})?/y;

// 5a. Piece SAN or static Piece-on-square: "Be6", "Pd4", "1.Bxd5!", "1...Rc3", "2.Be4+!", "Rfe1", "1.Bf4??"
const RE_PIECE_SAN =
  /(\d+\s*(?:\.\.\.|…|\.)\s*)?([KQRBNP])([a-h]?[1-8]?)(x)?([a-h][1-8])([+#])?([!?]{1,2})?/y;

// 5b. Pawn capture / promotion / numbered pawn move: "exd5", "1.e4!", "b8=Q+", "cxb4"
const RE_PAWN_SAN =
  /(\d+\s*(?:\.\.\.|…|\.)\s*)?(?:([a-h])x([a-h][1-8])(?:=([QRBN]))?|([a-h][18])=([QRBN])|([a-h][1-8]))([+#])?([!?]{1,2})?/y;

// 6. Bare square coordinate: "d5", "e6", "g5", "c7"
const RE_BARE_SQ = /([a-h][1-8])/y;

// 7. File-qualified pawn: "the d-pawn", "White's f-pawn", "d-pawn"
const RE_FILE_PAWN =
  /(?:(White's|Black's|white's|black's|White’s|Black’s|white’s|black’s|your|Your|the|The)\s+)?([a-h])-(pawns?)/y;

// 8a. Bishop pair / both pieces: "both your bishops", "your bishop pair", "the two bishops", "two bishops"
const RE_BOTH_PIECES =
  /(?:[Bb]oth\s+(your|White's|Black's|white's|black's|White’s|Black’s|white’s|black’s)\s+(bishops|rooks|knights)|(your|Your|White's|Black's|white's|black's|White’s|Black’s|white’s|black’s|the|The)\s+(?:two\s+(bishops|rooks|knights)|bishop\s+pair)|[Tt]wo\s+(bishops))/y;

// 8b. Owner-qualified piece(s): "Black's rook", "Your king", "your pawns", "White's dark-squared bishop"
const RE_OWNER_PIECE =
  /(White's|Black's|white's|black's|White’s|Black’s|white’s|black’s|your|Your)\s+(?:(light-squared|dark-squared)\s+)?(?:(?:free|hanging|loose|trapped|active|passive|centralized|centralised|bad|good|isolated|passed|backward|remaining|other|undefended|unprotected)\s+)?(king|queen|rooks?|bishops?|knights?|pawns?)/y;

// 8c. Definite unique piece on the board: "the rook", "The knight", "the free knight", "the very knight", "the dark-squared bishop"
const RE_DEFINITE_PIECE =
  /(the|The)\s+(?:(light-squared|dark-squared)\s+)?(?:(free|very|hanging|loose|trapped|passive|active|enemy|opponent's|opponent’s|centralized|centralised|bad|good|remaining|lone|undefended|unprotected)\s+)?(queen|rook|bishop|knight)/y;

function trimSentenceQuestionMark(fullMatch: string, annot: string | undefined, hasMovePrefix: boolean, nextChar: string | undefined): { text: string; annot: string | undefined } {
  // In English questions like "Why play Bf4?" or "What attacks d5?", a single trailing '?'
  // without a move number and at sentence end is punctuation, not a blunder glyph.
  if (annot === '?' && !hasMovePrefix && (!nextChar || /[\s)"'\].,;:]/.test(nextChar))) {
    return { text: fullMatch.slice(0, -1), annot: undefined };
  }
  return { text: fullMatch, annot };
}

export function tokenizeChessRefs(text: string, tracker: VariationTracker): ChessRefToken[] {
  const board = tracker.board;
  if (!text || !board.valid) {
    return text ? [{ text, focus: null }] : [];
  }

  const tokens: ChessRefToken[] = [];
  let plainStart = 0;
  let pos = 0;
  const len = text.length;

function sqToCoords(sq: string): [number, number] {
  return [FILES.indexOf(sq[0] as (typeof FILES)[number]), parseInt(sq[1], 10) - 1];
}

function coordsToSq(f: number, r: number): Square | null {
  if (f < 0 || f > 7 || r < 0 || r > 7) return null;
  return `${FILES[f]}${r + 1}` as Square;
}

function findRayAttacker(board: BoardIndex, frontSq: Square, backSq: Square): Square | null {
  const [f1, r1] = sqToCoords(frontSq);
  const [f2, r2] = sqToCoords(backSq);
  const df = f1 - f2;
  const dr = r1 - r2;
  const isOrtho = df === 0 || dr === 0;
  const isDiag = Math.abs(df) === Math.abs(dr) && df !== 0;
  if (!isOrtho && !isDiag) return null;
  const stepF = df === 0 ? 0 : df > 0 ? 1 : -1;
  const stepR = dr === 0 ? 0 : dr > 0 ? 1 : -1;
  const frontPiece = board.bySquare.get(frontSq);
  const victimColor = frontPiece?.color || board.bySquare.get(backSq)?.color;
  let cf = f1 + stepF;
  let cr = r1 + stepR;
  while (cf >= 0 && cf <= 7 && cr >= 0 && cr <= 7) {
    const sq = coordsToSq(cf, cr)!;
    const pc = board.bySquare.get(sq);
    if (pc) {
      const validSlider = isDiag ? (pc.type === 'b' || pc.type === 'q') : (pc.type === 'r' || pc.type === 'q');
      if (validSlider && (!victimColor || pc.color !== victimColor)) {
        return sq;
      }
      return null;
    }
    cf += stepF;
    cr += stepR;
  }
  return null;
}

function findCommonAttacker(fen: string | null | undefined, sq1: Square, sq2: Square): Square | null {
  if (!fen) return null;
  try {
    const c = new Chess(fen);
    const p1 = c.get(sq1);
    const p2 = c.get(sq2);
    const victimColor = p1?.color || p2?.color;
    const atkColors: Color[] = victimColor ? [victimColor === 'w' ? 'b' : 'w'] : ['w', 'b'];
    for (const ac of atkColors) {
      const a1 = new Set(c.attackers(sq1, ac));
      for (const s of c.attackers(sq2, ac)) {
        if (a1.has(s)) return s as Square;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

const TARGET_FRAG =
  `(?:(?:the|white'?s|black'?s|your|opponent'?s|enemy)\\s+)?` +
  `(?:(?:light-squared|dark-squared|pinned|hanging|undefended|free|exposed|enemy)\\s+)?` +
  `(?:(?:king|queen|rook|bishop|knight|pawn)\\s+(?:on|at)\\s+[a-h][1-8]|[a-h][1-8]\\s+(?:king|queen|rook|bishop|knight|pawn)|[a-h][1-8]|(?:king|queen|rook|bishop|knight))`;

const RE_TACTIC_PIN = new RegExp(
  `\\b(pins?|pinning|pinned)\\s+(${TARGET_FRAG})\\s+(?:to|against)\\s+(${TARGET_FRAG})\\b`,
  'iy'
);
const RE_TACTIC_SKEWER = new RegExp(
  `\\b(skewers?|skewering)\\s+(${TARGET_FRAG})\\s+(?:to|and|behind|winning)\\s+(${TARGET_FRAG})\\b`,
  'iy'
);
const RE_TACTIC_FORK = new RegExp(
  `\\b(forks?|forking|double[- ]attacks?|attacks?\\s+both)\\s+(${TARGET_FRAG})\\s+and\\s+(${TARGET_FRAG})\\b`,
  'iy'
);
const RE_TACTIC_XRAY = new RegExp(
  `\\b(x-?rays?|x-?raying)\\s+(${TARGET_FRAG})(?:\\s+(?:through|behind|to)\\s+(${TARGET_FRAG}))?\\b`,
  'iy'
);
const RE_TACTIC_DEFLECT = new RegExp(
  `\\b(deflects?|deflecting)\\s+(${TARGET_FRAG})\\s+from\\s+(${TARGET_FRAG})\\b`,
  'iy'
);
const RE_TACTIC_OVERLOAD = new RegExp(
  `\\b(overloads?|overloading)\\s+(${TARGET_FRAG})\\b`,
  'iy'
);
const RE_TACTIC_DISCOVERED = new RegExp(
  `\\b(discovered\\s+(?:attack|check))(?:\\s+(?:on|against)\\s+(${TARGET_FRAG}))?\\b`,
  'iy'
);

function canPieceReachHypothetical(pType: PieceSymbol, from: Square, to: Square): boolean {
  if (from === to) return false;
  const [f1, r1] = sqToCoords(from);
  const [f2, r2] = sqToCoords(to);
  const df = Math.abs(f1 - f2);
  const dr = Math.abs(r1 - r2);
  if (pType === 'r') return df === 0 || dr === 0;
  if (pType === 'b') return df === dr;
  if (pType === 'q') return df === 0 || dr === 0 || df === dr;
  if (pType === 'n') return (df === 1 && dr === 2) || (df === 2 && dr === 1);
  if (pType === 'k') return df <= 1 && dr <= 1;
  return false;
}

function findHypotheticalOrigin(board: BoardIndex, pType: PieceSymbol, dest: Square, disambig: string): Square | null {
  const candidates = (board.byType.get(pType) || []).filter((sq) => {
    if (disambig) {
      if (disambig.length === 1) {
        if (/[a-h]/.test(disambig) && sq[0] !== disambig) return false;
        if (/[1-8]/.test(disambig) && sq[1] !== disambig) return false;
      } else if (sq !== disambig) {
        return false;
      }
    }
    return canPieceReachHypothetical(pType, sq, dest);
  });
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    // Prefer the closest candidate (e.g. Ra1 over Rh1 for Rb1)
    const [df0, dr0] = sqToCoords(dest);
    candidates.sort((a, b) => {
      const [af, ar] = sqToCoords(a);
      const [bf, br] = sqToCoords(b);
      return Math.hypot(af - df0, ar - dr0) - Math.hypot(bf - df0, br - dr0);
    });
    const [af, ar] = sqToCoords(candidates[0]);
    const [bf, br] = sqToCoords(candidates[1]);
    if (Math.hypot(af - df0, ar - dr0) < Math.hypot(bf - df0, br - dr0)) {
      return candidates[0];
    }
  }
  return null;
}

function resolveTargetPhrase(raw: string, board: BoardIndex): Square | null {
  const s = raw.trim();
  const sqMatch = s.match(/\b([a-h][1-8])\b/);
  if (sqMatch) return sqMatch[1] as Square;
  const lower = s.toLowerCase();
  const owner = ownerWordToColor(lower.split(/\s+/)[0], board);
  for (const [word, pType] of Object.entries(PIECE_WORD_TO_TYPE)) {
    if (new RegExp(`\\b${word}\\b`).test(lower)) {
      const sqs = owner
        ? board.byColorType.get(`${owner}:${pType}`) || []
        : board.byType.get(pType) || [];
      if (sqs.length === 1) return sqs[0];
    }
  }
  return null;
}

  const pushPlain = (end: number) => {
    if (end > plainStart) {
      tokens.push({ text: text.slice(plainStart, end), focus: null });
    }
  };

  const emitMatch = (matchText: string, focus: BoardHoverFocus) => {
    pushPlain(pos);
    tokens.push({ text: matchText, focus });
    pos += matchText.length;
    plainStart = pos;
  };

  while (pos < len) {
    // Only test token rules at clean leading boundaries
    if (pos > 0 && isWordChar(text[pos - 1])) {
      pos++;
      continue;
    }

    // 0. Skip URLs completely
    if (text[pos] === 'h' || text[pos] === 'H') {
      RE_URL.lastIndex = pos;
      const um = RE_URL.exec(text);
      if (um) {
        pos += um[0].length;
        continue;
      }
    }

    // 0.5. Common tactical motif phrases (Pin, Skewer, Fork, X-Ray, Deflection, Overload, Discovered)
    {
      RE_TACTIC_PIN.lastIndex = pos;
      const mp = RE_TACTIC_PIN.exec(text);
      if (mp && !isWordChar(text[pos + mp[0].length])) {
        const sq1 = resolveTargetPhrase(mp[2], board);
        const sq2 = resolveTargetPhrase(mp[3], board);
        if (sq1 && sq2 && sq1 !== sq2) {
          const pinner = findRayAttacker(board, sq1, sq2);
          const arrows: BoardHoverArrow[] = pinner
            ? [
                { from: pinner, to: sq1, dashed: false, color: 'amber' },
                { from: sq1, to: sq2, dashed: true, color: 'amber' },
              ]
            : [{ from: sq1, to: sq2, dashed: true, color: 'amber' }];
          emitMatch(mp[0], {
            squares: pinner ? [pinner, sq1, sq2] : [sq1, sq2],
            arrow: arrows[0],
            arrows,
            tactic: { kind: 'pin', label: 'Pin', color: 'amber' },
          });
          continue;
        }
      }

      RE_TACTIC_SKEWER.lastIndex = pos;
      const ms = RE_TACTIC_SKEWER.exec(text);
      if (ms && !isWordChar(text[pos + ms[0].length])) {
        const sq1 = resolveTargetPhrase(ms[2], board);
        const sq2 = resolveTargetPhrase(ms[3], board);
        if (sq1 && sq2 && sq1 !== sq2) {
          const attacker = findRayAttacker(board, sq1, sq2);
          const arrows: BoardHoverArrow[] = attacker
            ? [
                { from: attacker, to: sq1, dashed: false, color: 'rose' },
                { from: sq1, to: sq2, dashed: true, color: 'rose' },
              ]
            : [{ from: sq1, to: sq2, dashed: true, color: 'rose' }];
          emitMatch(ms[0], {
            squares: attacker ? [attacker, sq1, sq2] : [sq1, sq2],
            arrow: arrows[0],
            arrows,
            tactic: { kind: 'skewer', label: 'Skewer', color: 'rose' },
          });
          continue;
        }
      }

      RE_TACTIC_FORK.lastIndex = pos;
      const mf = RE_TACTIC_FORK.exec(text);
      if (mf && !isWordChar(text[pos + mf[0].length])) {
        const sq1 = resolveTargetPhrase(mf[2], board);
        const sq2 = resolveTargetPhrase(mf[3], board);
        if (sq1 && sq2 && sq1 !== sq2) {
          const forker = findCommonAttacker(board.fen, sq1, sq2);
          const arrows: BoardHoverArrow[] = forker
            ? [
                { from: forker, to: sq1, dashed: false, color: 'rose' },
                { from: forker, to: sq2, dashed: false, color: 'rose' },
              ]
            : [];
          emitMatch(mf[0], {
            squares: forker ? [forker, sq1, sq2] : [sq1, sq2],
            arrow: arrows[0] || null,
            arrows,
            tactic: { kind: 'fork', label: 'Fork', color: 'rose' },
          });
          continue;
        }
      }

      RE_TACTIC_XRAY.lastIndex = pos;
      const mx = RE_TACTIC_XRAY.exec(text);
      if (mx && !isWordChar(text[pos + mx[0].length])) {
        const sq1 = resolveTargetPhrase(mx[2], board);
        const sq2 = mx[3] ? resolveTargetPhrase(mx[3], board) : null;
        if (sq1) {
          const arrows: BoardHoverArrow[] = sq2 && sq2 !== sq1 ? [{ from: sq2, to: sq1, dashed: true, color: 'violet' }] : [];
          emitMatch(mx[0], {
            squares: sq2 && sq2 !== sq1 ? [sq1, sq2] : [sq1],
            arrow: arrows[0] || null,
            arrows,
            tactic: { kind: 'xray', label: 'X-Ray', color: 'violet' },
          });
          continue;
        }
      }

      RE_TACTIC_DEFLECT.lastIndex = pos;
      const md = RE_TACTIC_DEFLECT.exec(text);
      if (md && !isWordChar(text[pos + md[0].length])) {
        const sq1 = resolveTargetPhrase(md[2], board);
        const sq2 = resolveTargetPhrase(md[3], board);
        if (sq1 && sq2 && sq1 !== sq2) {
          const arrows: BoardHoverArrow[] = [{ from: sq1, to: sq2, dashed: true, color: 'amber' }];
          emitMatch(md[0], {
            squares: [sq1, sq2],
            arrow: arrows[0],
            arrows,
            tactic: { kind: 'deflection', label: 'Deflection', color: 'amber' },
          });
          continue;
        }
      }

      RE_TACTIC_OVERLOAD.lastIndex = pos;
      const mo = RE_TACTIC_OVERLOAD.exec(text);
      if (mo && !isWordChar(text[pos + mo[0].length])) {
        const sq1 = resolveTargetPhrase(mo[2], board);
        if (sq1) {
          emitMatch(mo[0], {
            squares: [sq1],
            tactic: { kind: 'overload', label: 'Overload', color: 'amber' },
          });
          continue;
        }
      }

      RE_TACTIC_DISCOVERED.lastIndex = pos;
      const mdisc = RE_TACTIC_DISCOVERED.exec(text);
      if (mdisc && !isWordChar(text[pos + mdisc[0].length])) {
        const sq1 = mdisc[2] ? resolveTargetPhrase(mdisc[2], board) : null;
        if (sq1) {
          emitMatch(mdisc[0], {
            squares: [sq1],
            tactic: { kind: 'discovered', label: 'Discovered Attack', color: 'rose' },
          });
          continue;
        }
      }
    }

    // 1. "[Owner/the] [adj] <piece> on/at <sq>"
    RE_PIECE_ON_SQ.lastIndex = pos;
    const m1 = RE_PIECE_ON_SQ.exec(text);
    if (m1 && !isWordChar(text[pos + m1[0].length])) {
      const ownerColor = ownerWordToColor(m1[1], board);
      const pType = PIECE_WORD_TO_TYPE[m1[2].toLowerCase()];
      const sq = m1[3] as Square;
      const piece = board.bySquare.get(sq);
      if (piece && piece.type === pType && (!ownerColor || piece.color === ownerColor)) {
        emitMatch(m1[0], { squares: [sq] });
        continue;
      }
    }

    // 2. "<sq> <piece>" (e.g. "e6 bishop", "g5 bishop")
    RE_SQ_PIECE.lastIndex = pos;
    const m2 = RE_SQ_PIECE.exec(text);
    if (m2 && !isWordChar(text[pos + m2[0].length])) {
      const sq = m2[1] as Square;
      const pType = PIECE_WORD_TO_TYPE[m2[2].toLowerCase()];
      const piece = board.bySquare.get(sq);
      if (piece && piece.type === pType) {
        emitMatch(m2[0], { squares: [sq] });
        continue;
      }
    }

    // 3. Explicit coordinate move: "e6xd5", "g5-f4", "d5→f4", or legal 4-char UCI "e6d5"
    RE_LONG_MOVE.lastIndex = pos;
    const m3 = RE_LONG_MOVE.exec(text);
    if (m3 && !isWordChar(text[pos + m3[0].length])) {
      const from = m3[2] as Square;
      const sep = m3[3]; // 'x' | '-' | '→' | undefined
      const to = m3[4] as Square;
      const promo = m3[5];
      // Disallow whitespace-separated squares like "e6 g5" (only allow no-sep when tightly joined like "e6d5")
      const isSpaceSeparatedSquares = !sep && /\s/.test(m3[0].slice(m3[1]?.length || 0));
      const follower = nextWordAfter(text, pos + m3[0].length);
      const isGeometryRange = sep === '-' && (follower === 'diagonal' || follower === 'file' || follower === 'rank');
      if (from !== to && !isSpaceSeparatedSquares && !isGeometryRange) {
        const resolved = tracker.resolveCoordinateMove(from, to, promo);
        if (resolved) {
          emitMatch(m3[0], {
            squares: [resolved.from, resolved.to],
            arrow: { from: resolved.from, to: resolved.to, dashed: resolved.dashed },
          });
          continue;
        }
        if ((sep === 'x' || sep === '→') && board.bySquare.has(from)) {
          emitMatch(m3[0], {
            squares: [from, to],
            arrow: { from, to, dashed: false },
          });
          continue;
        }
      }
    }

    // 4. Castling: "15.O-O!", "O-O-O", "0-0"
    RE_CASTLE.lastIndex = pos;
    const m4 = RE_CASTLE.exec(text);
    if (m4 && !isWordChar(text[pos + m4[0].length])) {
      const rawCastle = m4[2];
      const normSan = rawCastle.replace(/0/g, 'O');
      const prefixInfo = parseMovePrefix(m4[1]);
      const resolved = tracker.resolveSanMove(normSan, prefixInfo);
      if (resolved) {
        emitMatch(m4[0], {
          squares: [resolved.from, resolved.to],
          arrow: { from: resolved.from, to: resolved.to, dashed: resolved.dashed },
        });
        continue;
      }
      // Only fallback for alphabetic O-O / O-O-O when a king is actually on e1 or e8
      if (rawCastle.startsWith('O')) {
        const isLong = normSan === 'O-O-O';
        const kingColor = prefixInfo.isBlackEllipsis ? 'b' : board.turn;
        const kSq = (kingColor === 'w' ? 'e1' : 'e8') as Square;
        const rSq = (kingColor === 'w' ? (isLong ? 'a1' : 'h1') : isLong ? 'a8' : 'h8') as Square;
        const tSq = (kingColor === 'w' ? (isLong ? 'c1' : 'g1') : isLong ? 'c8' : 'g8') as Square;
        if (
          board.bySquare.get(kSq)?.type === 'k' &&
          board.bySquare.get(kSq)?.color === kingColor &&
          board.bySquare.get(rSq)?.type === 'r' &&
          board.bySquare.get(rSq)?.color === kingColor
        ) {
          emitMatch(m4[0], {
            squares: [kSq, tSq],
            arrow: { from: kSq, to: tSq, dashed: true },
          });
          continue;
        }
      }
    }

    // 5a. Piece-on-square notation ("Be6", "Pd4", "Nd5") OR Piece SAN move ("1.Bxd5!", "1...Rc3", "2.Be4+!", "Bf4")
    RE_PIECE_SAN.lastIndex = pos;
    const m5a = RE_PIECE_SAN.exec(text);
    if (m5a && !isWordChar(text[pos + m5a[0].length])) {
      const movePrefix = m5a[1];
      const pieceChar = m5a[2];
      const disambig = m5a[3] || '';
      const cap = m5a[4] || '';
      const dest = m5a[5] as Square;
      const check = m5a[6] || '';
      const trimmed = trimSentenceQuestionMark(m5a[0], m5a[7], Boolean(movePrefix), text[pos + m5a[0].length]);
      const annot = trimmed.annot || '';
      const matchText = trimmed.text;
      const pType = PIECE_LETTER_TO_TYPE[pieceChar];

      // Static piece-on-square check (e.g. "Be6", "Bg5", "Pd4", "Nd5", "Rc7")
      const isBarePieceSquare = !movePrefix && !disambig && !cap && !check && !annot;
      if (isBarePieceSquare) {
        const occ = board.bySquare.get(dest);
        if (occ && occ.type === pType) {
          emitMatch(matchText, { squares: [dest] });
          continue;
        }
        // 'P' is only valid as static piece-on-square notation (e.g. Pd4), never as a SAN move
        if (pieceChar === 'P') {
          pos++;
          continue;
        }
      }

      if (pieceChar !== 'P') {
        const cleanSan = `${pieceChar}${disambig}${cap}${dest}`;
        const prefixInfo = parseMovePrefix(movePrefix);
        const resolved = tracker.resolveSanMove(cleanSan, prefixInfo);
        if (resolved) {
          emitMatch(matchText, {
            squares: [resolved.from, resolved.to],
            arrow: { from: resolved.from, to: resolved.to, dashed: resolved.dashed },
          });
          continue;
        }
        // Fallback for hypothetical/future piece moves (e.g. "Rb1" after Nc3 + Qxb2??):
        // if that piece type exists on the board, show a dashed hypothetical arrow or destination highlight.
        if ((board.byType.get(pType)?.length || 0) > 0) {
          const hypFrom = findHypotheticalOrigin(board, pType, dest, disambig);
          if (hypFrom) {
            emitMatch(matchText, {
              squares: [hypFrom, dest],
              arrow: { from: hypFrom, to: dest, dashed: true },
            });
          } else {
            emitMatch(matchText, { squares: [dest] });
          }
          continue;
        }
      }
    }

    // 5b. Pawn SAN move (only captures, promotions, numbered moves, or annotated moves — never plain bare square!)
    RE_PAWN_SAN.lastIndex = pos;
    const m5b = RE_PAWN_SAN.exec(text);
    if (m5b && !isWordChar(text[pos + m5b[0].length])) {
      const movePrefix = m5b[1];
      const capFile = m5b[2];
      const capDest = m5b[3] as Square | undefined;
      const capPromo = m5b[4];
      const pushPromoDest = m5b[5] as Square | undefined;
      const pushPromo = m5b[6];
      const pushDest = m5b[7] as Square | undefined;
      const check = m5b[8] || '';
      const trimmed = trimSentenceQuestionMark(m5b[0], m5b[9], Boolean(movePrefix), text[pos + m5b[0].length]);
      const annot = trimmed.annot || '';
      const matchText = trimmed.text;

      const isExplicitPawnMove = Boolean(capFile || pushPromo || movePrefix || check || annot);
      if (isExplicitPawnMove) {
        const dest = (capDest || pushPromoDest || pushDest) as Square;
        let cleanSan = dest as string;
        if (capFile && capDest) {
          cleanSan = `${capFile}x${capDest}${capPromo ? `=${capPromo}` : ''}`;
        } else if (pushPromoDest && pushPromo) {
          cleanSan = `${pushPromoDest}=${pushPromo}`;
        }
        const prefixInfo = parseMovePrefix(movePrefix);
        const resolved = tracker.resolveSanMove(cleanSan, prefixInfo);
        if (resolved) {
          emitMatch(matchText, {
            squares: [resolved.from, resolved.to],
            arrow: { from: resolved.from, to: resolved.to, dashed: resolved.dashed },
          });
          continue;
        }
        // Fallback: if move prefix / capture / promotion and pawns exist, highlight destination square
        if ((movePrefix || capFile || pushPromo) && (board.byType.get('p')?.length || 0) > 0) {
          emitMatch(matchText, { squares: [dest] });
          continue;
        }
      }
    }

    // 6. Explicit coordinate square ("d5", "e6", "g5", "e5", "c7", "f4")
    // Guard against hyphenated IDs like "foo-a1" (allow em-dash/en-dash/space/slash/parens before)
    const hyphenAttached = pos >= 2 && text[pos - 1] === '-' && isWordChar(text[pos - 2]);
    if (!hyphenAttached) {
      RE_BARE_SQ.lastIndex = pos;
      const m6 = RE_BARE_SQ.exec(text);
      if (m6 && !isWordChar(text[pos + m6[0].length])) {
        // Also guard against decimals/ratings or trailing hyphen-digits like "a1-2"
        emitMatch(m6[0], { squares: [m6[1]] });
        continue;
      }
    }

    // 7. File-qualified pawn ("the d-pawn", "d-pawn", "White's f-pawn")
    RE_FILE_PAWN.lastIndex = pos;
    const m7 = RE_FILE_PAWN.exec(text);
    if (m7 && !isWordChar(text[pos + m7[0].length])) {
      const ownerColor = ownerWordToColor(m7[1], board);
      const file = m7[2];
      const isPlural = m7[3].toLowerCase().endsWith('s');
      const entry = board.pawnsByFile.get(file);
      if (entry) {
        let sqs: Square[] = [];
        if (ownerColor) {
          sqs = entry[ownerColor];
        } else if (isPlural) {
          sqs = [...entry.w, ...entry.b];
        } else if (entry.w.length > 0 && entry.b.length === 0) {
          sqs = entry.w;
        } else if (entry.b.length > 0 && entry.w.length === 0) {
          sqs = entry.b;
        }
        if (sqs.length > 0) {
          emitMatch(m7[0], { squares: sqs });
          continue;
        }
      }
    }

    // 8a. Bishop pair / both pieces ("both your bishops", "your bishop pair", "the two bishops", "two bishops")
    RE_BOTH_PIECES.lastIndex = pos;
    const m8a = RE_BOTH_PIECES.exec(text);
    if (m8a && !isWordChar(text[pos + m8a[0].length])) {
      const ownerRaw = m8a[1] || m8a[3];
      const ownerColor = ownerWordToColor(ownerRaw, board);
      const pieceWord = (m8a[2] || m8a[4] || m8a[5] || 'bishops').toLowerCase();
      const pType = PIECE_WORD_TO_TYPE[pieceWord] || 'b';
      const follower = nextWordAfter(text, pos + m8a[0].length);

      if (!CONCEPT_FOLLOWERS.has(follower)) {
        if (ownerColor) {
          const sqs = board.byColorType.get(`${ownerColor}:${pType}`) || [];
          if (sqs.length >= 2) {
            emitMatch(m8a[0], { squares: sqs });
            continue;
          }
        } else {
          const wSqs = board.byColorType.get(`w:${pType}`) || [];
          const bSqs = board.byColorType.get(`b:${pType}`) || [];
          if (wSqs.length >= 2 && bSqs.length < 2) {
            emitMatch(m8a[0], { squares: wSqs });
            continue;
          }
          if (bSqs.length >= 2 && wSqs.length < 2) {
            emitMatch(m8a[0], { squares: bSqs });
            continue;
          }
        }
      }
    }

    // 8b. Owner-qualified piece(s): "Black's rook", "Your king", "your pawns"
    RE_OWNER_PIECE.lastIndex = pos;
    const m8b = RE_OWNER_PIECE.exec(text);
    if (m8b && !isWordChar(text[pos + m8b[0].length])) {
      const follower = nextWordAfter(text, pos + m8b[0].length);
      if (!CONCEPT_FOLLOWERS.has(follower)) {
        const ownerColor = ownerWordToColor(m8b[1], board);
        const sqColorMod = m8b[2]?.toLowerCase();
        const noun = m8b[3].toLowerCase();
        const isPlural = noun.endsWith('s');
        const pType = PIECE_WORD_TO_TYPE[noun];
        if (ownerColor && pType) {
          let sqs = board.byColorType.get(`${ownerColor}:${pType}`) || [];
          if (sqColorMod === 'light-squared') sqs = sqs.filter(isLightSquare);
          if (sqColorMod === 'dark-squared') sqs = sqs.filter((s) => !isLightSquare(s));

          if ((isPlural && sqs.length >= 1) || (!isPlural && sqs.length === 1)) {
            emitMatch(m8b[0], { squares: sqs });
            continue;
          }
        }
      }
    }

    // 8c. Definite unique piece on the board: "the rook", "The knight", "the free knight", "the dark-squared bishop"
    RE_DEFINITE_PIECE.lastIndex = pos;
    const m8c = RE_DEFINITE_PIECE.exec(text);
    if (m8c && !isWordChar(text[pos + m8c[0].length])) {
      const follower = nextWordAfter(text, pos + m8c[0].length);
      if (!CONCEPT_FOLLOWERS.has(follower)) {
        const sqColorMod = m8c[2]?.toLowerCase();
        const adj = m8c[3]?.toLowerCase();
        const pType = PIECE_WORD_TO_TYPE[m8c[4].toLowerCase()];
        if (pType) {
          let sqs =
            adj === 'enemy' || adj === "opponent's" || adj === 'opponent’s'
              ? board.byColorType.get(`${board.perspective === 'w' ? 'b' : 'w'}:${pType}`) || []
              : board.byType.get(pType) || [];
          if (sqColorMod === 'light-squared') sqs = sqs.filter(isLightSquare);
          if (sqColorMod === 'dark-squared') sqs = sqs.filter((s) => !isLightSquare(s));

          if (sqs.length === 1) {
            emitMatch(m8c[0], { squares: sqs });
            continue;
          }
        }
      }
    }

    pos++;
  }

  pushPlain(len);
  return tokens;
}
