import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { Flag, Handshake, RotateCw } from 'lucide-react';
import { play, PlayError, type Action, type ActiveGame, type Full, type Side, type State } from '../api/play';
import { ChessBoard } from '../components/ChessBoard';
import type { BoardTheme } from '../types/chess';
import { soundEngine } from '../utils/sound';

export function replay(initialFen: string, moves: string) {
  const board = new Chess(initialFen === 'startpos' ? undefined : initialFen);
  const history = [];
  for (const uci of moves.split(' ').filter(Boolean)) {
    const from = uci.slice(0, 2);
    let to = uci.slice(2, 4);
    // Board streams may encode castling as king-to-rook.
    if (board.get(from as Parameters<Chess['get']>[0])?.type === 'k' && /^e[18][ah][18]$/.test(uci)) {
      to = (to[0] === 'a' ? 'c' : 'g') + from[1];
    }
    history.push(board.move({ from, to, promotion: uci[4] }));
  }
  return { fen: board.fen(), turn: board.turn() === 'w' ? 'white' : 'black', history };
}

const ended = (state: State) => !['created', 'started'].includes(state.status);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function Clock({ time, running, stamp }: { time: number; running: boolean; stamp: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick(t => t + 1), 100);
    return () => clearInterval(timer);
  }, [running]);
  const ms = Math.max(0, time - (running ? Math.max(0, performance.now() - stamp) : 0));
  const seconds = ms < 10000 ? Math.floor(ms / 1000) : Math.ceil(ms / 1000);
  return <span className={'font-mono font-bold tabular-nums text-xl rounded-lg px-3 py-1 ' +
    (ms < 30000 ? 'bg-rose-500/15 text-rose-300' : running ? 'bg-emerald-400 text-slate-950' : 'surface-2')}>
    {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}{ms < 10000 && '.' + Math.floor(ms % 1000 / 100)}
  </span>;
}

interface Props {
  game: ActiveGame;
  theme: BoardTheme;
  onFinish: (id: string | null) => void;
}

