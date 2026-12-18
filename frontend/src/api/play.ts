export type Link = { username: string | null; gameId: string | null };
export type ActiveGame = { username: string; gameId: string };
export type Side = 'white' | 'black';
export interface Player { name: string; id?: string; rating?: number }
export interface State {
  type: 'gameState'; moves: string; wtime: number; btime: number;
  wdraw?: boolean; bdraw?: boolean; status: string; winner?: Side;
}
export interface Full {
  type: 'gameFull'; id: string; rated: boolean; initialFen: string; speed: string;
  white: Player; black: Player; state: State;
}
export type GameEvent = Full | State | { type: 'opponentGone'; gone: boolean; claimWinInSeconds?: number };
export type Action = 'move' | 'abort' | 'resign' | 'draw/yes' | 'draw/no' | 'claim-victory';

export class PlayError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}

async function request(path: string, data?: object, signal?: AbortSignal) {
  const res = await fetch('/api/play/' + path, {
    method: data ? 'POST' : 'GET', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined,
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw new PlayError(typeof error.detail === 'string' ? error.detail : 'Could not reach Lichess.', res.status);
  }
  return res;
}

async function stream<T>(path: string, signal: AbortSignal, receive: (event: T) => void, data?: object) {
  const res = await request(path, data, signal);
  if (!res.body) throw new PlayError('Your browser could not open a live connection.');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      const lines = (rest + (value || '')).split('\n');
      rest = done ? '' : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const packet = JSON.parse(line);
        if (packet.error) throw new PlayError(packet.error, packet.status);
        receive(packet);
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export const play = {
  status: (): Promise<Link> => request('status').then(r => r.json()),
  connect: async () => { location.assign((await (await request('connect', {})).json()).url); },
  disconnect: () => request('disconnect', {}),
  resume: (): Promise<{ gameId: string | null }> => request('resume', {}).then(r => r.json()),
  match: (config: object, signal: AbortSignal, receive: (event: { gameId?: string; searching?: boolean }) => void) =>
    stream('match', signal, receive, config),
  watch: (id: string, signal: AbortSignal, receive: (event: GameEvent) => void) =>
    stream('game/' + id, signal, receive),
  act: (id: string, action: Action, move?: string) => request('game/' + id + '/action', { action, move }),
  finish: (id: string): Promise<{ id: string | null }> => request('game/' + id + '/finish', {}).then(r => r.json()),
};
