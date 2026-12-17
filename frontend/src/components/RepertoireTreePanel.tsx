import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileUp,
  GitBranch,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Swords,
  Trash2,
  Zap,
} from 'lucide-react';
import { Chess } from 'chess.js';
import { api, type RepertoireCoverageRes, type RepertoireTreeNode, type RepertoireTreeRes } from '../api/client';
import { ChessBoard } from './ChessBoard';
import type { BoardTheme } from '../types/chess';
import { soundEngine } from '../utils/sound';

interface RepertoireTreePanelProps {
  boardTheme: BoardTheme;
  onNavigateTrainer?: (repId?: string) => void;
  onSparRepertoire?: (repId: string, color: 'white' | 'black', name: string) => void;
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const RepertoireTreePanel: React.FC<RepertoireTreePanelProps> = ({
  boardTheme,
  onNavigateTrainer,
  onSparRepertoire,
}) => {
  const [repertoires, setRepertoires] = useState<Array<Record<string, any>>>([]);
  const [selectedRepId, setSelectedRepId] = useState<string>('');
  const [treeData, setTreeData] = useState<RepertoireTreeRes | null>(null);
  const [loadingTree, setLoadingTree] = useState<boolean>(false);

  // Selected node & board sandbox state
  const [selectedNode, setSelectedNode] = useState<RepertoireTreeNode | null>(null);
  const [boardFen, setBoardFen] = useState<string>(START_FEN);
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [pendingAdd, setPendingAdd] = useState<{
    parentFen: string;
    setupMoves: string[];
    uci: string;
    san: string;
    note: string;
  } | null>(null);

  // Collapse state for tree nodes
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  // Create repertoire & PGN import modals
  const [showNewForm, setShowNewForm] = useState<boolean>(false);
  const [newName, setNewName] = useState<string>('');
  const [newColor, setNewColor] = useState<'white' | 'black'>('white');
  const [newPgn, setNewPgn] = useState<string>('');

  const [showImportPgn, setShowImportPgn] = useState<boolean>(false);
  const [importPgnText, setImportPgnText] = useState<string>('');
  const [importing, setImporting] = useState<boolean>(false);
  const pgnFileRef = useRef<HTMLInputElement | null>(null);

  // Coverage state
  const [covSource, setCovSource] = useState<'personal' | 'lichess' | 'masters'>('personal');
  const [covMinFreq, setCovMinFreq] = useState<number>(0.08);
  const [coverage, setCoverage] = useState<RepertoireCoverageRes | null>(null);
  const [covLoading, setCovLoading] = useState<boolean>(false);
  const [patchingKey, setPatchingKey] = useState<string>('');
  const [toast, setToast] = useState<string>('');

  const loadRepertoires = useCallback(async (preferId?: string) => {
    try {
      const res = await api.listRepertoires();
      const list = res.repertoires || [];
      setRepertoires(list);
      setSelectedRepId((prev) => {
        if (preferId && list.some((r) => r.id === preferId)) return preferId;
        if (prev && list.some((r) => r.id === prev)) return prev;
        return list[0]?.id || '';
      });
    } catch {
      // ignore
    }
  }, []);

  const loadTree = useCallback(async (repId: string) => {
    if (!repId) {
      setTreeData(null);
      return;
    }
    setLoadingTree(true);
    setPendingAdd(null);
    setCoverage(null);
    try {
      const res = await api.getRepertoireTree(repId);
      setTreeData(res);
      setSelectedNode(res.tree);
      setBoardFen(res.tree.fen);
      setLastMove(null);
    } catch {
      setTreeData(null);
    } finally {
      setLoadingTree(false);
    }
  }, []);

  useEffect(() => {
    loadRepertoires();
  }, [loadRepertoires]);

  useEffect(() => {
    if (selectedRepId) loadTree(selectedRepId);
  }, [selectedRepId, loadTree]);

  const repColor: 'white' | 'black' = treeData?.repertoire?.color === 'black' ? 'black' : 'white';

  const handleSelectNode = (node: RepertoireTreeNode) => {
    setSelectedNode(node);
    setBoardFen(node.fen);
    setPendingAdd(null);
    if (node.uci && node.uci.length >= 4) {
      setLastMove([node.uci.slice(0, 2), node.uci.slice(2, 4)]);
    } else {
      setLastMove(null);
    }
  };

  const [extraMoves, setExtraMoves] = useState<string[]>([]);

  const handleBoardMove = (from: string, to: string, promotion?: string): boolean => {
    const baseNode = selectedNode || treeData?.tree;
    if (!baseNode || !selectedRepId) return false;
    const c = new Chess(boardFen);
    let mv: any = null;
    try {
      mv = c.move({ from, to, promotion: promotion || 'q' });
    } catch {
      return false;
    }
    if (!mv) return false;
    const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
    soundEngine.playMove();

    // If this move already exists as a child of selectedNode, just step into it!
    const existingChild = baseNode.children?.find((ch) => ch.uci === uci);
    if (existingChild && boardFen === baseNode.fen) {
      setExtraMoves([]);
      handleSelectNode(existingChild);
      return true;
    }

    const moverColor = mv.color === 'w' ? 'white' : 'black';
    const prevFen = boardFen;
    const nextExtra = prevFen === baseNode.fen ? [uci] : [...extraMoves, uci];
    setExtraMoves(nextExtra);
    setBoardFen(c.fen());
    setLastMove([mv.from, mv.to]);

    if (moverColor === repColor) {
      const setupBeforeMove = [...(baseNode.setup_moves || []), ...nextExtra.slice(0, -1)];
      setPendingAdd({
        parentFen: prevFen,
        setupMoves: setupBeforeMove,
        uci,
        san: mv.san,
        note: '',
      });
    } else {
      setPendingAdd(null);
    }
    return true;
  };

  const handleSavePendingMove = async () => {
    if (!pendingAdd || !selectedRepId) return;
    try {
      await api.addCardToRepertoire(selectedRepId, {
        fen: pendingAdd.parentFen,
        solution_uci: pendingAdd.uci,
        setup_moves: pendingAdd.setupMoves,
        plan_note: pendingAdd.note,
      });
      setToast(`Added ${pendingAdd.san} to repertoire tree!`);
      setPendingAdd(null);
      await loadTree(selectedRepId);
      await loadRepertoires(selectedRepId);
    } catch (e: any) {
      setToast(`Could not add move: ${e?.message || 'error'}`);
    }
  };

  const handleDeleteCard = async (cardId: string) => {
    if (!selectedRepId) return;
    try {
      await api.deleteCard(cardId);
      setToast('Removed card from repertoire');
      await loadTree(selectedRepId);
      await loadRepertoires(selectedRepId);
    } catch {
      // ignore
    }
  };

  const handleCreateRepertoire = async () => {
    if (!newName.trim()) return;
    setImporting(true);
    try {
      const res = await api.createRepertoire({
        name: newName.trim(),
        color: newColor,
        pgn: newPgn,
      });
      setShowNewForm(false);
      setNewName('');
      setNewPgn('');
      setToast(`Created "${res.name}" (${res.cards_created} cards)`);
      await loadRepertoires(res.id);
    } catch (e: any) {
      setToast(`Create failed: ${e?.message || 'error'}`);
    } finally {
      setImporting(false);
    }
  };

  const handleImportPgn = async () => {
    if (!selectedRepId || !importPgnText.trim()) return;
    setImporting(true);
    try {
      const res = await api.importRepertoirePgn(selectedRepId, importPgnText);
      setShowImportPgn(false);
      setImportPgnText('');
      setToast(`Imported ${res.chapters} chapter(s): +${res.added} new, ${res.updated} updated (${res.total_cards} total).`);
      await loadTree(selectedRepId);
      await loadRepertoires(selectedRepId);
    } catch (e: any) {
      setToast(`PGN import failed: ${e?.message || 'error'}`);
    } finally {
      setImporting(false);
    }
  };

  const handlePgnFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImportPgnText(String(reader.result || ''));
    };
    reader.readAsText(f);
    e.target.value = '';
  };

  const handleExportPgn = async () => {
    if (!selectedRepId) return;
    try {
      const res = await api.exportRepertoirePgn(selectedRepId);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.pgn);
        setToast('Copied branching repertoire PGN to clipboard!');
      } else {
        const blob = new Blob([res.pgn], { type: 'application/x-chess-pgn' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(treeData?.repertoire?.name || 'repertoire').replace(/\s+/g, '_')}.pgn`;
        a.click();
        URL.revokeObjectURL(url);
        setToast('Downloaded branching repertoire PGN!');
      }
    } catch {
      setToast('Export failed');
    }
  };

  const handleScanCoverage = async () => {
    if (!selectedRepId) return;
    setCovLoading(true);
    try {
      const res = await api.analyzeRepertoireCoverage(selectedRepId, {
        source: covSource,
        min_freq: covMinFreq,
        max_depth: 10,
      });
      setCoverage(res);
    } catch (e: any) {
      setToast(`Coverage scan failed: ${e?.message || 'error'}`);
    } finally {
      setCovLoading(false);
    }
  };

  const handlePatchGap = async (gap: RepertoireCoverageRes['gaps'][number]) => {
    if (!selectedRepId || !gap.suggested_reply_uci) return;
    setPatchingKey(gap.after_fen_key);
    try {
      await api.addCardToRepertoire(selectedRepId, {
        fen: gap.after_fen,
        solution_uci: gap.suggested_reply_uci,
        setup_moves: gap.setup_moves,
        plan_note: `Auto-patched response to ${gap.opp_move_san} (${gap.opp_freq_pct}% opponent frequency).`,
      });
      setToast(`Patched ${gap.opp_move_san} with ${gap.suggested_reply_san}!`);
      await loadTree(selectedRepId);
      await loadRepertoires(selectedRepId);
      setCoverage((prev) =>
        prev
          ? {
              ...prev,
              gaps: prev.gaps.filter((g) => g.after_fen_key !== gap.after_fen_key),
              gaps_count: Math.max(0, prev.gaps_count - 1),
            }
          : prev
      );
    } catch (e: any) {
      setToast(`Patch failed: ${e?.message || 'error'}`);
    } finally {
      setPatchingKey('');
    }
  };

  const nodeDotColor = (node: RepertoireTreeNode) => {
    if (!node.is_my_move) return 'bg-zinc-600';
    if (!node.card) return 'bg-zinc-500';
    if (node.card.is_mastered) return 'bg-emerald-400';
    if (node.card.is_due) return 'bg-amber-400';
    return 'bg-sky-400';
  };

  const renderTreeNode = (node: RepertoireTreeNode, depth: number): React.ReactNode => {
    const isSel = selectedNode?.id === node.id;
    const hasKids = node.children && node.children.length > 0;
    const isCollapsed = Boolean(collapsed[node.id]);

    return (
      <div key={node.id}>
        <div
          style={{ paddingLeft: `${Math.min(depth, 10) * 14 + 6}px` }}
          className={`flex items-center gap-1.5 py-1 pr-2 rounded-lg text-xs cursor-pointer transition ${
            isSel ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/30' : 'hover:bg-zinc-800/70 text-zinc-300'
          }`}
          onClick={() => handleSelectNode(node)}
        >
          {hasKids ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setCollapsed((prev) => ({ ...prev, [node.id]: !prev[node.id] }));
              }}
              className="p-0.5 text-zinc-500 hover:text-zinc-200"
            >
              {isCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          ) : (
            <span className="w-4 inline-block" />
          )}
          <span className={`w-2 h-2 rounded-full shrink-0 ${nodeDotColor(node)}`} />
          <span className="font-mono font-semibold">
            {node.color === 'white' ? `${node.move_number}.` : `${node.move_number}...`}
            {node.san}
          </span>
          {node.card && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900/90 text-zinc-400 border border-zinc-800">
              {node.card.is_mastered ? 'Mastered' : node.card.is_due ? 'Due' : `${node.card.stability}d`}
            </span>
          )}
          {node.card?.plan_note && (
            <span className="text-[11px] text-zinc-500 truncate flex-1 ml-1">{node.card.plan_note}</span>
          )}
        </div>
        {hasKids && !isCollapsed && (
          <div>{node.children.map((ch) => renderTreeNode(ch, depth + 1))}</div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top Repertoire Toolbar */}
      <div className="p-3.5 rounded-2xl bg-zinc-900/70 border border-zinc-800 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <GitBranch className="w-4 h-4 text-emerald-400" />
          <select
            value={selectedRepId}
            onChange={(e) => setSelectedRepId(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 font-medium"
          >
            {repertoires.length === 0 ? (
              <option value="">No repertoires yet</option>
            ) : (
              repertoires.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.color} · {r.card_count} cards · {r.mastery_pct}% mastered)
                </option>
              ))
            )}
          </select>
          <button
            onClick={() => setShowNewForm((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> New
          </button>
        </div>

        {selectedRepId && treeData && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => setShowImportPgn((v) => !v)}
              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium flex items-center gap-1.5"
            >
              <FileUp className="w-3.5 h-3.5 text-indigo-300" /> Import PGN Study
            </button>
            <button
              onClick={handleExportPgn}
              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium flex items-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" /> Export PGN
            </button>
            {onSparRepertoire && (
              <button
                onClick={() => onSparRepertoire(selectedRepId, repColor, treeData.repertoire.name)}
                className="px-2.5 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-indigo-200 text-xs font-medium flex items-center gap-1.5"
              >
                <Swords className="w-3.5 h-3.5" /> Spar vs. Maia
              </button>
            )}
            {onNavigateTrainer && (
              <button
                onClick={() => onNavigateTrainer(selectedRepId)}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5" /> Drill ({treeData.stats.due_count} due)
              </button>
            )}
          </div>
        )}
      </div>

      {toast && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs flex items-center justify-between">
          <span>{toast}</span>
          <button onClick={() => setToast('')} className="text-zinc-400 hover:text-zinc-200">
            Dismiss
          </button>
        </div>
      )}

      {/* New Repertoire Form */}
      {showNewForm && (
        <div className="p-4 rounded-2xl bg-zinc-900 border border-zinc-700 space-y-3">
          <div className="text-xs font-semibold text-zinc-200">Create New Repertoire</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              placeholder="Name (e.g. Najdorf vs 1.e4)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="sm:col-span-2 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100"
            />
            <select
              value={newColor}
              onChange={(e) => setNewColor(e.target.value as 'white' | 'black')}
              className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100"
            >
              <option value="white">White Repertoire</option>
              <option value="black">Black Repertoire</option>
            </select>
          </div>
          <textarea
            rows={4}
            placeholder="Optional: Paste a PGN study (supports nested variations & {comments})…"
            value={newPgn}
            onChange={(e) => setNewPgn(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-200"
          />
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setShowNewForm(false)}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-300 text-xs"
            >
              Cancel
            </button>
            <button
              onClick={handleCreateRepertoire}
              disabled={!newName.trim() || importing}
              className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold"
            >
              {importing ? 'Creating…' : 'Create Repertoire'}
            </button>
          </div>
        </div>
      )}

      {/* Import PGN Study into Existing Repertoire */}
      {showImportPgn && selectedRepId && (
        <div className="p-4 rounded-2xl bg-zinc-900 border border-indigo-500/40 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-indigo-200">
              Import PGN Study into "{treeData?.repertoire?.name}" (merges lines, preserves FSRS progress)
            </div>
            <button
              onClick={() => pgnFileRef.current?.click()}
              className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] flex items-center gap-1"
            >
              <Download className="w-3 h-3" /> Load .pgn File
            </button>
            <input ref={pgnFileRef} type="file" accept=".pgn,.txt" onChange={handlePgnFile} className="hidden" />
          </div>
          <textarea
            rows={5}
            placeholder="Paste multi-chapter Lichess Study PGN or Chessable PGN export here…"
            value={importPgnText}
            onChange={(e) => setImportPgnText(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-200"
          />
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setShowImportPgn(false)}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-300 text-xs"
            >
              Cancel
            </button>
            <button
              onClick={handleImportPgn}
              disabled={!importPgnText.trim() || importing}
              className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold"
            >
              {importing ? 'Importing…' : 'Merge PGN into Tree'}
            </button>
          </div>
        </div>
      )}

      {/* Main Split View: Board + Visual Tree & Coverage */}
      {loadingTree ? (
        <div className="p-12 rounded-2xl bg-zinc-900/60 border border-zinc-800 flex items-center justify-center text-zinc-400 text-sm gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-emerald-400" /> Building repertoire tree…
        </div>
      ) : treeData ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Board + Node Detail */}
          <div className="lg:col-span-6 space-y-3">
            <ChessBoard
              fen={boardFen}
              orientation={repColor}
              theme={boardTheme}
              interactive={true}
              onMove={handleBoardMove}
              lastMove={lastMove}
            />

            {selectedNode && boardFen !== selectedNode.fen && (
              <div className="flex items-center justify-between px-3 py-1.5 rounded-xl bg-zinc-900/70 border border-zinc-800 text-xs text-zinc-400">
                <span>Exploring off-tree line ({extraMoves.length} move{extraMoves.length === 1 ? '' : 's'})</span>
                <button
                  type="button"
                  onClick={() => {
                    setBoardFen(selectedNode.fen);
                    setExtraMoves([]);
                    setPendingAdd(null);
                    setLastMove(null);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium cursor-pointer"
                >
                  Reset Board
                </button>
              </div>
            )}

            {pendingAdd && (
              <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                  <BookmarkPlus className="w-4 h-4" /> Add <span className="font-mono">{pendingAdd.san}</span> to Repertoire Tree?
                </div>
                <input
                  placeholder="Optional plan note / idea for this move…"
                  value={pendingAdd.note}
                  onChange={(e) => setPendingAdd({ ...pendingAdd, note: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
                />
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => {
                      setPendingAdd(null);
                      if (selectedNode) setBoardFen(selectedNode.fen);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-zinc-800 text-zinc-300 text-xs"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSavePendingMove}
                    className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                  >
                    Save Move Card
                  </button>
                </div>
              </div>
            )}

            {selectedNode?.card && (
              <div className="p-3.5 rounded-2xl bg-zinc-900/70 border border-zinc-800 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-zinc-200">
                    Selected Move: <span className="font-mono text-emerald-300">{selectedNode.san}</span>
                  </div>
                  <button
                    onClick={() => {
                      if (!window.confirm(`Remove ${selectedNode.san} from this repertoire?`)) return;
                      handleDeleteCard(selectedNode.card!.id);
                    }}
                    className="text-xs text-zinc-500 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Remove
                  </button>
                </div>
                <div className="flex flex-wrap gap-2 text-[11px] text-zinc-400">
                  <span>State: <strong className="text-zinc-200">{selectedNode.card.state}</strong></span>
                  <span>Stability: <strong className="text-zinc-200">{selectedNode.card.stability}d</strong></span>
                  <span>Reps: <strong className="text-zinc-200">{selectedNode.card.reps}</strong></span>
                  <span>Lapses: <strong className="text-zinc-200">{selectedNode.card.lapses}</strong></span>
                </div>
                {selectedNode.card.plan_note && (
                  <p className="text-xs text-zinc-300 bg-zinc-950/70 p-2.5 rounded-xl border border-zinc-800/80">
                    {selectedNode.card.plan_note}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Right: Visual Tree + Coverage Radar */}
          <div className="lg:col-span-6 space-y-4">
            {/* Summary Metrics */}
            <div className="grid grid-cols-4 gap-2">
              {[
                { label: 'Cards', val: treeData.stats.total_cards },
                { label: 'Mastery', val: `${treeData.stats.mastery_pct}%` },
                { label: 'Lines', val: treeData.stats.leaf_lines },
                { label: 'Max Ply', val: treeData.stats.max_depth },
              ].map((s) => (
                <div key={s.label} className="p-2.5 rounded-xl bg-zinc-900/70 border border-zinc-800 text-center">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500">{s.label}</div>
                  <div className="text-sm font-bold font-mono text-zinc-100 mt-0.5">{s.val}</div>
                </div>
              ))}
            </div>

            {/* Branching Tree */}
            <div className="p-3.5 rounded-2xl bg-zinc-900/70 border border-zinc-800 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-zinc-200">Interactive Move Tree</div>
                <div className="flex items-center gap-2 text-[10px] text-zinc-400">
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-400" /> Mastered</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-sky-400" /> Learning</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-400" /> Due</span>
                </div>
              </div>
              <div className="max-h-72 overflow-y-auto pr-1 space-y-0.5">
                {treeData.tree.children.length === 0 ? (
                  <div className="text-xs text-zinc-500 py-6 text-center">
                    Tree is empty. Play a move on the board or click <strong>Import PGN Study</strong> to build your repertoire.
                  </div>
                ) : (
                  treeData.tree.children.map((ch) => renderTreeNode(ch, 0))
                )}
              </div>
            </div>

            {/* Coverage & Gap Radar */}
            <div className="p-4 rounded-2xl bg-zinc-900/70 border border-zinc-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  Repertoire Coverage &amp; Gaps
                </div>
                <div className="flex items-center gap-1.5">
                  <select
                    value={covSource}
                    onChange={(e) => setCovSource(e.target.value as any)}
                    className="px-2 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-200"
                  >
                    <option value="personal">My Games</option>
                    <option value="lichess">Lichess DB</option>
                    <option value="masters">Masters DB</option>
                  </select>
                  <select
                    value={covMinFreq}
                    onChange={(e) => setCovMinFreq(Number(e.target.value))}
                    className="px-2 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-200"
                  >
                    <option value={0.05}>≥5% replies</option>
                    <option value={0.08}>≥8% replies</option>
                    <option value={0.12}>≥12% replies</option>
                  </select>
                  <button
                    onClick={handleScanCoverage}
                    disabled={covLoading}
                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-semibold flex items-center gap-1"
                  >
                    {covLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                    Scan
                  </button>
                </div>
              </div>

              {coverage ? (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-400">
                        Weighted Coverage ({coverage.nodes_checked} opponent branches checked)
                      </span>
                      <span className="font-mono font-bold text-emerald-300">{coverage.coverage_pct}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all"
                        style={{ width: `${Math.min(100, coverage.coverage_pct)}%` }}
                      />
                    </div>
                  </div>

                  {coverage.gaps.length === 0 ? (
                    <div className="text-xs text-emerald-300 flex items-center gap-1.5 py-2">
                      <CheckCircle2 className="w-4 h-4" /> All opponent replies ≥{coverage.min_freq_pct}% are covered!
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                      {coverage.gaps.map((g) => (
                        <div
                          key={g.after_fen_key}
                          className="p-2.5 rounded-xl bg-zinc-950/70 border border-zinc-800 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-mono text-zinc-200 truncate">{g.line_san}</div>
                            <div className="text-[11px] text-zinc-400 flex items-center gap-2 mt-0.5">
                              <span className="text-amber-300">{g.opp_freq_pct}% freq</span>
                              <span>{g.games.toLocaleString()} games</span>
                              {g.suggested_reply_san && (
                                <span className="text-emerald-300">
                                  SF suggests <strong className="font-mono">{g.suggested_reply_san}</strong>
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => {
                                setBoardFen(g.after_fen);
                                setLastMove(
                                  g.opp_move_uci.length >= 4
                                    ? [g.opp_move_uci.slice(0, 2), g.opp_move_uci.slice(2, 4)]
                                    : null
                                );
                              }}
                              className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[11px]"
                            >
                              View
                            </button>
                            {g.suggested_reply_uci && (
                              <button
                                onClick={() => handlePatchGap(g)}
                                disabled={patchingKey === g.after_fen_key}
                                className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-medium"
                              >
                                {patchingKey === g.after_fen_key ? '…' : `+ ${g.suggested_reply_san}`}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-zinc-500">
                  Click <strong>Scan</strong> to compare your repertoire tree against your personal games or Lichess frequencies and find high-frequency opponent replies you haven&apos;t prepared yet.
                </p>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="p-8 rounded-2xl bg-zinc-900/60 border border-zinc-800 text-center space-y-2">
          <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto" />
          <div className="text-sm font-semibold text-zinc-200">No Repertoire Selected</div>
          <p className="text-xs text-zinc-400">
            Click <strong>+ New</strong> above to create a repertoire or import a Lichess/Chessable PGN study.
          </p>
        </div>
      )}
    </div>
  );
};