export function LiveGame({ game: { username, gameId }, theme, onFinish }: Props) {
  const [full, setFull] = useState<Full>();
  const [snapshot, setSnapshot] = useState<{ state: State; stamp: number }>();
  const [online, setOnline] = useState(false);
  const [warning, setWarning] = useState('');
  const [pending, setPending] = useState('');
  const [flipped, setFlipped] = useState(false);
  const [gone, setGone] = useState(false);
  const [retry, reconnect] = useState(0);
  const [result, setResult] = useState('');
  const lastMoves = useRef<string | undefined>(undefined);
  const finishRef = useRef(onFinish);
  finishRef.current = onFinish;
  const state = snapshot?.state;
  const side: Side = full?.white.id?.toLowerCase() === username.toLowerCase() ? 'white' : 'black';
  const opponent = side === 'white' ? 'black' : 'white';
  const position = useMemo(() => {
    if (!full || !state) return;
    try { return replay(full.initialFen, state.moves); } catch { return; }
  }, [full, state]);
  const complete = !!state && ended(state);
  const myTurn = online && !complete && !pending && position?.turn === side;
  const offered = side === 'white' ? state?.bdraw : state?.wdraw;
  const myOffer = side === 'white' ? state?.wdraw : state?.bdraw;

  useEffect(() => {
    let disposed = false;
    let stream: AbortController | undefined;
    let interrupted = false;
    const wake = () => {
      if (!document.hidden && !disposed && !interrupted) stream?.abort();
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);

    async function alreadyClosed(err: unknown) {
      if (!(err instanceof PlayError) || err.status !== 409) return false;
      const link = await play.status().catch(() => null);
      if (!link || link.gameId === gameId) return false;
      if (!disposed) finishRef.current(null);
      return true;
    }

    async function run() {
      let failures = 0;
      while (!disposed) {
        stream = new AbortController();
        let terminal = false;
        let aborted = false;
        let delay = 1200;
        try {
          await play.watch(gameId, stream.signal, event => {
            if (disposed) return;
            if (event.type === 'opponentGone') { setGone(event.gone); return; }
            if (event.type === 'gameFull') {
              if (event.id !== gameId || ![event.white.id, event.black.id].some(id => id?.toLowerCase() === username.toLowerCase())) {
                throw new PlayError('This game belongs to a different Lichess account.', 403);
              }
              setFull(event);
              setGone(false);
            }
            const next = event.type === 'gameFull' ? event.state : event;
            if (lastMoves.current != null && next.moves !== lastMoves.current) soundEngine.playMove();
            if (next.moves !== lastMoves.current || event.type === 'gameFull') setPending('');
            lastMoves.current = next.moves;
            setSnapshot({ state: next, stamp: performance.now() });
            setWarning('');
            failures = 0;
            terminal = ended(next);
            aborted = ['aborted', 'noStart'].includes(next.status);
            setOnline(!terminal);
          });
        } catch (err) {
          if (await alreadyClosed(err) || disposed) return;
          if (err instanceof PlayError && err.status === 429) delay = 60000;
          if (err instanceof PlayError && [401, 403, 409].includes(err.status)) {
            setWarning(err.message);
            setOnline(false);
            return;
          }
        }
        if (disposed) return;
        setOnline(false);
        if (aborted) { setResult('Game aborted.'); return; }
        // A finished game may disappear before a disconnected app can resubscribe.
        if (terminal || ++failures >= 2) {
          interrupted = true;
          if (terminal) setResult('Saving game for review…');
          for (let attempt = 0; attempt < (terminal ? 4 : 1); attempt++) {
            try {
              const saved = await play.finish(gameId);
              if (disposed) return;
              if (!saved.id) { setResult('Game aborted.'); return; }
              setResult('Opening Game Studio…');
              await pause(1400);
              if (!disposed) finishRef.current(saved.id);
              return;
            } catch (err) {
              if (await alreadyClosed(err) || disposed) return;
              if (err instanceof PlayError && err.status === 429) { delay = 60000; break; }
              if (terminal) await pause(1200 * (attempt + 1));
              if (disposed) return;
            }
          }
          interrupted = false;
          if (terminal) {
            setResult('');
            setWarning('Could not import this result yet. Reconnect to try again.');
            return;
          }
        }
        setWarning(delay === 60000 ? 'Lichess rate limit. Retrying in one minute.' : 'Reconnecting to Lichess…');
        await pause(Math.max(delay, Math.min(15000, failures * 1800)));
      }
    }
    void run();
    return () => {
      disposed = true;
      stream?.abort();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [gameId, username, retry]);

  useEffect(() => {
    if (!pending || complete) return;
    const timeout = window.setTimeout(() => reconnect(r => r + 1), 7000);
    return () => window.clearTimeout(timeout);
  }, [pending, retry, complete]);

  async function send(action: Action, move?: string) {
    if (!online || pending || complete) return;
    if (action === 'resign' && !window.confirm('Resign this Lichess game?')) return;
    if (action === 'abort' && !window.confirm('Abort this game?')) return;
    if (action === 'draw/yes' && !window.confirm(offered ? 'Accept the draw?' : 'Offer a draw?')) return;
    setWarning('');
    setPending(action);
    try {
      await play.act(gameId, action, move);
      if (action !== 'move') setPending('');
    } catch (err) {
      setWarning(err instanceof Error ? err.message : 'Could not confirm your action.');
      setPending('');
      if (action === 'move') { setOnline(false); reconnect(r => r + 1); }
    }
  }

  const player = (color: Side) => {
    if (!full || !snapshot || !position) return null;
    const person = full[color];
    return <div className="px-2 py-1.5 flex gap-2 items-center">
      <span className={'w-3 h-3 rounded-sm border border-slate-500 ' + (color === 'white' ? 'bg-white' : 'bg-black')}/>
      <strong className="truncate text-sm">{person.name}</strong>
      <span className="text-sm text-slate-400">{person.rating}</span>
      <span className="flex-1"/>
      <Clock time={color === 'white' ? snapshot.state.wtime : snapshot.state.btime}
        stamp={snapshot.stamp} running={!complete && position.turn === color && position.history.length >= 2}/>
    </div>;
  };
  const last = position?.history.at(-1);
  const button = 'rounded-xl surface-2 px-3 py-2.5 text-sm font-medium inline-flex gap-2 items-center justify-center disabled:opacity-50';
  const status = !state ? 'Connecting…' : complete ? (state.winner
    ? (state.winner === side ? 'You won' : 'You lost') : ['aborted','noStart'].includes(state.status) ? 'Game aborted' : 'Draw')
    : !online ? 'Reconnecting…' : pending ? 'Confirming…' : myTurn ? 'Your move' : 'Opponent’s move';
  return <main className="max-w-5xl mx-auto p-2 sm:p-4">
    <div className="flex items-center justify-between px-2 py-1 text-xs text-slate-400">
      <span>LICHESS · {full ? (full.rated ? 'Rated' : 'Casual') + ' ' + full.speed : 'Live game'}</span>
      <a href={'https://lichess.org/' + gameId} target="_blank" rel="noreferrer" className="underline">Open on Lichess ↗</a>
    </div>
    <div className="grid sm:grid-cols-[minmax(0,1fr)_minmax(220px,30%)] gap-2 sm:gap-5 items-start">
      <div className="w-full max-w-[min(100%,calc(100dvh-15rem))] sm:max-w-[calc(100dvh-9rem)] mx-auto">
        {player(flipped ? side : opponent)}
        {position && <ChessBoard fen={position.fen} orientation={flipped ? opponent : side} theme={theme}
          interactive={!!myTurn} lastMove={last ? [last.from, last.to] : null}
          onMove={(from, to, promotion) => {
            if (!myTurn) return false;
            void send('move', from + to + (promotion || ''));
            return true;
          }}/>}
        {player(flipped ? opponent : side)}
      </div>
      <section className="surface-1 p-3 sm:p-4 rounded-2xl space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h1 role="status" className="font-semibold text-lg">{status}</h1>
          <button aria-label="Flip board" onClick={() => setFlipped(v => !v)} className="p-2"><RotateCw size={16}/></button>
        </div>
        {position && <div className="flex flex-wrap gap-x-2 gap-y-1 text-xs text-slate-400 font-mono max-h-36 overflow-auto"
          ref={el => { if (el) el.scrollTop = el.scrollHeight; }}>
          {position.history.map((m,i) => <span key={i}>{i % 2 === 0 ? Math.floor(i/2)+1 + '.' : ''}{m.san}</span>)}
        </div>}
        {full && !position && <p role="alert">Cannot display this position. Continue on Lichess.</p>}
        {gone && !complete && <p className="text-xs">Your opponent has disconnected.</p>}
        {warning && <p role="alert" className="text-amber-300 text-sm">{warning}</p>}
        {result && <p className="text-sm text-slate-300">{result}</p>}
        {result === 'Game aborted.' && <button className={button} onClick={() => onFinish(null)}>Back to Play</button>}
        {warning && !online && <div className="space-y-2">
          <button className={button} onClick={() => reconnect(r => r + 1)}>Reconnect</button>
          <button className="text-xs underline text-slate-400 block" onClick={async () => {
            if (!window.confirm('Disconnect Pavlov from Lichess? The game and clock continue on Lichess.')) return;
            try { await play.disconnect(); onFinish(null); } catch { setWarning('Could not disconnect. Please open Lichess.'); }
          }}>Disconnect account</button>
        </div>}
        {!complete && online && <>
          {offered && <p className="text-sm text-emerald-300">Your opponent offers a draw.</p>}
          <fieldset className="flex flex-wrap gap-2" disabled={!!pending}>
            <button className={button} disabled={!!myOffer} onClick={() => send('draw/yes')}><Handshake size={15}/>{offered ? 'Accept draw' : myOffer ? 'Draw offered' : 'Offer draw'}</button>
            {offered && <button className={button} onClick={() => send('draw/no')}>Decline</button>}
            {position && position.history.length < 2 && <button className={button} onClick={() => send('abort')}>Abort</button>}
            <button className={button + ' text-rose-300'} onClick={() => send('resign')}><Flag size={14}/>Resign</button>
          </fieldset>
          <p className="text-xs text-slate-400">Analysis unlocks after the game.</p>
        </>}
      </section>
    </div>
  </main>;
}
