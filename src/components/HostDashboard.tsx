import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  UserCheck,
  UserX,
  Users,
  XCircle,
} from 'lucide-react';
import { useSyncedTimer } from '../hooks/useSyncedTimer';
import type { HostStatePayload, HostStudentItem } from '../types/quiz';
import { QuestionManagerModal } from './QuestionManagerModal';

const HOST_SESSION_STORAGE_KEY = 'knockout_host_session_v1';

interface StoredHostSession {
  roomCode: string;
  hostToken: string;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function HostDashboard() {
  const [session, setSession] = useState<StoredHostSession | null>(null);
  const [hostState, setHostState] = useState<HostStatePayload | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [serverConnected, setServerConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [questionManagerOpen, setQuestionManagerOpen] = useState(false);
  const [accessRoomCode, setAccessRoomCode] = useState('');
  const [accessPassword, setAccessPassword] = useState('');
  const [newRoomPassword, setNewRoomPassword] = useState('');
  const [hostPasswordDraft, setHostPasswordDraft] = useState('');

  const [contenderFilter, setContenderFilter] = useState<'all' | 'pending' | 'passed' | 'eliminated'>(
    'all'
  );
  const [searchQuery, setSearchQuery] = useState('');

  const { progressPct, secondsLabel, remainingMs } = useSyncedTimer(
    hostState?.roundStatus,
    hostState?.roundEndsAt,
    hostState?.serverNow,
    hostState?.roundDurationMs ?? 15000,
    hostState?.pausedRemainingMs
  );

  const createNewRoom = useCallback(async (hostPassword: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to create quiz room.');
      const nextSession = { roomCode: data.roomCode, hostToken: data.hostToken };
      localStorage.setItem(HOST_SESSION_STORAGE_KEY, JSON.stringify(nextSession));
      setSession(nextSession);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to initialize quiz room.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Initialize or restore host session
  useEffect(() => {
    let cancelled = false;
    async function init() {
      const raw =
        localStorage.getItem(HOST_SESSION_STORAGE_KEY) ||
        sessionStorage.getItem(HOST_SESSION_STORAGE_KEY);
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as StoredHostSession;
          if (parsed.roomCode && parsed.hostToken) {
            const verifyRes = await fetch(`/api/rooms/${parsed.roomCode}/host/verify`, {
              headers: { Authorization: `Bearer ${parsed.hostToken}` },
            });
            if (verifyRes.ok && !cancelled) {
              localStorage.setItem(HOST_SESSION_STORAGE_KEY, JSON.stringify(parsed));
              setSession(parsed);
              setLoading(false);
              return;
            }
          }
        } catch {
          // Show the room access form if the saved host session is invalid.
        }
      }
      if (!cancelled) {
        localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
        sessionStorage.removeItem(HOST_SESSION_STORAGE_KEY);
        setLoading(false);
      }
    }
    init();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleHostLogin(event: React.FormEvent) {
    event.preventDefault();
    const roomCode = accessRoomCode.trim().toUpperCase();
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/rooms/${roomCode}/host/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: accessPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to open room.');
      const nextSession = { roomCode: data.roomCode, hostToken: data.hostToken };
      localStorage.setItem(HOST_SESSION_STORAGE_KEY, JSON.stringify(nextSession));
      setSession(nextSession);
      setAccessPassword('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to open room.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateRoom(event: React.FormEvent) {
    event.preventDefault();
    if (newRoomPassword.length < 8) {
      setErrorMsg('Host password must be at least 8 characters.');
      return;
    }
    await createNewRoom(newRoomPassword);
    setNewRoomPassword('');
  }

  // Poll shared Supabase-backed state for Vercel/serverless hosting
  useEffect(() => {
    if (!session) return;
    let unmounted = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    async function poll() {
      if (unmounted) return;
      try {
        const res = await fetch(`/api/rooms/${session!.roomCode}/host/state`, {
          headers: { Authorization: `Bearer ${session!.hostToken}` },
        });
        if (res.status === 401) {
          localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
          sessionStorage.removeItem(HOST_SESSION_STORAGE_KEY);
          setHostState(null);
          setSession(null);
          setErrorMsg('Host session expired. Enter the room code and password to reopen it.');
          return;
        }
        if (!res.ok) throw new Error('Unable to synchronize quiz state.');
        setHostState((await res.json()) as HostStatePayload);
        setServerConnected(true);
        setErrorMsg(null);
      } catch {
        setServerConnected(false);
      }
    }

    poll();
    pollTimer = setInterval(poll, 1000);
    return () => {
      unmounted = true;
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [session, createNewRoom]);

  const studentJoinUrl = useMemo(() => {
    if (!session) return '';
    return `${window.location.origin}/?mode=student&room=${session.roomCode}`;
  }, [session]);

  // Generate QR code data URL whenever room code updates
  useEffect(() => {
    if (!studentJoinUrl) return;
    QRCode.toDataURL(studentJoinUrl, {
      width: 240,
      margin: 1,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));
  }, [studentJoinUrl]);

  async function postHostAction(path: string, body?: unknown, method: 'POST' | 'DELETE' = 'POST') {
    if (!session) return false;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/rooms/${session.roomCode}/host${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.hostToken}`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Action failed.');
      }
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Request failed.');
      return false;
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSetHostPassword(event: React.FormEvent) {
    event.preventDefault();
    const saved = await postHostAction('/set-password', { password: hostPasswordDraft });
    if (saved) {
      setHostPasswordDraft('');
      setHostState((current) =>
        current ? { ...current, hostPasswordConfigured: true } : current
      );
    }
  }

  function handleCopyLink() {
    if (!studentJoinUrl) return;
    navigator.clipboard.writeText(studentJoinUrl).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    });
  }

  const stats = useMemo(() => {
    const students = hostState?.students ?? [];
    const total = students.length;
    const active = students.filter((s) => s.status === 'active').length;
    const eliminated = students.filter((s) => s.status === 'eliminated').length;
    const passedCurrent = students.filter((s) => s.liveStatus === 'passed').length;
    const pendingCurrent = students.filter((s) => s.liveStatus === 'pending').length;
    return { total, active, eliminated, passedCurrent, pendingCurrent };
  }, [hostState]);

  const filteredStudents = useMemo(() => {
    const list = hostState?.students ?? [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((s) => {
      if (contenderFilter !== 'all' && s.liveStatus !== contenderFilter) return false;
      if (q && !s.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [hostState, contenderFilter, searchQuery]);

  if (loading && !hostState) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm font-medium text-slate-600">Initializing live quiz studio...</div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-md space-y-6">
          <div className="space-y-2">
            <h1 className="text-2xl font-bold tracking-tight font-display">Knockout Live Host</h1>
            <p className="text-sm text-slate-300">
              Reopen a shared room from any device using its room code and host password, or create
              a new protected room.
            </p>
          </div>

          {errorMsg && (
            <div className="px-3.5 py-2.5 bg-red-950/70 border border-red-800 rounded-xl text-xs font-medium text-red-200">
              {errorMsg}
            </div>
          )}

          <form
            onSubmit={handleHostLogin}
            className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4"
          >
            <h2 className="text-sm font-semibold">Open an existing room</h2>
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-slate-300">Room Code</span>
              <input
                type="text"
                value={accessRoomCode}
                onChange={(event) => setAccessRoomCode(event.target.value.toUpperCase())}
                maxLength={8}
                required
                autoComplete="off"
                className="w-full px-4 py-3 text-base font-mono font-bold tracking-widest uppercase bg-slate-950 border border-slate-700 rounded-xl text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-slate-300">Host Password</span>
              <input
                type="password"
                value={accessPassword}
                onChange={(event) => setAccessPassword(event.target.value)}
                required
                autoComplete="current-password"
                className="w-full px-4 py-3 text-base bg-slate-950 border border-slate-700 rounded-xl text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </label>
            <button
              type="submit"
              disabled={loading || !accessRoomCode.trim() || !accessPassword}
              className="w-full min-h-[48px] px-5 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-xl transition-all"
            >
              {loading ? 'Opening room...' : 'Open Room'}
            </button>
          </form>

          <form
            onSubmit={handleCreateRoom}
            className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4"
          >
            <h2 className="text-sm font-semibold">Create a new room</h2>
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-slate-300">Set Host Password</span>
              <input
                type="password"
                value={newRoomPassword}
                onChange={(event) => setNewRoomPassword(event.target.value)}
                minLength={8}
                maxLength={128}
                required
                autoComplete="new-password"
                placeholder="At least 8 characters"
                className="w-full px-4 py-3 text-base bg-slate-950 border border-slate-700 rounded-xl text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </label>
            <button
              type="submit"
              disabled={loading || newRoomPassword.length < 8}
              className="w-full min-h-[48px] px-5 py-3 text-sm font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 rounded-xl transition-all"
            >
              {loading ? 'Creating room...' : 'Create Protected Room'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const isRoundActive = hostState?.roundStatus === 'active';
  const isRoundPaused = hostState?.roundStatus === 'paused';
  const isRoundEnded = hostState?.roundStatus === 'ended';
  const isWaiting = hostState?.roundStatus === 'waiting';
  const isQuizFinished = Boolean(hostState?.quizFinished);

  const timerColorClass = isRoundPaused
    ? 'bg-amber-500'
    : remainingMs <= 3000 && isRoundActive
    ? 'bg-red-600'
    : remainingMs <= 6000 && isRoundActive
    ? 'bg-amber-500'
    : 'bg-blue-600';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#stage"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 font-display"
          >
            Knockout Live
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#stage"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Stage &amp; Clock
            </a>
            <a
              href="#contenders"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Contenders
            </a>
            <a
              href="#matrix"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Survival Matrix
            </a>
            <a
              href="#activity"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Activity Feed
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setQuestionManagerOpen(true)}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Manage Questions
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-6 py-8 space-y-8">
        {errorMsg && (
          <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700 flex items-center justify-between gap-4">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-xs font-semibold underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {!serverConnected && hostState && (
          <div className="px-4 py-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs font-medium text-amber-800">
            Reconnecting to live quiz server...
          </div>
        )}

        {/* Section 1: Hero Stage + QR Join Split (items-stretch for equal height) */}
        <section id="stage" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Live Question Stage (8 cols) */}
          <div className="lg:col-span-8 flex flex-col justify-between bg-slate-950 text-white rounded-xl border border-slate-800 p-6 sm:p-8">
            <div className="space-y-6">
              {/* Unboxed Metadata Row */}
              <div className="flex flex-wrap items-center justify-between gap-4 text-xs text-slate-300">
                <div className="flex items-center gap-2 font-mono">
                  <span className="text-white font-semibold">
                    {hostState && hostState.totalQuestions > 0
                      ? `Question ${hostState.currentQuestionNumber} of ${hostState.totalQuestions}`
                      : 'No Questions Loaded'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {isQuizFinished
                      ? 'Quiz Completed'
                      : isRoundActive
                      ? 'Round Active'
                      : isRoundPaused
                      ? 'Timer Held'
                      : isRoundEnded
                      ? 'Round Stopped'
                      : 'Ready (Timer Held)'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>True / False Only</span>
                </div>

                {/* Live Shot Clock Numerical Readout */}
                <div className="flex items-center gap-2 font-mono text-sm">
                  <Clock className="w-4 h-4 text-slate-400" />
                  <span
                    className={`font-bold text-lg ${
                      isRoundPaused
                        ? 'text-amber-400'
                        : remainingMs <= 3000 && isRoundActive
                        ? 'text-red-400'
                        : remainingMs <= 6000 && isRoundActive
                        ? 'text-amber-400'
                        : 'text-white'
                    }`}
                  >
                    {secondsLabel}s
                  </span>
                </div>
              </div>

              {/* 15-Second Shot Clock Progress Bar */}
              <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-[width] duration-75 ease-linear ${timerColorClass}`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              {/* Main Statement Display (Never highlights answer during active/waiting rounds) */}
              <div className="py-4 sm:py-6">
                {isQuizFinished ? (
                  <div className="space-y-2">
                    <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-balance text-white">
                      Session Complete — {stats.active} Survivor{stats.active === 1 ? '' : 's'} Remaining
                    </h1>
                    <p className="text-sm text-slate-300 max-w-2xl">
                      Review the survival matrix below or restart the quiz for all connected contenders.
                    </p>
                  </div>
                ) : hostState?.currentQuestion ? (
                  <h1 className="text-2xl sm:text-4xl font-bold tracking-tight leading-tight text-balance text-white">
                    {hostState.currentQuestion.statement}
                  </h1>
                ) : (
                  <div className="space-y-2">
                    <h1 className="text-2xl font-bold text-white">No questions available</h1>
                    <p className="text-sm text-slate-400">
                      Open Manage Questions to add or bulk-paste True/False statements.
                    </p>
                  </div>
                )}
              </div>

              {/* Strictly Post-Round Revealed Answer Banner (Off by default, only when round ended) */}
              {isRoundEnded && hostState?.revealAnswer && hostState?.revealedAnswer && (
                <div className="flex items-center justify-between px-4 py-3 rounded-lg bg-slate-900 border border-slate-700">
                  <span className="text-xs font-medium text-slate-300">
                    Verified Answer Key (Post-Round Reveal)
                  </span>
                  <span
                    className={`font-mono text-sm font-bold ${
                      hostState.revealedAnswer === 'TRUE' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {hostState.revealedAnswer}
                  </span>
                </div>
              )}
            </div>

            {/* Host Stage Transport Controls */}
            <div className="pt-6 mt-6 border-t border-slate-800 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                {isWaiting && !isQuizFinished && (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy || !hostState?.currentQuestion}
                      onClick={() => postHostAction('/start-round')}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      Start 15s Round
                    </button>
                    {hostState && hostState.currentQuestionNumber < hostState.totalQuestions && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => postHostAction('/next-question')}
                        className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-200 bg-slate-900 hover:bg-slate-800 border border-slate-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                      >
                        Skip Question
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </>
                )}

                {isRoundActive && (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => postHostAction('/pause-round')}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Pause className="w-4 h-4 fill-current" />
                      Hold Timer
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => postHostAction('/end-round')}
                      title="Stop this round without eliminating unanswered students"
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-700 border border-slate-600 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      Stop Round (No Elim)
                    </button>
                  </>
                )}

                {isRoundPaused && (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => postHostAction('/resume-round')}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      Resume Timer
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => postHostAction('/end-round')}
                      title="Stop this round without eliminating unanswered students"
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-600 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      Stop Round (No Elim)
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => postHostAction('/next-question')}
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-200 bg-slate-900 hover:bg-slate-800 border border-slate-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                    >
                      Next Question
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}

                {isRoundEnded && !isQuizFinished && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => postHostAction('/next-question')}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                  >
                    {hostState && hostState.currentQuestionNumber < hostState.totalQuestions
                      ? 'Next Question'
                      : 'Finish Quiz'}
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}

                {/* Off-by-default Reveal Answer toggle strictly after round ends */}
                <button
                  type="button"
                  disabled={!isRoundEnded || actionBusy}
                  onClick={() => postHostAction('/toggle-reveal')}
                  title={
                    isRoundEnded
                      ? 'Toggle post-round answer reveal'
                      : 'Available only after the round ends'
                  }
                  className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                    isRoundEnded && hostState?.revealAnswer
                      ? 'bg-emerald-950/70 border-emerald-700 text-emerald-300 hover:bg-emerald-900/70'
                      : 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed'
                  }`}
                >
                  {hostState?.revealAnswer ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                  Reveal Answer: {hostState?.revealAnswer ? 'On' : 'Off'}
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => postHostAction('/reset-session', { clearStudents: false })}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-lg transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Restart Quiz
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    localStorage.removeItem(HOST_SESSION_STORAGE_KEY);
                    sessionStorage.removeItem(HOST_SESSION_STORAGE_KEY);
                    setHostState(null);
                    setSession(null);
                    setErrorMsg(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-lg transition-colors whitespace-nowrap"
                >
                  New Room
                </button>
              </div>
            </div>
          </div>

          {/* QR Join & Room Access Card (4 cols) */}
          <div className="lg:col-span-4 bg-white rounded-xl border border-slate-200 p-6 flex flex-col justify-between">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Student QR Join</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Scan to open the True/False controller
                </p>
              </div>
              <div className="text-right">
                <div className="text-[11px] font-medium text-slate-500">Room Code</div>
                <div className="font-mono text-xl font-bold tracking-wider text-slate-900">
                  {session?.roomCode}
                </div>
              </div>
            </div>

            <div className="my-5 flex items-center justify-center bg-slate-50 border border-slate-200 rounded-lg p-4">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR code to join room ${session?.roomCode}`}
                  referrerPolicy="no-referrer"
                  className="w-44 h-44 object-contain"
                />
              ) : (
                <div className="w-44 h-44 flex items-center justify-center text-xs text-slate-400">
                  Generating QR...
                </div>
              )}
            </div>

            <div className="space-y-3">
              {/* Unboxed Roster Totals */}
              <div className="flex items-center justify-between text-xs text-slate-600 pt-2 border-t border-slate-100 font-mono">
                <span>{stats.total} Joined</span>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-700 font-semibold">{stats.active} Active</span>
                <span aria-hidden="true">·</span>
                <span className="text-red-700 font-semibold">{stats.eliminated} Eliminated</span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedLink ? 'Link Copied' : 'Copy Join URL'}
                </button>
                <a
                  href={studentJoinUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap"
                >
                  Student View
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              <form onSubmit={handleSetHostPassword} className="pt-3 border-t border-slate-100 space-y-2">
                <label htmlFor="host-room-password" className="block text-xs font-medium text-slate-700">
                  {hostState?.hostPasswordConfigured ? 'Change host access password' : 'Set host access password'}
                </label>
                <div className="flex gap-2">
                  <input
                    id="host-room-password"
                    type="password"
                    value={hostPasswordDraft}
                    onChange={(event) => setHostPasswordDraft(event.target.value)}
                    minLength={8}
                    maxLength={128}
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    className="min-w-0 flex-1 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    type="submit"
                    disabled={actionBusy || hostPasswordDraft.length < 8}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    Save
                  </button>
                </div>
                <p className="text-[11px] leading-snug text-slate-500">
                  Use the room code and this password to open the same host dashboard on another device.
                </p>
              </form>

              {window.location.hostname.startsWith('ais-dev-') && (
                <p className="text-[11px] leading-snug text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Private dev preview: external phones get a 403 error unless signed into your Google
                  account. Open the Shared or Published app URL so any student can scan and join.
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Section 2: Live Contender Grid + Live Activity & Elimination Feed */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Live Contender Grid (8 cols) */}
          <div id="contenders" className="lg:col-span-8 bg-white rounded-xl border border-slate-200">
            <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Live Contender Grid</h2>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  {stats.passedCurrent} Passed Q{hostState?.currentQuestionNumber ?? 0} ·{' '}
                  {stats.pendingCurrent} Pending · {stats.eliminated} Eliminated
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter player..."
                    className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 w-36 sm:w-44"
                  />
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(['all', 'pending', 'passed', 'eliminated'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setContenderFilter(tab)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                        contenderFilter === tab
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filteredStudents.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <Users className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="text-sm font-medium text-slate-700">
                  {stats.total === 0
                    ? 'Waiting for students to scan the QR code and join'
                    : 'No contenders match the current filter'}
                </p>
                <p className="text-xs text-slate-500">
                  {stats.total === 0
                    ? `Share Room Code ${session?.roomCode ?? ''} or open Student View to test joining.`
                    : 'Try switching back to All contenders.'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {filteredStudents.map((student) => (
                  <ContenderRow
                    key={student.id}
                    student={student}
                    disabled={actionBusy}
                    onEliminate={() => postHostAction(`/students/${student.id}/eliminate`)}
                    onRestore={() => postHostAction(`/students/${student.id}/restore`)}
                    onRemove={() => postHostAction(`/students/${student.id}`, undefined, 'DELETE')}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Live Activity & Elimination Feed (4 cols) */}
          <div id="activity" className="lg:col-span-4 bg-white rounded-xl border border-slate-200">
            <div className="p-5 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">
                Live Activity &amp; Elimination Feed
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Timestamped joins, answers, Auto Scale rescues, and timeouts ·{' '}
                {hostState?.activityLog.length ?? 0} events retained
              </p>
            </div>

            <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100">
              {!hostState || hostState.activityLog.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No activity recorded yet. Events stream here as contenders join and answer.
                </div>
              ) : (
                hostState.activityLog.map((entry) => {
                  const isElim =
                    entry.type === 'eliminate_wrong' ||
                    entry.type === 'eliminate_timeout' ||
                    entry.type === 'eliminate_host';
                  const isPass = entry.type === 'pass' || entry.type === 'restore_host';
                  const isAutoScale = entry.type === 'auto_scale';

                  return (
                    <div key={entry.id} className="px-5 py-3 flex items-start gap-3">
                      <span className="font-mono text-[11px] text-slate-400 pt-0.5 shrink-0">
                        {formatTime(entry.timestamp)}
                      </span>
                      <div className="flex-1 min-w-0">
                        <p
                          className={`text-xs leading-relaxed ${
                            isElim
                              ? 'text-red-700 font-medium'
                              : isAutoScale
                              ? 'text-amber-700 font-medium'
                              : isPass
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-700'
                          }`}
                        >
                          {entry.message}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </section>

        {/* Section 3: Question-by-Question Survival Matrix */}
        <section id="matrix" className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Question-by-Question Survival Matrix
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Track every contender stage by stage (✓ Passed · ✕ Eliminated · — Locked)
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-600 font-mono">
              <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                <Check className="w-3.5 h-3.5" /> Passed
              </span>
              <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
                <XCircle className="w-3.5 h-3.5" /> Eliminated
              </span>
              <span className="font-semibold text-amber-700">AS Auto Scale</span>
              <span className="text-slate-400">— Locked</span>
            </div>
          </div>

          {!hostState || hostState.students.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Survival matrix rows populate automatically as soon as contenders join the room.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4 sticky left-0 bg-slate-50 z-10 min-w-[180px]">
                      Contender
                    </th>
                    <th className="py-3 px-3 text-right font-mono whitespace-nowrap">Streak</th>
                    <th className="py-3 px-3 whitespace-nowrap">Standing</th>
                    {hostState.questions.map((q, idx) => (
                      <th
                        key={q.id}
                        className={`py-3 px-3 text-center font-mono whitespace-nowrap min-w-[68px] ${
                          idx === hostState.currentQuestionIndex
                            ? 'text-blue-700 bg-blue-50/70'
                            : ''
                        }`}
                      >
                        Q{idx + 1}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {hostState.students.map((student) => (
                    <tr key={student.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-medium text-slate-900 sticky left-0 bg-white z-10 whitespace-nowrap">
                        {student.name}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-800">
                        {student.streak}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {student.status === 'active' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                            <ShieldAlert className="w-3.5 h-3.5" />
                            Out on Q{student.eliminatedOnQuestion ?? '?'}
                          </span>
                        )}
                      </td>
                      {hostState.questions.map((q, idx) => {
                        const cell = student.matrix[q.id];
                        const isCurrentCol = idx === hostState.currentQuestionIndex;
                        return (
                          <td
                            key={q.id}
                            className={`py-2.5 px-3 text-center font-mono whitespace-nowrap ${
                              isCurrentCol ? 'bg-blue-50/30' : ''
                            }`}
                          >
                            {cell?.status === 'passed' ? (
                              <span
                                className={`inline-flex items-center justify-center gap-1 font-bold ${
                                  cell.autoScaled ? 'text-amber-700' : 'text-emerald-700'
                                }`}
                                title={
                                  cell.autoScaled
                                    ? `Auto Scale on Q${idx + 1}; original answer ${cell.choice} preserved`
                                    : `Passed Q${idx + 1} (${cell.choice})`
                                }
                              >
                                ✓{cell.autoScaled && <span className="text-[10px]">AS</span>}
                              </span>
                            ) : cell?.status === 'eliminated' ? (
                              <span
                                className="inline-flex items-center justify-center gap-0.5 text-red-700 font-bold"
                                title={`Eliminated on Q${idx + 1} (${cell.choice})`}
                              >
                                ✕ Q{idx + 1}
                              </span>
                            ) : (
                              <span className="text-slate-300" title="Locked / Pending">
                                —
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {session && hostState && (
        <QuestionManagerModal
          isOpen={questionManagerOpen}
          onClose={() => setQuestionManagerOpen(false)}
          roomCode={session.roomCode}
          hostToken={session.hostToken}
          questions={hostState.questions}
          currentQuestionIndex={hostState.currentQuestionIndex}
          roundStatus={hostState.roundStatus}
        />
      )}
    </div>
  );
}

function ContenderRow({
  student,
  disabled,
  onEliminate,
  onRestore,
  onRemove,
}: {
  student: HostStudentItem;
  disabled: boolean;
  onEliminate: () => void;
  onRestore: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/60 transition-colors">
      <div className="flex items-center gap-4 min-w-0">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-900 truncate">{student.name}</div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
            {student.liveStatus === 'passed' && (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Passed
              </span>
            )}
            {student.liveStatus === 'pending' && (
              <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                <Clock className="w-3.5 h-3.5" />
                Pending
              </span>
            )}
            {student.liveStatus === 'eliminated' && (
              <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
                <AlertTriangle className="w-3.5 h-3.5" />
                Eliminated on Q{student.eliminatedOnQuestion ?? '?'}
              </span>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono">Streak: {student.streak}</span>
            {student.status === 'eliminated' && student.eliminationReason && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-slate-500">{student.eliminationReason}</span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Host Override Controls */}
      <div className="flex items-center gap-2 shrink-0">
        {student.status === 'active' ? (
          <button
            type="button"
            disabled={disabled}
            onClick={onEliminate}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap"
          >
            <UserX className="w-3.5 h-3.5" />
            Eliminate
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={onRestore}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap"
          >
            <UserCheck className="w-3.5 h-3.5" />
            Restore
          </button>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={onRemove}
          title="Remove player from room"
          className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-slate-100 rounded-md transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
