import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  FileText,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { AnswerChoice, HostQuestionItem, RoundStatus } from '../types/quiz';

interface QuestionManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  roomCode: string;
  hostToken: string;
  questions: HostQuestionItem[];
  currentQuestionIndex: number;
  roundStatus: RoundStatus;
}

export function QuestionManagerModal({
  isOpen,
  onClose,
  roomCode,
  hostToken,
  questions,
  currentQuestionIndex,
  roundStatus,
}: QuestionManagerModalProps) {
  const [activeTab, setActiveTab] = useState<'manage' | 'bulk'>('manage');
  const [newStatement, setNewStatement] = useState('');
  const [newAnswer, setNewAnswer] = useState<AnswerChoice>('TRUE');
  const [bulkText, setBulkText] = useState('');
  const [replaceAll, setReplaceAll] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [peekedAnswers, setPeekedAnswers] = useState<Record<string, AnswerChoice>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${hostToken}`,
  };

  async function handleAddQuestion(e: React.FormEvent) {
    e.preventDefault();
    if (!newStatement.trim()) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyId('add');
    try {
      const res = await fetch(`/api/rooms/${roomCode}/host/questions`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ statement: newStatement.trim(), answer: newAnswer }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add question.');
      setNewStatement('');
      setStatusMsg('Question added to quiz.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add question.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleBulkImport(e: React.FormEvent) {
    e.preventDefault();
    if (!bulkText.trim()) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyId('bulk');
    try {
      const res = await fetch(`/api/rooms/${roomCode}/host/questions/bulk`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: bulkText, replaceAll }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to import questions.');
      setBulkText('');
      setPeekedAnswers({});
      setActiveTab('manage');
      setStatusMsg(`Imported ${data.addedCount} True/False question(s).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk import failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveEdit(questionId: string) {
    if (!editingText.trim()) return;
    setErrorMsg(null);
    setBusyId(questionId);
    try {
      const res = await fetch(`/api/rooms/${roomCode}/host/questions/${questionId}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ statement: editingText.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update statement.');
      setEditingId(null);
      setEditingText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update statement.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleAnswer(questionId: string) {
    setErrorMsg(null);
    setBusyId(questionId);
    try {
      const res = await fetch(`/api/rooms/${roomCode}/host/questions/${questionId}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ toggleAnswer: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to toggle answer.');
      setPeekedAnswers((prev) => {
        if (!prev[questionId]) return prev;
        return {
          ...prev,
          [questionId]: prev[questionId] === 'TRUE' ? 'FALSE' : 'TRUE',
        };
      });
      setStatusMsg('Hidden answer key flipped.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to toggle answer.');
    } finally {
      setBusyId(null);
    }
  }

  async function handlePeekAnswer(questionId: string) {
    if (peekedAnswers[questionId]) {
      setPeekedAnswers((prev) => {
        const next = { ...prev };
        delete next[questionId];
        return next;
      });
      return;
    }
    setErrorMsg(null);
    setBusyId(questionId);
    try {
      const res = await fetch(`/api/rooms/${roomCode}/host/questions/${questionId}/answer`, {
        headers: { Authorization: `Bearer ${hostToken}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Cannot inspect answer right now.');
      setPeekedAnswers((prev) => ({ ...prev, [questionId]: data.answer }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Cannot inspect answer.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReorder(questionId: string, direction: 'up' | 'down') {
    setErrorMsg(null);
    setBusyId(questionId);
    try {
      const res = await fetch(`/api/rooms/${roomCode}/host/questions/reorder`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ questionId, direction }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to reorder.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reorder.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(questionId: string) {
    setErrorMsg(null);
    setBusyId(questionId);
    try {
      const res = await fetch(`/api/rooms/${roomCode}/host/questions/${questionId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${hostToken}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete question.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete question.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="question-manager-title"
    >
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div>
            <h2 id="question-manager-title" className="text-lg font-semibold text-slate-900">
              Question Manager
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              True/False statements only · {questions.length} total · Answer keys stay hidden by default
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
              <button
                type="button"
                onClick={() => setActiveTab('manage')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'manage'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Question List
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('bulk')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'bulk'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Bulk Paste
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 transition-colors"
              aria-label="Close question manager"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Alerts */}
        {(errorMsg || statusMsg) && (
          <div
            className={`px-6 py-2.5 text-xs font-medium border-b ${
              errorMsg
                ? 'bg-red-50 text-red-700 border-red-200'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
            }`}
          >
            {errorMsg || statusMsg}
          </div>
        )}

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {activeTab === 'manage' ? (
            <>
              {/* Add Single Question Form */}
              <form
                onSubmit={handleAddQuestion}
                className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
              >
                <div className="text-xs font-semibold text-slate-700">Add True/False Question</div>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="text"
                    value={newStatement}
                    onChange={(e) => setNewStatement(e.target.value)}
                    placeholder="Enter a clear True or False statement..."
                    className="flex-1 px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <div className="flex items-center gap-1 p-1 bg-slate-200/80 rounded-lg shrink-0">
                    <button
                      type="button"
                      onClick={() => setNewAnswer('TRUE')}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                        newAnswer === 'TRUE'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-700 hover:text-slate-900'
                      }`}
                    >
                      TRUE
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewAnswer('FALSE')}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                        newAnswer === 'FALSE'
                          ? 'bg-red-600 text-white'
                          : 'text-slate-700 hover:text-slate-900'
                      }`}
                    >
                      FALSE
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={busyId === 'add' || !newStatement.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    Add Question
                  </button>
                </div>
              </form>

              {/* Question List */}
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-200">
                {questions.map((q, idx) => {
                  const isCurrent = idx === currentQuestionIndex;
                  const isEditing = editingId === q.id;
                  const peeked = peekedAnswers[q.id];

                  return (
                    <div
                      key={q.id}
                      className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                        isCurrent ? 'bg-slate-50' : 'bg-white'
                      }`}
                    >
                      <div className="flex items-start gap-3 flex-1 min-w-0">
                        <span className="font-mono text-xs font-semibold text-slate-500 pt-1 shrink-0 w-8">
                          Q{idx + 1}
                        </span>
                        <div className="flex-1 min-w-0">
                          {isEditing ? (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={editingText}
                                onChange={(e) => setEditingText(e.target.value)}
                                className="flex-1 px-3 py-1.5 text-sm border border-blue-500 rounded-md focus:outline-none"
                                autoFocus
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveEdit(q.id)}
                                disabled={busyId === q.id}
                                className="px-3 py-1.5 text-xs font-medium bg-blue-600 text-white rounded-md hover:bg-blue-700 whitespace-nowrap"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <>
                              <p className="text-sm font-medium text-slate-900 leading-snug">
                                {q.statement}
                              </p>
                              <div className="flex items-center gap-2 text-xs text-slate-500 mt-1">
                                {isCurrent && (
                                  <>
                                    <span className="font-semibold text-blue-600">Current Stage</span>
                                    <span aria-hidden="true">·</span>
                                  </>
                                )}
                                <span>
                                  Answer Key:{' '}
                                  {peeked ? (
                                    <strong
                                      className={
                                        peeked === 'TRUE' ? 'text-emerald-700' : 'text-red-700'
                                      }
                                    >
                                      {peeked}
                                    </strong>
                                  ) : (
                                    'Hidden'
                                  )}
                                </span>
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Controls */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handlePeekAnswer(q.id)}
                          disabled={roundStatus === 'active' || busyId === q.id}
                          title={
                            roundStatus === 'active'
                              ? 'Hidden while round is active'
                              : peeked
                              ? 'Hide answer'
                              : 'Peek hidden answer'
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap"
                        >
                          {peeked ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          {peeked ? 'Hide' : 'Peek'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleAnswer(q.id)}
                          disabled={busyId === q.id}
                          title="Flip hidden answer between TRUE and FALSE"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Flip T/F
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(q.id);
                            setEditingText(q.statement);
                          }}
                          title="Edit statement"
                          className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleReorder(q.id, 'up')}
                          disabled={idx === 0 || busyId === q.id}
                          title="Move up"
                          className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 rounded-md transition-colors"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleReorder(q.id, 'down')}
                          disabled={idx === questions.length - 1 || busyId === q.id}
                          title="Move down"
                          className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 rounded-md transition-colors"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDelete(q.id)}
                          disabled={questions.length <= 1 || busyId === q.id}
                          title="Delete question"
                          className="p-2 text-red-600 hover:bg-red-50 disabled:opacity-30 rounded-md transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <form onSubmit={handleBulkImport} className="space-y-4">
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 space-y-1.5">
                <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-blue-600" />
                  Bulk Format: Statement | TRUE or FALSE (one per line)
                </div>
                <p className="font-mono text-[11px] text-slate-500">
                  Water boils at 100 degrees Celsius at sea level. | TRUE
                  <br />
                  Sharks are mammals. | FALSE
                </p>
              </div>

              <textarea
                rows={8}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={`Paste lines here...\nThe Pacific Ocean is the largest ocean on Earth. | TRUE\nHumans have four lungs. | FALSE`}
                className="w-full px-3.5 py-3 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={replaceAll}
                    onChange={(e) => setReplaceAll(e.target.checked)}
                    disabled={roundStatus === 'active'}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  Replace existing question bank (otherwise append)
                </label>

                <button
                  type="submit"
                  disabled={busyId === 'bulk' || !bulkText.trim()}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Check className="w-4 h-4" />
                  Import Questions
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
