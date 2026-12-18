import { useEffect, useRef, useState } from 'react';
import { BookOpen, Bot, Check, ChevronRight, Clock3, Globe2, Loader2, Puzzle, Users } from 'lucide-react';
import { play, type ActiveGame, type Link } from '../api/play';

const clocks = ['10+0', '10+5', '15+10', '30+0', '30+20'];
const feedback: Record<string, string> = {
  cancelled: 'Lichess connection cancelled.',
  expired: 'The sign-in link expired. Please connect again.',
  failed: 'Lichess could not connect. Try signing in again.',
  'human-only': 'Use a human Lichess account for online play.',
};

interface Props {
  onGame: (game: ActiveGame) => void;
  practice: (mode: 'bots' | 'repertoire' | 'puzzles') => void;
}

export function PlayPage({ onGame, practice }: Props) {
  const [link, setLink] = useState<Link>();
  const [friend, setFriend] = useState(false);
  const [name, setName] = useState('');
  const [clock, setClock] = useState('10+0');
  const [rated, setRated] = useState(false);
  const [color, setColor] = useState('random');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(() => feedback[location.hash.split('/')[1]] || '');
  const search = useRef<AbortController | null>(null);
  const [settings, setSettings] = useState(false);

  useEffect(() => {
    let stale = false;
    if (location.hash.startsWith('#play/')) history.replaceState(null, '', '#play');
    play.status().then(account => {
      if (stale) return;
      setLink(account);
      if (account.username && account.gameId) onGame({ username: account.username, gameId: account.gameId });
    }).catch(() => { if (!stale) setError('Cannot load your Lichess connection. Refresh to retry.'); });
    return () => { stale = true; search.current?.abort(); };
  }, []);

  async function start(resumeOnly = false) {
    if (search.current || !link) return;
    setError('');
    const control = new AbortController();
    search.current = control;
    setBusy('Connecting…');
    const username = link.username;
    let started = false;
    function join(id: string) {
      if (!control.signal.aborted && username) {
        started = true;
        onGame({ username, gameId: id });
      }
    }
    try {
      if (!username) return await play.connect();
      const current = await play.resume();
      if (control.signal.aborted) return;
      if (current.gameId) return join(current.gameId);
      if (resumeOnly) { setError('No compatible game in progress.'); return; }
      setBusy(friend ? 'Waiting for ' + name.trim() + '…' : 'Finding an opponent…');
      await play.match({ clock, rated, color, opponent: friend ? name.trim() : '' }, control.signal, packet => {
        if (packet.gameId) join(packet.gameId);
      });
      if (!started && !control.signal.aborted) setError('Search ended. Check for an ongoing game.');
    } catch (err) {
      if (!control.signal.aborted) setError(err instanceof Error ? err.message : 'Connection interrupted.');
    } finally {
      if (search.current === control) {
        search.current = null;
        setBusy('');
      }
    }
  }

  async function disconnect() {
    if (!window.confirm('Disconnect ' + link?.username + ' from online play? Your synced games will stay here.')) return;
    setBusy('Disconnecting…');
    try {
      await play.disconnect();
      setLink({ username: null, gameId: null });
      setError('');
    } catch { setError('Could not revoke access. Please retry.'); }
    finally { setBusy(''); }
  }

  const chip = (active: boolean) => 'rounded-xl px-3 py-2.5 text-sm font-medium border transition ' +
    (active ? 'bg-emerald-400/10 border-emerald-400/50 text-emerald-300' : 'surface-2 border-transparent text-slate-400 hover:text-slate-200');

  return <div className="max-w-4xl mx-auto px-3 sm:px-5 pt-4 pb-8 space-y-5">
    <header className="flex items-center justify-between gap-3">
      <h1 className="text-2xl font-bold">Play</h1>
      {link?.username && <div className="flex items-center gap-2 text-xs">
        <Check size={14} className="text-emerald-400"/><span>{link.username}</span>
        <button disabled={!!busy} className="text-slate-400 underline underline-offset-4" onClick={disconnect}>Disconnect</button>
      </div>}
    </header>
    <div className="grid lg:grid-cols-[1.45fr_1fr] gap-4 items-start">
      <section className="surface-1 rounded-3xl p-4 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Play online</h2>
          <a href="https://lichess.org" target="_blank" rel="noreferrer" className="text-xs text-slate-400">Powered by Lichess ↗</a>
        </div>
        <fieldset disabled={!!busy} className="space-y-4 disabled:opacity-60">
          <div className="grid grid-cols-2 gap-2">
            {['Anyone', 'Friend'].map((label, i) => <button key={label} aria-pressed={friend === !!i}
              onClick={() => { setFriend(!!i); setError(''); if (!i && !clocks.includes(clock)) setClock('10+0'); }}
              className={chip(friend === !!i) + ' flex gap-2 items-center justify-center'}>
              {i ? <Users size={17}/> : <Globe2 size={17}/>}{label}
            </button>)}
          </div>
          {friend && <input className="w-full surface-2 rounded-xl px-4 py-3 text-sm" aria-label="Lichess username"
            placeholder="Friend’s Lichess username" value={name} maxLength={30} autoCapitalize="none" autoCorrect="off"
            onChange={e => setName(e.target.value)}/>}
          <div className="flex justify-between items-center gap-2 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5"><Clock3 size={14}/>Time control</span>
            <span>{clock.replace('+', ' min + ')} sec</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(friend ? ['3+2','5+0','5+3', ...clocks] : clocks).map(t =>
              <button className={chip(clock === t) + ' tabular-nums'} key={t} aria-pressed={clock === t} onClick={() => setClock(t)}>{t}</button>)}
          </div>
          <div className="flex gap-2 items-center">
            {['Casual','Rated'].map((text, i) => <button key={text} aria-pressed={rated === !!i} className={chip(rated === !!i)}
              onClick={() => setRated(!!i)}>{text}</button>)}
            <button className="ml-auto text-xs text-slate-400 capitalize" aria-expanded={settings} onClick={() => setSettings(!settings)}>Color · {color} ▾</button>
          </div>
          {settings && <div className="grid grid-cols-3 gap-2">{['random','white','black'].map(c =>
            <button key={c} className={chip(color === c) + ' capitalize'} aria-pressed={color === c} onClick={() => setColor(c)}>{c}</button>)}</div>}
        </fieldset>
        {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
        {busy ? <div className="flex items-center justify-center gap-2 text-sm" role="status">
          <Loader2 className="animate-spin" size={16}/>{busy}
          {search.current && link?.username && <button className={chip(false)} onClick={() => search.current?.abort()}>Cancel</button>}
        </div> : <>
          <button disabled={!link || (!!link.username && friend && !/^[\w-]{2,30}$/.test(name.trim()))}
            className="w-full bg-emerald-400 text-slate-950 font-semibold py-3.5 rounded-xl hover:bg-emerald-300 disabled:opacity-50"
            onClick={() => start()}>{!link ? 'Checking connection…' : !link.username ? 'Connect Lichess' : friend ? 'Send challenge' : 'Find a game'}</button>
          {link?.username && <button className="block w-full text-sm text-emerald-300" onClick={() => start(true)}>Resume a game</button>}
        </>}
        <p className="text-xs leading-relaxed text-slate-400">{link?.username ? 'Coaching stays off during play. Your game opens in Game Studio once it’s over.' : 'Authorize play on Lichess. A username used for game sync does not grant permission to play.'}</p>
      </section>
      <section className="grid gap-3">
        {([
          ['bots', 'Bots', 'Spar with Maia or Stockfish', Bot, 'text-sky-300 bg-sky-500/10'],
          ['repertoire', 'Repertoire', 'Play your opening lines', BookOpen, 'text-violet-300 bg-violet-500/10'],
          ['puzzles', 'Puzzles', 'Practice positions from your games', Puzzle, 'text-amber-300 bg-amber-500/10'],
        ] as const).map(([mode,label,sub,Icon,tint]) => <button key={mode} disabled={!!busy} onClick={() => practice(mode)}
          className="surface-1 rounded-2xl p-4 sm:p-5 flex items-center gap-3 text-left hover:bg-white/5">
          <span className={'p-3 rounded-2xl ' + tint}><Icon size={24}/></span>
          <span className="flex-1"><strong>{label}</strong><span className="block text-xs text-slate-400 mt-1">{sub}</span></span>
          <ChevronRight size={16} className="text-slate-500"/>
        </button>)}
      </section>
    </div>
  </div>;
}
