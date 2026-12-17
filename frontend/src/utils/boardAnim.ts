export interface PieceSlide {
  piece: string; // e.g. "wB", "bN", "wK"
  from: string;  // e.g. "e6"
  to: string;    // e.g. "d5"
  durationMs: number;
}

export interface PieceFade {
  piece: string;
  square: string;
}

export interface BoardMoveAnimation {
  slides: PieceSlide[];
  fadingOut: PieceFade[]; // captured pieces fading out on forward capture / en passant
  fadingIn: PieceFade[];  // restored pieces fading in when stepping backward from capture
  maxDurationMs: number;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

function squareCoords(sq: string): [number, number] {
  return [FILES.indexOf(sq[0]), parseInt(sq[1], 10)];
}

function slideDurationMs(from: string, to: string): number {
  const [f1, r1] = squareCoords(from);
  const [f2, r2] = squareCoords(to);
  const dist = Math.hypot(f2 - f1, r2 - r1);
  return Math.round(135 + Math.min(dist, 7) * 9);
}

function isPromotionPair(fromSq: string, fromPiece: string, toSq: string, toPiece: string): boolean {
  if (fromPiece[0] !== toPiece[0]) return false;
  const color = fromPiece[0];
  const [f1, r1] = squareCoords(fromSq);
  const [f2, r2] = squareCoords(toSq);
  if (Math.abs(f1 - f2) > 1) return false;

  const promoRank = color === 'w' ? 8 : 1;
  const preRank = color === 'w' ? 7 : 2;
  const isPromoType = (p: string) => ['Q', 'R', 'B', 'N'].includes(p[1]);

  // Forward promotion: pawn on 7th/2nd -> Q/R/B/N on 8th/1st
  if (fromPiece[1] === 'P' && r1 === preRank && isPromoType(toPiece) && r2 === promoRank) {
    return true;
  }
  // Backward un-promotion: Q/R/B/N on 8th/1st -> pawn on 7th/2nd
  if (isPromoType(fromPiece) && r1 === promoRank && toPiece[1] === 'P' && r2 === preRank) {
    return true;
  }
  return false;
}

function isCastlingSlides(a: PieceSlide, b: PieceSlide): boolean {
  if (a.piece[0] !== b.piece[0]) return false;
  const king = a.piece[1] === 'K' ? a : b.piece[1] === 'K' ? b : null;
  const rook = a.piece[1] === 'R' ? a : b.piece[1] === 'R' ? b : null;
  if (!king || !rook) return false;

  const expectedRank = king.piece[0] === 'w' ? 1 : 8;
  const [kf1, kr1] = squareCoords(king.from);
  const [kf2, kr2] = squareCoords(king.to);
  const [, rr1] = squareCoords(rook.from);
  const [, rr2] = squareCoords(rook.to);
  return (
    kr1 === expectedRank &&
    kr2 === expectedRank &&
    rr1 === expectedRank &&
    rr2 === expectedRank &&
    Math.abs(kf2 - kf1) === 2
  );
}

function isValidCaptureSquare(
  slide: PieceSlide,
  capturedSq: string,
  capturedPiece: string,
  direction: 'forward' | 'backward'
): boolean {
  if (capturedPiece[0] === slide.piece[0]) return false;
  if (direction === 'forward') {
    // Standard capture lands on capturedSq; en passant removes pawn on [toFile, fromRank]
    if (capturedSq === slide.to) return true;
    if (slide.piece[1] === 'P' && capturedPiece[1] === 'P' && capturedSq === `${slide.to[0]}${slide.from[1]}`) {
      return true;
    }
    return false;
  }
  // Backward step from capture: restored piece appears on slide.from (or en-passant square [fromFile, toRank])
  if (capturedSq === slide.from) return true;
  if (slide.piece[1] === 'P' && capturedPiece[1] === 'P' && capturedSq === `${slide.from[0]}${slide.to[1]}`) {
    return true;
  }
  return false;
}

/**
 * Computes piece slide/fade animations between two board states (supports forward & backward
 * stepping, captures, en passant, castling, promotions, and 1-full-move steps).
 * Returns null for large jumps (e.g. switching games or jumping many plies) so the board snaps cleanly.
 */
export function computeBoardMoveAnim(
  prevMap: Record<string, string>,
  nextMap: Record<string, string>,
  skipDragMove?: { from: string; to: string } | null
): BoardMoveAnimation | null {
  const removed: Array<{ sq: string; piece: string }> = [];
  const added: Array<{ sq: string; piece: string }> = [];

  const allSquares = new Set([...Object.keys(prevMap), ...Object.keys(nextMap)]);
  for (const sq of allSquares) {
    const p = prevMap[sq];
    const n = nextMap[sq];
    if (p === n) continue;
    if (p) removed.push({ sq, piece: p });
    if (n) added.push({ sq, piece: n });
  }

  if (removed.length === 0 && added.length === 0) return null;
  if (removed.length > 2 || added.length > 2) return null;

  const usedRemoved = new Set<number>();
  const usedAdded = new Set<number>();
  const slides: PieceSlide[] = [];

  // Pass 1: exact same-piece matches (reject ambiguous duplicates like two identical pieces moving)
  for (let ri = 0; ri < removed.length; ri++) {
    const rem = removed[ri];
    const matchingAdded: number[] = [];
    for (let ai = 0; ai < added.length; ai++) {
      if (!usedAdded.has(ai) && added[ai].piece === rem.piece) {
        matchingAdded.push(ai);
      }
    }
    if (matchingAdded.length === 1) {
      const ai = matchingAdded[0];
      usedRemoved.add(ri);
      usedAdded.add(ai);
      slides.push({
        piece: added[ai].piece,
        from: rem.sq,
        to: added[ai].sq,
        durationMs: slideDurationMs(rem.sq, added[ai].sq),
      });
    } else if (matchingAdded.length > 1) {
      // Ambiguous multi-move jump (e.g. 2 knights of the same color both moved)
      return null;
    }
  }

  // Pass 2: promotion or backward un-promotion matches
  for (let ri = 0; ri < removed.length; ri++) {
    if (usedRemoved.has(ri)) continue;
    for (let ai = 0; ai < added.length; ai++) {
      if (usedAdded.has(ai)) continue;
      if (isPromotionPair(removed[ri].sq, removed[ri].piece, added[ai].sq, added[ai].piece)) {
        usedRemoved.add(ri);
        usedAdded.add(ai);
        slides.push({
          piece: added[ai].piece,
          from: removed[ri].sq,
          to: added[ai].sq,
          durationMs: slideDurationMs(removed[ri].sq, added[ai].sq),
        });
        break;
      }
    }
  }

  const unmatchedRemoved = removed.filter((_, idx) => !usedRemoved.has(idx));
  const unmatchedAdded = added.filter((_, idx) => !usedAdded.has(idx));

  if (slides.length === 0) return null;

  const fadingOut: PieceFade[] = [];
  const fadingIn: PieceFade[] = [];

  if (slides.length === 1) {
    const sl = slides[0];
    if (unmatchedRemoved.length > 1 || unmatchedAdded.length > 1) return null;
    // Cannot both have an unmatched capture AND an unmatched restore in a 1-ply move
    if (unmatchedRemoved.length === 1 && unmatchedAdded.length === 1) return null;

    if (unmatchedRemoved.length === 1) {
      const cap = unmatchedRemoved[0];
      if (!isValidCaptureSquare(sl, cap.sq, cap.piece, 'forward')) return null;
      fadingOut.push({ piece: cap.piece, square: cap.sq });
    } else if (unmatchedAdded.length === 1) {
      const rest = unmatchedAdded[0];
      if (!isValidCaptureSquare(sl, rest.sq, rest.piece, 'backward')) return null;
      fadingIn.push({ piece: rest.piece, square: rest.sq });
    }
  } else if (slides.length === 2) {
    // Allow 2 slides ONLY for castling (same color K+R) OR a clean 1-full-move step (1 White + 1 Black, 0 unmatched)
    if (unmatchedRemoved.length > 0 || unmatchedAdded.length > 0) return null;
    const isCastle = isCastlingSlides(slides[0], slides[1]);
    const isOneEachColor = slides[0].piece[0] !== slides[1].piece[0];
    if (!isCastle && !isOneEachColor) return null;
  } else {
    return null;
  }

  // If the user manually dragged a piece onto its destination square, skip animating that dragged piece
  // (while still animating e.g. the castling rook!).
  const filteredSlides = skipDragMove
    ? slides.filter((s) => !(s.from === skipDragMove.from && s.to === skipDragMove.to))
    : slides;

  if (filteredSlides.length === 0) {
    return null;
  }

  const maxDurationMs = Math.max(
    filteredSlides.reduce((m, s) => Math.max(m, s.durationMs), 0),
    fadingOut.length > 0 ? 120 : 0,
    fadingIn.length > 0 ? 150 : 0
  );

  return {
    slides: filteredSlides,
    fadingOut,
    fadingIn,
    maxDurationMs,
  };
}
