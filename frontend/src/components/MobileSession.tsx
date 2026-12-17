import { BoardExtrasTarget } from './BoardExtras';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal, ChevronUp, Maximize2, Minimize2, X } from 'lucide-react';
import './MobileSession.css';

export function useMobileSession() {
  const [query] = useState(() => matchMedia('(width < 64rem)'));
  const [mobile, setMobile] = useState(query.matches);
  useEffect(() => {
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return mobile;
}

interface SessionProps {
  title: string;
  evaluation?: boolean;
  progress: number;
  total: number;
  onExit: () => void;
  board: ReactNode;
  strip: ReactNode;
  headline: ReactNode;
  message: ReactNode;
  actions: ReactNode;
  details: ReactNode;
  tools?: ReactNode;
  detailsLabel: string;
  onDetails?: () => void;
  revealBoardTick?: number;
}

export function MobileSession(props: SessionProps) {
  const [showTools, setShowTools] = useState(false);
  const [extras, setExtras] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<'closed' | 'open' | 'expanded'>('closed');
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const open = panel !== 'closed';
  useEffect(() => {
    if (props.revealBoardTick) setPanel(current => current === 'expanded' ? 'open' : current);
  }, [props.revealBoardTick]);
  useEffect(() => {
    const root = document.getElementById('root')!;
    const previous = document.activeElement;
    root.inert = true;
    return () => {
      root.inert = false;
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const focus = open ? close : showTools ? toolsTrigger : trigger;
    focus.current?.focus({ preventScroll: true });
  }, [open, showTools]);

  return createPortal(
    <section className="mobile-session" aria-label={props.title}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          if (open) setPanel('closed');
          else props.onExit();
        }
      }}>
      <div className="session-grid" data-review={props.evaluation}>
        <header className="flex items-center gap-3 px-2" inert={panel === 'expanded'}>
          <button aria-label="Exit session" onClick={props.onExit}><X size={20} /></button>
          <strong className="text-sm">{props.title}</strong>
          <div className="flex-1 rounded-full h-1 bg-current/10 overflow-hidden">
            <div className="h-full bg-emerald-400 rounded-full transition-[width]"
              style={{ width: (100 * props.progress / (props.total || 1)) + '%' }} />
          </div>
          <span className="pr-2 text-xs tabular-nums font-medium">{props.progress} / {props.total}</span>
          {props.tools && (
            <button ref={toolsTrigger} aria-label="Game tools" aria-expanded={open && showTools}
              onClick={() => {
                setShowTools(true);
                setPanel(open && showTools ? 'closed' : 'open');
              }}>
              <SlidersHorizontal size={18} />
            </button>
          )}
        </header>
        <div className={props.evaluation ? "session-board review" : "session-board"} inert={panel === 'expanded'}>
          <BoardExtrasTarget.Provider value={extras}>{props.board}</BoardExtrasTarget.Provider>
        </div>
        <div className="session-controls" inert={open}>
          {props.evaluation && props.strip}
          <button ref={trigger} className="session-summary" aria-expanded={open}
            onClick={() => { setShowTools(false); setPanel('open'); props.onDetails?.(); }}>
            <span aria-live="polite" className="block min-w-0">
              <strong className="block truncate text-base">{props.headline}</strong>
              <span className="session-message">{props.message}</span>
            </span>
            <span className="session-link">{props.detailsLabel} <ChevronUp size={16} /></span>
          </button>
          {!props.evaluation && props.strip}
          <div className="session-actions">{props.actions}</div>
        </div>
        <aside hidden={!open} className="session-panel" data-expanded={panel === 'expanded'}>
          <div className="flex items-center gap-2 px-2 border-b border-[var(--hairline)]">
            <strong className="pl-2 flex-1 text-sm">{showTools ? 'Game tools' : props.detailsLabel}</strong>
            <button aria-label={panel === 'expanded' ? 'Show board' : 'Expand panel'}
              onClick={() => setPanel(panel === 'expanded' ? 'open' : 'expanded')}>
              {panel === 'expanded' ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}
            </button>
            <button ref={close} aria-label="Close panel" onClick={() => setPanel('closed')}><X size={20} /></button>
          </div>
          <div hidden={showTools} className="overflow-y-auto overscroll-contain py-3 space-y-3">
            {props.details}
            {!props.tools && <div ref={setExtras} className="space-y-2 px-3 empty:hidden" />}
          </div>
          {props.tools && (
            <div hidden={!showTools} className="overflow-y-auto overscroll-contain py-3 space-y-3">
              {props.tools}
              <div ref={setExtras} className="space-y-2 px-3 empty:hidden" />
            </div>
          )}
        </aside>
      </div>
    </section>, document.body
  );
}

export function MoveStrip({ moves, active, select, numbered = true }: {
  numbered?: boolean;
  moves: string[]; active: number; select: (index: number) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = strip.current!;
    const current = row.children[active] as HTMLElement | undefined;
    if (current) row.scrollLeft = current.offsetLeft - (row.clientWidth - current.clientWidth) / 2;
  }, [active, numbered]);
  return (
    <div ref={strip} className="session-moves">
      {moves.map((move, i) => (
        <button key={i} aria-current={i === active ? 'step' : undefined} onClick={() => select(i)}>
          {numbered && i % 2 === 1 && <span className="opacity-60 mr-1">{(i + 1) / 2}.</span>}{move}
        </button>
      ))}
    </div>
  );
}
