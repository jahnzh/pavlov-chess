import { useEffect, useState } from 'react';
import { Chess } from 'chess.js';
import { ArrowLeft, CheckCircle2, Lightbulb, RotateCcw } from 'lucide-react';
import { api } from '../api/client';
import type { BoardTheme, GameDetail, PlyRecord } from '../types/chess';
import { classifyPlyRecord } from '../utils/moveClassify';
import { soundEngine } from '../utils/sound';
import { ChessBoard } from './ChessBoard';
import { MobileSession } from './MobileSession';

export function reviewPositions(game: GameDetail) {
  if (game.analysis_status !== 'done') return [];
  return game.plies.filter(p => {
    if (!p.is_focus || !p.sf_best_uci || p.uci === p.sf_best_uci) return false;
    const kind = classifyPlyRecord(p)?.kind;
    return kind && ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(kind);
  });
}

interface Props {
  positions: PlyRecord[];
  theme: BoardTheme;
  mobile: boolean;
  onExit: () => void;
}

type Answer = {
  fen: string;
  san: string;
  uci: string;
  revealed: boolean;
};

const primary = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold bg-emerald-400 text-slate-950 hover:bg-emerald-300';
const secondary = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold surface-2 hover:text-emerald-300';

export function MistakeReview({ positions, theme, mobile, onExit }: Props) {
  const [round, setRound] = useState(positions);
  const [index, setIndex] = useState(0);
  const [retry, setRetry] = useState<PlyRecord[]>([]);
  const [solved, setSolved] = useState(0);
  const position = round[index];

  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (!mobile || !position)) onExit();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [mobile, position, onExit]);

  if (!position) {
    return (
      <section className="surface-1 max-w-lg mx-auto mt-8 rounded-2xl text-center p-6 space-y-4">
        <CheckCircle2 className="mx-auto text-emerald-400" size={36} />
        <h2 className="text-xl font-bold">Review complete</h2>
        <p className="text-slate-300">You solved {solved} of {round.length} {round.length === 1 ? 'position' : 'positions'}. You got {round.length - retry.length} on your first try without a hint.</p>
        <div className="flex justify-center flex-wrap gap-2">
          <button className={secondary} onClick={onExit}>Back to analysis</button>
          {retry.length > 0 && (
            <button className={primary} onClick={() => {
              setRound(retry);
              setIndex(0);
              setSolved(0);
              setRetry([]);
            }}><RotateCcw size={16} />Retry {retry.length} {retry.length === 1 ? 'position' : 'positions'}</button>
          )}
        </div>
      </section>
    );
  }

  return <ReviewPosition key={position.ply} position={position} theme={theme} mobile={mobile}
    number={index + 1} total={round.length} onExit={onExit}
    onNext={(found, clean) => {
      if (found) setSolved(n => n + 1);
      if (!clean) setRetry(items => [...items, position]);
      setIndex(n => n + 1);
    }} />;
}

