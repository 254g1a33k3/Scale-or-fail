import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  XOctagon,
} from 'lucide-react';
import { useSyncedTimer } from '../hooks/useSyncedTimer';
import type { AnswerChoice, StudentStatePayload } from '../types/quiz';

function getStudentStorageKey(roomCode: string) {
  return `knockout_student_token_${roomCode.toUpperCase()}`;
}

export function StudentPortal({ initialRoomCode }: { initialRoomCode: string }) {
  const [roomCodeInput, setRoomCodeInput] = useState(initialRoomCode.toUpperCase());
  const [nameInput, setNameInput] = useState('');
  const [studentToken, setStudentToken] = useState<string | null>(null);
  const [activeRoomCode, setActiveRoomCode] = useState<string>(initialRoomCode.toUpperCase());
  const [state, setState] = useState<StudentStatePayload | null>(null);

  const [joining, setJoining] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [serverConnected, setServerConnected] = useState(false);

  const { progressPct, secondsLabel, remainingMs } = useSyncedTimer(
    state?.roundStatus,
    state?.roundEndsAt,
    state?.serverNow,
    state?.roundDurationMs ?? 15000,
    state?.pausedRemainingMs
  );

  // Attempt automatic reconnection if student token exists for initialRoomCode
  useEffect(() => {
    const code = initialRoomCode.trim().toUpperCase();
    if (!code) return;
    const savedToken = localStorage.getItem(getStudentStorageKey(code));
    if (!savedToken) return;

    let cancelled = false;
    async function restoreSession() {
      setJoining(true);
      try {
        const res = await fetch(`/api/rooms/${code}/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentToken: savedToken }),
        });
        const data = await res.json();
        if (!res.ok) {
          localStorage.removeItem(getStudentStorageKey(code));
          return;
        }
        if (!cancelled) {
          setActiveRoomCode(code);
          setStudentToken(data.studentToken);
          setState(data.state as StudentStatePayload);
        }
      } catch {
        // Ignore transient restore errors
      } finally {
        if (!cancelled) setJoining(false);
      }
    }
    restoreSession();
    return () => {
      cancelled = true;
    };
  }, [initialRoomCode]);

  // Poll shared Supabase-backed state for Vercel/serverless hosting
  useEffect(() => {
    if (!studentToken || !activeRoomCode) return;
    let unmounted = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    async function poll() {
      if (unmounted) return;
      try {
        const res = await fetch(`/api/rooms/${activeRoomCode}/student/state`, {
          headers: { Authorization: `Bearer ${studentToken}` },
        });
        if (res.status === 401) {
          localStorage.removeItem(getStudentStorageKey(activeRoomCode));
          setStudentToken(null);
          setState(null);
          setErrorMsg('Session ended or removed by the host.');
          return;
        }
        if (!res.ok) throw new Error('Unable to synchronize student state.');
        setState((await res.json()) as StudentStatePayload);
        setSubmitting(false);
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
  }, [studentToken, activeRoomCode]);

  const handleJoin = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const code = roomCodeInput.trim().toUpperCase();
      const name = nameInput.trim();
      if (!code || !name) {
        setErrorMsg('Enter both the room code and your name.');
        return;
      }

      setJoining(true);
      setErrorMsg(null);
      try {
        const existingToken = localStorage.getItem(getStudentStorageKey(code)) || undefined;
        const res = await fetch(`/api/rooms/${code}/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, studentToken: existingToken }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Unable to join room.');
        }
        localStorage.setItem(getStudentStorageKey(code), data.studentToken);
        setActiveRoomCode(code);
        setStudentToken(data.studentToken);
        setState(data.state as StudentStatePayload);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to join room.');
      } finally {
        setJoining(false);
      }
    },
    [roomCodeInput, nameInput]
  );

  const handleSubmitChoice = useCallback(
    async (choice: AnswerChoice) => {
      if (!state || !studentToken) return;
      if (state.student.status === 'eliminated') return;
      if (state.roundStatus !== 'active') return;
      if (state.student.currentRoundStatus !== 'pending') return;

      setSubmitting(true);
      setErrorMsg(null);

      try {
        const res = await fetch(`/api/rooms/${state.roomCode}/answer`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${studentToken}`,
          },
          body: JSON.stringify({ choice }),
        });
        const data = await res.json();
        if (data.state) {
          setState(data.state as StudentStatePayload);
        }
        if (!res.ok) {
          throw new Error(data.error || 'Answer submission failed.');
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Submission failed.');
      } finally {
        setSubmitting(false);
      }
    },
    [state, studentToken]
  );

  const handleAutoScale = useCallback(async () => {
    if (!state || !studentToken || !state.student.autoScaleAvailable) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/rooms/${state.roomCode}/auto-scale`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` },
      });
      const data = await res.json();
      if (data.state) setState(data.state as StudentStatePayload);
      if (!res.ok) throw new Error(data.error || 'Unable to use Auto Scale.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to use Auto Scale.');
    } finally {
      setSubmitting(false);
    }
  }, [state, studentToken]);

  // Join Screen (before entering room)
  if (!state || !studentToken) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-center px-5 py-10">
        <div className="w-full max-w-md mx-auto space-y-6">
          <div className="space-y-2">
            <h1 className="text-2xl font-bold tracking-tight font-display">Knockout Live</h1>
            <p className="text-sm text-slate-300">
              Enter your name to connect your True / False controller. Questions appear only on the
              main host screen.
            </p>
          </div>

          <form
            onSubmit={handleJoin}
            className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4"
          >
            {errorMsg && (
              <div className="px-3.5 py-2.5 bg-red-950/70 border border-red-800 rounded-xl text-xs font-medium text-red-200">
                {errorMsg}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="room-code" className="block text-xs font-medium text-slate-300">
                Room Code
              </label>
              <input
                id="room-code"
                type="text"
                value={roomCodeInput}
                onChange={(e) => setRoomCodeInput(e.target.value.toUpperCase())}
                placeholder="e.g. KQ4829"
                maxLength={8}
                className="w-full px-4 py-3 text-base font-mono font-bold tracking-widest uppercase bg-slate-950 border border-slate-700 rounded-xl text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="player-name" className="block text-xs font-medium text-slate-300">
                Your Name
              </label>
              <input
                id="player-name"
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="Enter full name or nickname"
                maxLength={32}
                autoFocus
                className="w-full px-4 py-3 text-base bg-slate-950 border border-slate-700 rounded-xl text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <button
              type="submit"
              disabled={joining || !roomCodeInput.trim() || !nameInput.trim()}
              className="w-full min-h-[48px] px-5 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 active:scale-[0.99] disabled:opacity-50 rounded-xl transition-all"
            >
              {joining ? 'Connecting...' : 'Join Live Quiz'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const isEliminated = state.student.status === 'eliminated';
  const isPassed = state.student.currentRoundStatus === 'passed';
  const isRoundActive = state.roundStatus === 'active';
  const isRoundPaused = state.roundStatus === 'paused';
  const canAnswer =
    !isEliminated && isRoundActive && state.student.currentRoundStatus === 'pending' && !submitting;

  const timerBarColor = isRoundPaused
    ? 'bg-amber-400'
    : remainingMs <= 3000 && isRoundActive
    ? 'bg-red-500'
    : remainingMs <= 6000 && isRoundActive
    ? 'bg-amber-400'
    : 'bg-blue-500';

  const submittedChoiceLabel =
    state.student.eliminatedChoice === 'TIMEOUT'
      ? 'No answer submitted (15.0s expired)'
      : state.student.eliminatedChoice === 'HOST_OVERRIDE'
      ? 'Eliminated by host override'
      : state.student.eliminatedChoice
      ? `Your choice: ${state.student.eliminatedChoice}`
      : 'No answer submitted';

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col justify-between">
      {/* Compact Mobile Top Header (<= 15% viewport height) */}
      <header className="px-5 py-3.5 border-b border-slate-800 bg-slate-950/95">
        <div className="max-w-xl mx-auto flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-base font-bold text-white truncate">{state.student.name}</div>
            <div className="text-xs text-slate-400 font-mono">
              Room {state.roomCode} · Streak {state.student.streak}
            </div>
          </div>

          {/* Explicit Status Badge (Icon + Text, never color-only) */}
          <div className="shrink-0">
            {isEliminated ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-400">
                <ShieldAlert className="w-4 h-4" />
                Eliminated
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
                <ShieldCheck className="w-4 h-4" />
                Active
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Middle Stretch Zone: Question Number, Host Screen Instruction, 15s Timer */}
      <main className="flex-1 flex flex-col justify-center px-5 py-6">
        <div className="w-full max-w-xl mx-auto space-y-6">
          {!serverConnected && (
            <div className="px-4 py-2.5 bg-amber-950/70 border border-amber-800 rounded-xl text-xs font-medium text-amber-200 text-center">
              Reconnecting to live session...
            </div>
          )}

          {errorMsg && (
            <div className="px-4 py-2.5 bg-red-950/70 border border-red-800 rounded-xl text-xs font-medium text-red-200 text-center">
              {errorMsg}
            </div>
          )}

          {/* Question Counter & Host Screen Prompt (ZERO question statement text!) */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-5 text-center">
            <div className="font-mono text-sm font-semibold text-blue-400">
              {state.quizFinished
                ? 'Quiz Finished'
                : state.totalQuestions > 0
                ? `Question ${state.currentQuestionNumber} of ${state.totalQuestions}`
                : 'Waiting for Questions'}
            </div>

            <div className="flex flex-col items-center gap-2">
              <Monitor className="w-7 h-7 text-slate-400" />
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-balance text-white">
                {state.quizFinished
                  ? 'You survived the entire quiz!'
                  : 'Read the statement on the main host screen'}
              </h1>
              <p className="text-xs text-slate-400">
                {state.quizFinished
                  ? `Final verified streak: ${state.student.streak}`
                  : isRoundActive
                  ? 'Tap TRUE or FALSE below before the 15-second clock expires.'
                  : isRoundPaused
                  ? 'Timer held by host — stand by until resumed.'
                  : state.roundStatus === 'ended'
                  ? 'Round stopped. Stand by for the next question.'
                  : 'Waiting for the host to start the 15-second shot clock.'}
              </p>
            </div>

            {/* Live 15-Second Countdown Progress Bar */}
            <div className="space-y-2 pt-2">
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="inline-flex items-center gap-1.5 text-slate-400">
                  <Clock className="w-3.5 h-3.5" />
                  {isRoundPaused ? 'Timer Held' : 'Shot Clock'}
                </span>
                <span
                  className={`text-base font-bold ${
                    isRoundPaused
                      ? 'text-amber-300'
                      : remainingMs <= 3000 && isRoundActive
                      ? 'text-red-400'
                      : remainingMs <= 6000 && isRoundActive
                      ? 'text-amber-300'
                      : 'text-white'
                  }`}
                >
                  {secondsLabel}s
                </span>
              </div>
              <div className="w-full h-3 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-[width] duration-75 ease-linear ${timerBarColor}`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          </div>

          {/* Passed Confirmation Banner */}
          {!isEliminated && isPassed && (
            <div
              role="status"
              className="p-5 bg-emerald-950/60 border border-emerald-700 rounded-2xl flex items-center gap-4"
            >
              <CheckCircle2 className="w-7 h-7 text-emerald-400 shrink-0" />
              <div>
                <div className="text-sm font-bold text-emerald-300">
                  PASSED — Question {state.currentQuestionNumber} Cleared
                </div>
                <p className="text-xs text-emerald-200/80 mt-0.5">
                  {state.student.currentRoundAutoScaled
                    ? `Auto Scale counted your original answer (${state.student.currentRoundChoice}) as passed. Next question unlocks when the host advances.`
                    : `You answered ${state.student.currentRoundChoice}. Next question unlocks when the host advances.`}
                </p>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Bottom Ergonomic Thumb-Zone: Two Large High-Contrast TRUE and FALSE Buttons */}
      <footer className="px-5 pb-6 pt-2">
        <div className="w-full max-w-xl mx-auto grid grid-cols-2 gap-4">
          <button
            type="button"
            disabled={!canAnswer}
            onClick={() => handleSubmitChoice('TRUE')}
            className={`min-h-[88px] rounded-2xl font-display text-xl font-bold tracking-wide transition-all flex items-center justify-center border-2 ${
              state.student.currentRoundChoice === 'TRUE' && isPassed
                ? 'bg-emerald-600 border-emerald-400 text-white'
                : canAnswer
                ? 'bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] border-emerald-500 text-white shadow-lg shadow-emerald-950/40'
                : 'bg-slate-900 border-slate-800 text-slate-600 cursor-not-allowed'
            }`}
          >
            TRUE
          </button>

          <button
            type="button"
            disabled={!canAnswer}
            onClick={() => handleSubmitChoice('FALSE')}
            className={`min-h-[88px] rounded-2xl font-display text-xl font-bold tracking-wide transition-all flex items-center justify-center border-2 ${
              state.student.currentRoundChoice === 'FALSE' && isPassed
                ? 'bg-red-600 border-red-400 text-white'
                : canAnswer
                ? 'bg-red-600 hover:bg-red-500 active:scale-[0.98] border-red-500 text-white shadow-lg shadow-red-950/40'
                : 'bg-slate-900 border-slate-800 text-slate-600 cursor-not-allowed'
            }`}
          >
            FALSE
          </button>
        </div>
      </footer>

      {/* Full-Screen Blocking Termination Modal Popup */}
      {isEliminated && (
        <div
          className="fixed inset-0 z-50 bg-red-950/95 backdrop-blur-sm flex items-center justify-center p-6"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="terminated-title"
        >
          <div className="w-full max-w-md bg-slate-950 border-2 border-red-600 rounded-3xl p-7 text-center space-y-5 shadow-2xl">
            <div className="w-16 h-16 mx-auto rounded-full bg-red-600/20 border border-red-500/40 flex items-center justify-center">
              <XOctagon className="w-9 h-9 text-red-500" />
            </div>

            <div className="space-y-2">
              <h2
                id="terminated-title"
                className="text-xl sm:text-2xl font-bold tracking-tight text-white text-balance font-display"
              >
                SORRY, YOU HAVE BEEN TERMINATED FROM THE QUIZ
              </h2>
              <p className="text-sm text-slate-300">
                Your session is permanently locked for the remainder of this quiz.
              </p>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Failed Question</span>
                <span className="font-mono font-bold text-red-400">
                  Question {state.student.eliminatedOnQuestion ?? state.currentQuestionNumber}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                <span className="text-slate-400">Submitted Choice</span>
                <span className="font-mono font-semibold text-white">{submittedChoiceLabel}</span>
              </div>
            </div>

            <div className="text-xs text-slate-400">
              Player: <strong className="text-slate-200">{state.student.name}</strong> · Room{' '}
              <span className="font-mono">{state.roomCode}</span>
            </div>

            {state.student.autoScaleAvailable && (
              <button
                type="button"
                disabled={submitting}
                onClick={handleAutoScale}
                className="w-full min-h-[48px] px-4 py-3 text-sm font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 rounded-xl transition-colors"
              >
                {submitting ? 'Applying Auto Scale...' : 'Use Auto Scale (once per quiz)'}
              </button>
            )}
            {state.student.autoScaleUsed && (
              <p className="text-xs text-amber-300">
                Your Auto Scale has already been used for this quiz.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
