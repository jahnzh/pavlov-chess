import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// In a mobile session, player strips and legends share the scrollable details panel.
export const BoardExtrasTarget = createContext<HTMLElement | null | undefined>(undefined);

export function BoardExtras({ children }: { children: ReactNode }) {
  const target = useContext(BoardExtrasTarget);
  if (target === undefined) return children;
  return target && createPortal(children, target);
}