function ReviewPosition({ position: p, theme, mobile, number, total, onExit, onNext }: Omit<Props, 'positions'> & {
  position: PlyRecord;
  number: number;
  total: number;
  onNext: (solved: boolean, clean: boolean) => void;
}) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [hint, setHint] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [reason, setReason] = useState('');
  const kind = classifyPlyRecord(p)?.label;
  const title = `Move ${p.move_number} · ${p.color === 'white' ? 'White' : 'Black'} to move`;

  // Only ask for an explanation after the choice is made. Reviews still work
  // offline using the move and continuations saved with the game.
  useEffect(() => {
    if (!answer) return;
    let stale = false;
    api.explainMove(p.fen, answer.uci, p.uci).then(result => {
      if (!stale) setReason(result.reasons?.[0] || result.headline);
    }).catch(() => {});
    return () => { stale = true; };
  }, [answer, p]);

  function play(from: string, to: string, promotion?: string, reveal = false) {
    if (answer) return false;
    const board = new Chess(p.fen);
    try {
      const move = board.move({ from, to, promotion: promotion || 'q' });
      const uci = move.from + move.to + (move.promotion || '');
      const line = p.sf_multipv?.find(item => item.move_uci === uci);
      const close = line && line.win_pct_stm >= p.sf_best_win - 1 && line.win_pct_stm > p.played_win;
      if (uci !== p.sf_best_uci && !board.isCheckmate() && (uci === p.uci || !close)) {
        setAttempts(n => n + 1);
        setFeedback(uci === p.uci ? `You played ${move.san} in the game. Try a different move.`
          : `Try another move instead of ${move.san}.`);
        soundEngine.playWrong();
        return false;
      }
      setAnswer({ fen: board.fen(), san: move.san, uci, revealed: reveal });
      if (reveal) soundEngine.playMove();
      else soundEngine.playGoodMove();
      return true;
    } catch {
      return false;
    }
  }

  const best = p.sf_best_uci;
  const line = p.sf_multipv?.find(item => item.move_uci === answer?.uci);
  const headline = answer
    ? `${answer.revealed ? 'Solution' : 'Well played'} · ${answer.san}`
    : title;
  const message = answer
    ? `You played ${p.san}. ${answer.uci === best ? 'Stockfish recommends' : 'Stockfish prefers'} ${p.sf_best_san}.`
    : feedback || (hint ? `Look at the piece on ${best.slice(0, 2)}.` : `You played ${p.san}. Can you find a stronger move?`);
  const board = (
    <ChessBoard fen={answer?.fen ?? p.fen} orientation={p.color} theme={theme} interactive={!answer}
      onMove={play} shakeKey={answer ? 0 : attempts}
      originHintSquare={hint && !answer ? best.slice(0, 2) : null}
      lastMove={answer ? [answer.uci.slice(0, 2), answer.uci.slice(2, 4)] : null}
      moveBadge={answer && !answer.revealed ? {
        square: answer.uci.slice(2, 4), kind: answer.uci === best ? 'best' : 'excellent',
        label: headline, san: answer.san, detail: message,
      } : null} />
  );
  const actions = answer ? (
    <button className={primary + ' w-full'} onClick={() => onNext(!answer.revealed, !answer.revealed && !hint && !attempts)}>
      {number === total ? 'Finish review' : 'Next mistake'}
    </button>
  ) : (
    <div className="grid grid-cols-2 gap-2">
      <button className={secondary} aria-pressed={hint} onClick={() => { setFeedback(''); setHint(true); }}>
        <Lightbulb size={16} />Hint
      </button>
      <button className={secondary} onClick={() => play(best.slice(0, 2), best.slice(2, 4), best[4], true)}>
        Show solution
      </button>
    </div>
  );
  const details = (
    <div className="px-3 py-2 space-y-3 text-sm leading-relaxed text-slate-300">
      {answer ? <>
        {reason && <p>{reason}</p>}
        <p>Estimated winning chances after each move</p>
        {[[p.san, p.played_win], [answer.san, line?.win_pct_stm ?? p.sf_best_win]].map(([san, win], i) => (
          <div key={san} className="flex gap-3 items-center font-mono">
            <span className="w-16">{san}</span>
            <span className="flex-1 h-2 rounded-full bg-white/10 overflow-hidden">
              <span className={'block h-full ' + (i ? 'bg-emerald-400' : 'bg-amber-400')} style={{width: win + '%'}} />
            </span>
            <span className="text-right w-16">{Number(win).toFixed(1)}%</span>
          </div>
        ))}
        {line?.pv_san && <p>One possible line · <span className="font-mono text-emerald-300">{line.pv_san}</span></p>}
      </> : <p>Replay your decision from the game. Check for threats, captures and checks before you move. A hint highlights the piece to move.</p>}
    </div>
  );
  if (mobile) return (
    <MobileSession title="Learn from your mistakes" progress={number} total={total} onExit={onExit}
      board={board} headline={headline} message={message} actions={actions}
      strip={
        <div className="flex items-center justify-center gap-3 text-sm">
          <span className="text-amber-300">{kind} · {p.san}</span>
          <span className="text-slate-400">{answer ? `Move ${p.move_number}` : hint ? 'Hint used' : attempts ? `Attempt ${attempts + 1}` : 'First try'}</span>
        </div>
      }
      detailsLabel={answer ? 'Compare moves' : 'How to practice'} details={details} />
  );

  return (
    <section className="mx-auto max-w-6xl px-5 py-4 space-y-4">
      <button className="text-sm inline-flex gap-2 items-center text-slate-300 hover:text-white" onClick={onExit}>
        <ArrowLeft size={16} />Back to analysis
      </button>
      <div className="grid grid-cols-[minmax(0,1.35fr)_minmax(320px,1fr)] gap-5 items-start">
        <div className="w-full max-w-[calc(100dvh-9rem)]">{board}</div>
        <div className="surface-1 rounded-2xl p-5 space-y-5">
          <div className="flex items-center justify-between text-sm font-semibold">
            <h2>Learn from your mistakes</h2><span className="tabular-nums text-emerald-300">{number} / {total}</span>
          </div>
          <div className="rounded-full bg-white/10 h-1.5 overflow-hidden">
            <div className="h-full bg-emerald-400" style={{width: 100 * number / total + '%'}} />
          </div>
          <div role="status" className="space-y-2">
            <span className="text-xs text-amber-300">{kind}{answer ? ' · Move ' + p.move_number : ''}</span>
            <h3 className="font-semibold text-xl">{headline}</h3>
            <p className={attempts && !answer ? 'text-amber-200' : 'text-slate-300'}>{message}</p>
          </div>
          {answer && <div className="rounded-xl surface-2">{details}</div>}
          {actions}
        </div>
      </div>
    </section>
  );
}
