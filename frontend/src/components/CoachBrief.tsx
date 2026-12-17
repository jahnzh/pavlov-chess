import { useState } from 'react';
import { Layers } from 'lucide-react';
import type { BriefLink, GameDetail } from '../types/chess';
import { InfoTooltip } from './InfoTooltip';

interface Props {
  game: GameDetail;
  mobile: boolean;
  active: number;
  impact: boolean;
  jump: (index: number, impact: boolean) => void;
}

const percent = (n: number) => `${Number(n.toFixed(1))}%`;

// Free-form AI notes can mention hypothetical moves. Only link numbered moves
// whose side and notation match the actual game.
function inferLink(text: string, game: GameDetail): BriefLink | undefined {
  const moment = game.summary.piece_shap;
  const label = moment && `move ${moment.move_number}`;
  if (moment && label && text.includes(label) && moment.pieces.some(p => text.includes('on ' + p.square))) {
    return { kind: 'pieces', ply: moment.ply, label };
  }
  const match = /\b(\d+)(\.\.\.|…|\.)\s*(O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?[!?]*/.exec(text);
  if (!match) return;
  const ply = game.plies.find(p => p.move_number === Number(match[1]) &&
    p.color === (match[2] === '.' ? 'white' : 'black') && p.san.replace(/[+#]$/, '') === match[3]);
  if (ply) return { kind: 'standout', ply: ply.ply, label: match[0] };
}

function evidence(game: GameDetail, link: BriefLink) {
  const { summary, plies } = game;
  const p = plies[link.ply];
  if (link.kind === 'resignation') {
    const audit = summary.resignation_audit;
    if (!audit || audit.ply !== plies.length) return;
    return { title: 'Final position', body: `Stockfish recommends ${audit.best_san}. Estimated winning chances were ${percent(audit.sf_win)}.` };
  }
  if (!p || p.ply !== link.ply) return;
  if (link.kind === 'pieces') {
    const moment = summary.piece_shap;
    if (!moment?.pieces.length || moment.fen !== p.fen) return;
    const names: Record<string, string> = { p: 'Pawn', b: 'Bishop', n: 'Knight', r: 'Rook', q: 'Queen' };
    const pieces = moment.pieces.filter(x => Math.abs(x.dynamic_surplus_cp) >= 120)
      .sort((a, b) => b.dynamic_surplus_cp - a.dynamic_surplus_cp);
    const extremes = pieces.filter((_, i) => i === 0 || i === pieces.length - 1);
    const body = extremes.map(x => {
      const delta = x.dynamic_surplus_cp / 100;
      return `${names[x.piece.toLowerCase()]} on ${x.square} · ${(x.raw_impact_cp / 100).toFixed(2)} pawns (${delta > 0 ? '+' : ''}${delta.toFixed(2)} vs usual)`;
    });
    return { title: `Piece Impact · Before ${p.san}`, body: [...body, 'Green shows extra strength. Red shows less influence than usual.'].join('\n') };
  }
  const title = `${p.move_number}${p.color === 'white' ? '.' : '…'}${p.san} · ${p.color === 'white' ? 'White' : 'Black'}`;
  const drift = summary.drift_windows?.find(d => d.start_ply === link.ply);
  if (link.kind === 'drift' && drift) {
    return { title, body: `Winning chances fell from ${percent(drift.start_win)} to ${percent(drift.end_win)} over moves ${drift.start_move}–${drift.end_move}.\n${drift.moves.join(' · ')}` };
  }
  const details = [`Stockfish prefers ${p.sf_best_san} (${percent(p.sf_best_win)} winning chances).`];
  if (p.sf_best_uci === p.uci) details[0] = `Stockfish also chose ${p.san} (${percent(p.played_win)} winning chances).`;
  else details.push(`After ${p.san} · ${percent(p.played_win)}`);
  const human = p.maia_top?.[0];
  if (human) details.push(`Maia predicts ${human.san} (${percent(human.prob * 100)}).`);
  if (p.think_time != null) details.push(`Time spent · ${p.think_time.toFixed(1)}s`);
  if (link.kind === 'opening' && summary.repertoire_deviation) details.unshift(`Your repertoire · ${summary.repertoire_deviation.book_san}`);
  return { title, body: details.join('\n') };
}

export function CoachBrief({ game, mobile, active, impact, jump }: Props) {
  const [selected, setSelected] = useState('');
  const brief = game.summary.coach_brief;
  if (!brief) return <div className="surface-1 rounded-xl p-4">Click Analyze to review this game.</div>;

  function line(text: string, slot: string) {
    const link = brief?.links?.[slot] ?? inferLink(text, game);
    if (!link) return text;
    const data = evidence(game, link);
    const start = text.indexOf(link.label);
    if (!data || start < 0) return text;
    const pieces = link.kind === 'pieces';
    const index = link.ply + (link.kind === 'standout' ? 1 : 0);
    const current = index === active && pieces === impact;
    const button = (
      <button type="button" aria-current={current ? 'step' : undefined}
        aria-label={`${text} ${pieces ? 'Show Piece Impact' : 'View on board'}. ${data.body}`}
        onClick={() => { setSelected(slot); jump(index, pieces); }}
        className="text-left cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-emerald-400 group">
        {text.slice(0, start)}
        <span className={`font-semibold underline underline-offset-4 decoration-dotted group-hover:decoration-solid ${pieces ? 'text-violet-300' : 'text-emerald-300'} ${current ? 'bg-white/10 rounded' : ''}`}>
          {link.label}
        </span>
        {text.slice(start + link.label.length)}
        {pieces && <span className="inline-flex items-center gap-1 ml-1.5 text-[11px] font-semibold text-violet-300"><Layers size={12} />Piece Impact</span>}
      </button>
    );
    if (!mobile) return <InfoTooltip hoverOnly title={data.title} body={data.body} maxWidth={310}>{button}</InfoTooltip>;
    return <>{button}{current && selected === slot && (
      <span role="status" className="mt-1 block whitespace-pre-line rounded-lg surface-2 px-3 py-2 text-xs font-normal leading-relaxed text-slate-300">
        {data.body}
      </span>
    )}</>;
  }

  const sections = brief.strengths?.length || brief.improvements?.length
    ? ['strengths', 'improvements'] as const : ['takeaways'] as const;
  return (
    <div className="surface-1 rounded-xl p-4 sm:p-5 space-y-3">
      <div className="text-[15px] font-semibold text-white leading-snug">{line(brief.headline, 'headline')}</div>
      <ul className="space-y-2 text-[13.5px] leading-relaxed">
        {sections.map(section => brief[section]?.map((text, i) => (
          <li key={section + i} className="flex gap-2.5 text-slate-200">
            <span aria-hidden className={section === 'strengths' ? 'text-emerald-400' : 'text-amber-400'}>{section === 'strengths' ? '+' : '→'}</span>
            <span>{line(text, section + '.' + i)}</span>
          </li>
        )))}
      </ul>
    </div>
  );
}
