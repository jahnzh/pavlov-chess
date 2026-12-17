import React, { useEffect, useState } from 'react';
import { Bug, CheckCircle2, Lightbulb, Loader2, MessageSquarePlus, Send, Sparkles, X } from 'lucide-react';
import { api } from '../api/client';

interface FeedbackModalProps {
  open: boolean;
  onClose: () => void;
  activeTab: string;
  selectedGameId?: string | null;
}

const CATEGORIES: Array<{
  id: 'bug' | 'ui' | 'analysis' | 'idea';
  label: string;
  icon: React.ReactNode;
}> = [
  { id: 'bug', label: 'Bug / Broken', icon: <Bug className="w-3.5 h-3.5" /> },
  { id: 'ui', label: 'UI / Layout', icon: <MessageSquarePlus className="w-3.5 h-3.5" /> },
  { id: 'analysis', label: 'Coach / Analysis', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'idea', label: 'Feature Idea', icon: <Lightbulb className="w-3.5 h-3.5" /> },
];

export const FeedbackModal: React.FC<FeedbackModalProps> = ({
  open,
  onClose,
  activeTab,
  selectedGameId,
}) => {
  const [category, setCategory] = useState<'bug' | 'ui' | 'analysis' | 'idea'>('bug');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setSubmitted(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = message.trim();
    if (trimmed.length < 3) {
      setError('Please write a short note about what went wrong or what could be better.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api.submitFeedback({
        category,
        message: trimmed,
        page: activeTab,
        context: {
          url: window.location.pathname + window.location.search,
          game_id: selectedGameId || undefined,
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          user_agent: navigator.userAgent.slice(0, 180),
        },
      });
      setSubmitted(true);
      setMessage('');
      window.setTimeout(() => {
        onClose();
      }, 1100);
    } catch (err: any) {
      setError(err?.message || 'Could not send feedback right now.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Send Feedback or Report Issue"
        className="w-full max-w-md rounded-2xl bg-[#141822] border border-white/12 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/30 flex items-center justify-center text-amber-300">
              <MessageSquarePlus className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-white">Send Feedback / Report Issue</div>
              <div className="text-[11px] text-slate-400">
                Page context (<span className="font-mono text-slate-300">{activeTab}</span>
                {selectedGameId && activeTab === 'analyzer' ? ` · game` : ''}) is attached automatically
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {submitted ? (
          <div className="p-6 text-center space-y-2">
            <CheckCircle2 className="w-9 h-9 text-emerald-400 mx-auto" />
            <div className="text-sm font-semibold text-white">Thanks — feedback received!</div>
            <div className="text-xs text-slate-400">Your report has been saved for review.</div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-4 space-y-3">
            <div className="grid grid-cols-2 gap-1.5">
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategory(c.id)}
                  className={`px-2.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition cursor-pointer ${
                    category === c.id
                      ? 'bg-amber-500/15 border-amber-400/45 text-amber-200'
                      : 'bg-slate-900/70 border-white/[0.07] text-slate-300 hover:bg-white/[0.05]'
                  }`}
                >
                  {c.icon}
                  {c.label}
                </button>
              ))}
            </div>

            <textarea
              rows={4}
              autoFocus
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="What went wrong, what looked off, or what would make this better?"
              className="w-full rounded-xl bg-slate-950/90 border border-slate-700 focus:border-amber-400 focus:outline-none px-3 py-2.5 text-xs text-white placeholder:text-slate-500 resize-y"
            />

            {error && (
              <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !message.trim()}
                className="px-3.5 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 disabled:opacity-45 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Submit Feedback
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
