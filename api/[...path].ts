import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';

const ROUND_DURATION_MS = 15000;

type AnswerChoice = 'TRUE' | 'FALSE';
type RoomState = any;

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function getSupabase(): any {
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.');
  }
  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function randomToken() {
  return crypto.randomBytes(24).toString('hex');
}

function randomId(prefix: string) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function randomRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return code;
}

function appendActivity(room: RoomState, type: string, message: string, extra: any = {}) {
  room.activityLog.unshift({
    id: randomId('act'),
    timestamp: Date.now(),
    type,
    message,
    ...extra,
  });
  room.activityLog = room.activityLog.slice(0, 5000);
}

function currentQuestion(room: RoomState) {
  return room.questions[Math.min(Math.max(room.currentQuestionIndex, 0), room.questions.length - 1)] ?? null;
}

function normalizeExpiredRound(room: RoomState): boolean {
  if (
    room.roundStatus === 'active' &&
    typeof room.roundEndsAt === 'number' &&
    Date.now() >= room.roundEndsAt
  ) {
    const question = currentQuestion(room);
    const questionNumber = room.currentQuestionIndex + 1;
    if (question) {
      for (const student of room.students) {
        const result = student.results?.[question.id];
        if (student.status === 'active' && !result) {
          student.status = 'eliminated';
          student.streak = 0;
          student.eliminatedOnQuestion = questionNumber;
          student.eliminatedChoice = 'TIMEOUT';
          student.eliminationReason = '15s shot clock expired';
          student.results ??= {};
          student.results[question.id] = {
            status: 'eliminated',
            choice: 'TIMEOUT',
            answeredAt: Date.now(),
            questionNumber,
          };
          appendActivity(room, 'eliminate_timeout', `${student.name} was eliminated on Q${questionNumber} (time expired)`, {
            studentName: student.name,
            questionNumber,
          });
        }
      }
    }
    room.roundStatus = 'ended';
    room.roundEndsAt = null;
    room.pausedRemainingMs = null;
    room.revealAnswer = false;
    appendActivity(room, 'round_end', `Question ${questionNumber} ended (15.0s elapsed)`, { questionNumber });
    return true;
  }
  return false;
}

async function loadRoom(supabase: any, roomCode: string) {
  const { data, error } = await supabase
    .from('quiz_rooms')
    .select('room_code,host_token,state')
    .eq('room_code', roomCode)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (normalizeExpiredRound(data.state)) {
    await saveRoom(supabase, roomCode, data.state);
  }
  return data as { room_code: string; host_token: string; state: RoomState };
}

async function saveRoom(supabase: any, roomCode: string, state: RoomState) {
  const { error } = await supabase
    .from('quiz_rooms')
    .update({ state, updated_at: new Date().toISOString() })
    .eq('room_code', roomCode);
  if (error) throw error;
}

function createInitialRoom(roomCode: string, hostToken: string) {
  const defaults = [
    ['Honeybees can recognize human faces using pattern configuration.', 'TRUE'],
    ['The Great Wall of China is visible to the naked eye from low Earth orbit.', 'FALSE'],
    ['An octopus has three hearts and copper-based blue blood.', 'TRUE'],
    ['Lightning never strikes the same location twice.', 'FALSE'],
    ['A day on Venus is longer than a year on Venus.', 'TRUE'],
    ['Bananas grow on trees with woody trunks.', 'FALSE'],
  ] as const;
  return {
    roomCode,
    hostToken,
    createdAt: Date.now(),
    questions: defaults.map(([statement, answer]) => ({ id: randomId('q'), statement, answer })),
    currentQuestionIndex: 0,
    roundStatus: 'waiting',
    roundStartedAt: null,
    roundEndsAt: null,
    pausedRemainingMs: null,
    revealAnswer: false,
    quizFinished: false,
    hostPasswordSalt: null as string | null,
    hostPasswordHash: null as string | null,
    students: [] as any[],
    activityLog: [] as any[],
  };
}

function hostPayload(room: RoomState) {
  const question = currentQuestion(room);
  const revealedAnswer =
    room.roundStatus === 'ended' && room.revealAnswer && question ? question.answer : null;
  return {
    type: 'host:state',
    serverNow: Date.now(),
    roomCode: room.roomCode,
    currentQuestionIndex: room.currentQuestionIndex,
    currentQuestionNumber: room.questions.length ? room.currentQuestionIndex + 1 : 0,
    totalQuestions: room.questions.length,
    roundStatus: room.roundStatus,
    roundEndsAt: room.roundEndsAt,
    pausedRemainingMs: room.pausedRemainingMs,
    roundDurationMs: ROUND_DURATION_MS,
    revealAnswer: room.roundStatus === 'ended' ? room.revealAnswer : false,
    hostPasswordConfigured: Boolean(room.hostPasswordSalt && room.hostPasswordHash),
    revealedAnswer,
    quizFinished: room.quizFinished,
    currentQuestion: question ? { id: question.id, statement: question.statement } : null,
    questions: room.questions.map((q: any, index: number) => ({
      id: q.id,
      index,
      statement: q.statement,
    })),
    students: room.students.map((student: any) => {
      const current = question ? student.results?.[question.id] : undefined;
      const liveStatus =
        student.status === 'eliminated'
          ? 'eliminated'
          : current?.status === 'passed'
            ? 'passed'
            : 'pending';
      const matrix: Record<string, any> = {};
      for (const q of room.questions) {
        if (student.results?.[q.id]) matrix[q.id] = student.results[q.id];
      }
      return { ...student, autoScaleUsed: Boolean(student.autoScaleUsed), liveStatus, matrix };
    }),
    activityLog: room.activityLog,
  };
}

function studentPayload(room: RoomState, student: any) {
  const question = currentQuestion(room);
  const result = question ? student.results?.[question.id] : undefined;
  const currentRoundStatus =
    student.status === 'eliminated'
      ? 'eliminated'
      : result?.status === 'passed'
        ? 'passed'
        : 'pending';
  return {
    type: 'student:state',
    serverNow: Date.now(),
    roomCode: room.roomCode,
    totalQuestions: room.questions.length,
    currentQuestionNumber: room.questions.length ? room.currentQuestionIndex + 1 : 0,
    roundStatus: room.roundStatus,
    roundEndsAt: room.roundEndsAt,
    pausedRemainingMs: room.pausedRemainingMs,
    roundDurationMs: ROUND_DURATION_MS,
    quizFinished: room.quizFinished,
    student: {
      id: student.id,
      name: student.name,
      status: student.status,
      streak: student.streak,
      eliminatedOnQuestion: student.eliminatedOnQuestion,
      eliminatedChoice: student.eliminatedChoice,
      eliminationReason: student.eliminationReason,
      autoScaleAvailable:
        student.status === 'eliminated' &&
        student.eliminationReason === 'Incorrect answer' &&
        !student.autoScaleUsed,
      autoScaleUsed: Boolean(student.autoScaleUsed),
      currentRoundStatus,
      currentRoundChoice:
        result?.choice === 'TRUE' || result?.choice === 'FALSE' ? result.choice : null,
      currentRoundAutoScaled: Boolean(result?.autoScaled),
    },
  };
}

function hashHostPassword(password: string, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyHostPassword(password: string, salt: string, expectedHash: string) {
  const actualHash = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  return actualHash.length === expected.length && crypto.timingSafeEqual(actualHash, expected);
}

function bearer(req: VercelRequest) {
  const header = String(req.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function timingSafeEqual(a: string, b: string) {
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

function json(res: VercelResponse, status: number, body: any) {
  res.status(status).json(body);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const rawPath = Array.isArray(req.query.path) ? req.query.path.join('/') : String(req.query.path || '');
    const segments = rawPath.split('/').filter(Boolean);
    const supabase = getSupabase();

    if (req.method === 'POST' && segments.length === 1 && segments[0] === 'rooms') {
      let roomCode = randomRoomCode();
      let collision = await supabase.from('quiz_rooms').select('room_code').eq('room_code', roomCode).maybeSingle();
      while (collision.data) {
        roomCode = randomRoomCode();
        collision = await supabase.from('quiz_rooms').select('room_code').eq('room_code', roomCode).maybeSingle();
      }
      const password = typeof req.body?.hostPassword === 'string' ? req.body.hostPassword : '';
      if (password.length < 8 || password.length > 128) {
        return json(res, 400, { error: 'Host password must be between 8 and 128 characters.' });
      }
      const hostToken = randomToken();
      const state = createInitialRoom(roomCode, hostToken);
      const passwordHash = hashHostPassword(password);
      state.hostPasswordSalt = passwordHash.salt;
      state.hostPasswordHash = passwordHash.hash;
      const { error } = await supabase.from('quiz_rooms').insert({
        room_code: roomCode,
        host_token: hostToken,
        state,
      });
      if (error) throw error;
      return json(res, 201, { roomCode, hostToken });
    }

    if (segments[0] !== 'rooms' || !segments[1]) {
      return json(res, 404, { error: 'API endpoint not found.' });
    }
    const roomCode = segments[1].toUpperCase();
    const room = await loadRoom(supabase, roomCode);
    if (!room) return json(res, 404, { error: 'Room not found.' });
    const state = room.state;

    if (req.method === 'POST' && segments[2] === 'host' && segments[3] === 'login') {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (
        password.length > 128 ||
        !state.hostPasswordSalt ||
        !state.hostPasswordHash ||
        !verifyHostPassword(password, state.hostPasswordSalt, state.hostPasswordHash)
      ) {
        return json(res, 401, { error: 'Invalid room code or host password.' });
      }
      return json(res, 200, { roomCode, hostToken: room.host_token });
    }

    if (req.method === 'GET' && segments[2] === 'status') {
      return json(res, 200, {
        exists: true,
        roomCode,
        totalQuestions: state.questions.length,
        currentQuestionNumber: state.questions.length ? state.currentQuestionIndex + 1 : 0,
        roundStatus: state.roundStatus,
        quizFinished: state.quizFinished,
      });
    }

    if (req.method === 'GET' && segments[2] === 'host' && segments[3] === 'verify') {
      if (!timingSafeEqual(bearer(req), room.host_token)) {
        return json(res, 401, { error: 'Unauthorized host token.' });
      }
      return json(res, 200, { valid: true, roomCode });
    }

    if (req.method === 'GET' && segments[2] === 'host' && segments[3] === 'state') {
      if (!timingSafeEqual(bearer(req), room.host_token)) {
        return json(res, 401, { error: 'Unauthorized host token.' });
      }
      return json(res, 200, hostPayload(state));
    }

    if (req.method === 'GET' && segments[2] === 'student' && segments[3] === 'state') {
      const token = bearer(req);
      const student = state.students.find((item: any) => timingSafeEqual(token, item.token));
      if (!student) return json(res, 401, { error: 'Invalid student session.' });
      return json(res, 200, studentPayload(state, student));
    }

    if (req.method === 'POST' && segments[2] === 'join') {
      const existingToken = typeof req.body?.studentToken === 'string' ? req.body.studentToken.trim() : '';
      if (existingToken) {
        const existing = state.students.find((item: any) => timingSafeEqual(existingToken, item.token));
        if (existing) {
          return json(res, 200, { studentToken: existing.token, state: studentPayload(state, existing) });
        }
      }
      const cleanName = typeof req.body?.name === 'string'
        ? req.body.name.trim().replace(/\s+/g, ' ').slice(0, 32)
        : '';
      if (!cleanName) return json(res, 400, { error: 'Please enter your name to join.' });
      const normalizedName = cleanName.toLowerCase();
      const duplicate = state.students.find((item: any) => item.normalizedName === normalizedName);
      if (duplicate) {
        return json(res, 409, {
          error: duplicate.status === 'eliminated'
            ? 'This player name has already been eliminated from this session.'
            : 'That name is already taken in this room. Try adding an initial.',
        });
      }
      const student = {
        id: randomId('stu'),
        token: randomToken(),
        name: cleanName,
        normalizedName,
        joinedAt: Date.now(),
        status: 'active',
        streak: 0,
        autoScaleUsed: false,
        eliminatedOnQuestion: null,
        eliminatedChoice: null,
        eliminationReason: null,
        results: {},
      };
      state.students.push(student);
      appendActivity(state, 'join', `${cleanName} joined the arena`, { studentName: cleanName });
      await saveRoom(supabase, roomCode, state);
      return json(res, 201, { studentToken: student.token, state: studentPayload(state, student) });
    }

    if (req.method === 'POST' && segments[2] === 'answer') {
      const token = bearer(req);
      const student = state.students.find((item: any) => timingSafeEqual(token, item.token));
      if (!student) return json(res, 401, { error: 'Invalid student session.' });
      const choice = req.body?.choice;
      if (choice !== 'TRUE' && choice !== 'FALSE') {
        return json(res, 400, { error: 'Answer must be TRUE or FALSE.' });
      }
      if (student.status === 'eliminated') {
        return json(res, 400, { error: 'Your session is permanently eliminated from this quiz.', state: studentPayload(state, student) });
      }
      if (state.roundStatus !== 'active' || !state.roundEndsAt) {
        return json(res, 400, { error: 'The 15-second round is not currently active.', state: studentPayload(state, student) });
      }
      if (Date.now() > state.roundEndsAt + 250) {
        return json(res, 400, { error: 'Time has expired for this question.', state: studentPayload(state, student) });
      }
      const question = currentQuestion(state);
      if (!question) return json(res, 400, { error: 'No active question.' });
      student.results ??= {};
      if (student.results[question.id]) {
        return json(res, 400, { error: 'Answer already submitted for this question.', state: studentPayload(state, student) });
      }
      const questionNumber = state.currentQuestionIndex + 1;
      if (choice === question.answer) {
        student.streak += 1;
        student.results[question.id] = { status: 'passed', choice, answeredAt: Date.now(), questionNumber };
        appendActivity(state, 'pass', `${student.name} passed Q${questionNumber} (streak: ${student.streak})`, { studentName: student.name, questionNumber });
      } else {
        student.status = 'eliminated';
        student.streak = 0;
        student.eliminatedOnQuestion = questionNumber;
        student.eliminatedQuestionId = question.id;
        student.eliminatedChoice = choice;
        student.eliminationReason = 'Incorrect answer';
        student.results[question.id] = { status: 'eliminated', choice, answeredAt: Date.now(), questionNumber };
        appendActivity(state, 'eliminate_wrong', `${student.name} was eliminated on Q${questionNumber} (answered ${choice})`, { studentName: student.name, questionNumber });
      }
      await saveRoom(supabase, roomCode, state);
      return json(res, 200, { ok: true, state: studentPayload(state, student) });
    }

    if (req.method === 'POST' && segments[2] === 'auto-scale') {
      const token = bearer(req);
      const student = state.students.find((item: any) => timingSafeEqual(token, item.token));
      if (!student) return json(res, 401, { error: 'Invalid student session.' });
      if (student.autoScaleUsed) {
        return json(res, 400, { error: 'Auto Scale has already been used for this quiz.', state: studentPayload(state, student) });
      }
      if (student.status !== 'eliminated' || student.eliminationReason !== 'Incorrect answer') {
        return json(res, 400, { error: 'Auto Scale is only available after an incorrect answer.', state: studentPayload(state, student) });
      }

      const questionId =
        student.eliminatedQuestionId ??
        state.questions[Number(student.eliminatedOnQuestion) - 1]?.id;
      const result = questionId ? student.results?.[questionId] : undefined;
      if (!result || result.status !== 'eliminated' || (result.choice !== 'TRUE' && result.choice !== 'FALSE')) {
        return json(res, 400, { error: 'The incorrect answer could not be found for Auto Scale.', state: studentPayload(state, student) });
      }

      result.status = 'passed';
      result.autoScaled = true;
      student.autoScaleUsed = true;
      student.status = 'active';
      student.eliminatedOnQuestion = null;
      student.eliminatedQuestionId = null;
      student.eliminatedChoice = null;
      student.eliminationReason = null;
      student.streak = Object.values(student.results).filter((entry: any) => entry.status === 'passed').length;
      appendActivity(
        state,
        'auto_scale',
        `${student.name} used Auto Scale on Q${result.questionNumber} (original answer ${result.choice} preserved)`,
        { studentName: student.name, questionNumber: result.questionNumber }
      );
      await saveRoom(supabase, roomCode, state);
      return json(res, 200, { ok: true, state: studentPayload(state, student) });
    }

    if (segments[2] === 'host') {
      if (!timingSafeEqual(bearer(req), room.host_token)) {
        return json(res, 401, { error: 'Unauthorized host token.' });
      }
      const action = segments[3];

      if (req.method === 'POST' && action === 'set-password') {
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        if (password.length < 8 || password.length > 128) {
          return json(res, 400, { error: 'Host password must be between 8 and 128 characters.' });
        }
        const passwordHash = hashHostPassword(password);
        state.hostPasswordSalt = passwordHash.salt;
        state.hostPasswordHash = passwordHash.hash;
        await saveRoom(supabase, roomCode, state);
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'start-round') {
        if (!state.questions.length) return json(res, 400, { error: 'Add at least one True/False question first.' });
        if (state.roundStatus !== 'waiting') return json(res, 400, { error: 'Timer can only be started from a waiting question.' });
        if (state.quizFinished) return json(res, 400, { error: 'Quiz has finished. Reset session to play again.' });
        const now = Date.now();
        state.roundStatus = 'active';
        state.roundStartedAt = now;
        state.roundEndsAt = now + ROUND_DURATION_MS;
        state.pausedRemainingMs = null;
        state.revealAnswer = false;
        appendActivity(state, 'round_start', `Question ${state.currentQuestionIndex + 1} started (15.0s shot clock)`, { questionNumber: state.currentQuestionIndex + 1 });
        await saveRoom(supabase, roomCode, state);
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'pause-round') {
        if (state.roundStatus !== 'active' || !state.roundEndsAt) return json(res, 400, { error: 'No active round to hold.' });
        state.pausedRemainingMs = Math.max(0, state.roundEndsAt - Date.now());
        state.roundStatus = 'paused';
        state.roundEndsAt = null;
        appendActivity(state, 'round_pause', `Question ${state.currentQuestionIndex + 1} timer held`, { questionNumber: state.currentQuestionIndex + 1 });
        await saveRoom(supabase, roomCode, state);
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'resume-round') {
        if (state.roundStatus !== 'paused') return json(res, 400, { error: 'Round is not currently held.' });
        const remaining = Math.max(200, state.pausedRemainingMs ?? ROUND_DURATION_MS);
        state.roundStatus = 'active';
        state.roundEndsAt = Date.now() + remaining;
        state.pausedRemainingMs = null;
        appendActivity(state, 'round_resume', `Question ${state.currentQuestionIndex + 1} timer resumed`, { questionNumber: state.currentQuestionIndex + 1 });
        await saveRoom(supabase, roomCode, state);
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'end-round') {
        if (state.roundStatus !== 'active' && state.roundStatus !== 'paused') {
          return json(res, 400, { error: 'No active or held round to stop.' });
        }
        state.roundStatus = 'ended';
        state.roundEndsAt = null;
        state.pausedRemainingMs = null;
        state.revealAnswer = false;
        appendActivity(state, 'round_end', `Question ${state.currentQuestionIndex + 1} stopped by host`, { questionNumber: state.currentQuestionIndex + 1 });
        await saveRoom(supabase, roomCode, state);
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'next-question') {
        if (state.roundStatus === 'active') return json(res, 400, { error: 'Hold or stop the active timer before moving to the next question.' });
        state.revealAnswer = false;
        state.roundEndsAt = null;
        state.roundStartedAt = null;
        state.pausedRemainingMs = null;
        if (state.currentQuestionIndex < state.questions.length - 1) {
          state.currentQuestionIndex += 1;
          state.roundStatus = 'waiting';
          state.quizFinished = false;
        } else {
          state.quizFinished = true;
          state.roundStatus = 'ended';
        }
        await saveRoom(supabase, roomCode, state);
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'toggle-reveal') {
        if (state.roundStatus !== 'ended') return json(res, 400, { error: 'Answer reveal is only permitted after the current round has ended.' });
        state.revealAnswer = !state.revealAnswer;
        await saveRoom(supabase, roomCode, state);
        return json(res, 200, { ok: true, revealAnswer: state.revealAnswer });
      }

      if (req.method === 'POST' && action === 'reset-session') {
        state.currentQuestionIndex = 0;
        state.roundStatus = 'waiting';
        state.roundStartedAt = null;
        state.roundEndsAt = null;
        state.pausedRemainingMs = null;
        state.revealAnswer = false;
        state.quizFinished = false;
        if (Boolean(req.body?.clearStudents)) {
          state.students = [];
        } else {
          for (const student of state.students) {
            student.status = 'active';
            student.streak = 0;
            student.eliminatedOnQuestion = null;
            student.eliminatedChoice = null;
            student.eliminationReason = null;
            student.eliminatedQuestionId = null;
            student.autoScaleUsed = false;
            student.results = {};
          }
        }
        appendActivity(state, 'session_reset', req.body?.clearStudents ? 'Host cleared the session roster' : 'Host restarted the quiz');
        await saveRoom(supabase, roomCode, state);
        return json(res, 200, { ok: true });
      }

      if (action === 'questions') {
        if (req.method === 'POST' && segments.length === 4) {
          const statement = typeof req.body?.statement === 'string' ? req.body.statement.trim() : '';
          const answer = req.body?.answer;
          if (!statement) return json(res, 400, { error: 'Question statement is required.' });
          if (answer !== 'TRUE' && answer !== 'FALSE') return json(res, 400, { error: 'Answer must be TRUE or FALSE.' });
          const question = { id: randomId('q'), statement, answer };
          state.questions.push(question);
          if (state.quizFinished) {
            state.quizFinished = false;
            state.currentQuestionIndex = state.questions.length - 1;
            state.roundStatus = 'waiting';
          }
          await saveRoom(supabase, roomCode, state);
          return json(res, 201, { ok: true, id: question.id });
        }
        if (req.method === 'POST' && segments[4] === 'bulk') {
          const lines = String(req.body?.text || '').split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean);
          const parsed: any[] = [];
          for (const line of lines) {
            const parts = line.split('|');
            if (parts.length < 2) continue;
            const rawAnswer = parts.pop()?.trim().toUpperCase();
            const statement = parts.join('|').trim();
            if (statement && (rawAnswer === 'TRUE' || rawAnswer === 'T')) parsed.push({ statement, answer: 'TRUE' });
            if (statement && (rawAnswer === 'FALSE' || rawAnswer === 'F')) parsed.push({ statement, answer: 'FALSE' });
          }
          if (!parsed.length) return json(res, 400, { error: 'No valid lines found. Format each line as: Statement | TRUE or Statement | FALSE' });
          const questions = parsed.map((item) => ({ id: randomId('q'), ...item }));
          if (Boolean(req.body?.replaceAll)) {
            if (state.roundStatus === 'active' || state.roundStatus === 'paused') return json(res, 400, { error: 'Stop the current round before replacing all questions.' });
            state.questions = questions;
            state.currentQuestionIndex = 0;
            state.roundStatus = 'waiting';
            state.revealAnswer = false;
            state.quizFinished = false;
          } else {
            state.questions.push(...questions);
          }
          await saveRoom(supabase, roomCode, state);
          return json(res, 201, { ok: true, addedCount: questions.length });
        }
        if (req.method === 'POST' && segments[4] === 'reorder') {
          const questionId = req.body?.questionId;
          const idx = state.questions.findIndex((item: any) => item.id === questionId);
          if (idx < 0) return json(res, 404, { error: 'Question not found.' });
          const target = req.body?.direction === 'up' ? idx - 1 : req.body?.direction === 'down' ? idx + 1 : -1;
          if (target >= 0 && target < state.questions.length) {
            const [moved] = state.questions.splice(idx, 1);
            state.questions.splice(target, 0, moved);
            const activeId = currentQuestion(state)?.id;
            if (activeId) state.currentQuestionIndex = state.questions.findIndex((item: any) => item.id === activeId);
          }
          await saveRoom(supabase, roomCode, state);
          return json(res, 200, { ok: true });
        }
        if (segments.length >= 5) {
          const questionId = segments[4];
          const question = state.questions.find((item: any) => item.id === questionId);
          if (!question) return json(res, 404, { error: 'Question not found.' });
          if (req.method === 'GET' && segments[5] === 'answer') {
            if (state.roundStatus === 'active') return json(res, 403, { error: 'Hidden answers cannot be inspected while a 15-second round is active.' });
            return json(res, 200, { id: question.id, answer: question.answer });
          }
          if (req.method === 'PATCH') {
            if (typeof req.body?.statement === 'string') {
              const statement = req.body.statement.trim();
              if (!statement) return json(res, 400, { error: 'Statement cannot be empty.' });
              question.statement = statement;
            }
            if (req.body?.toggleAnswer === true) question.answer = question.answer === 'TRUE' ? 'FALSE' : 'TRUE';
            await saveRoom(supabase, roomCode, state);
            return json(res, 200, { ok: true });
          }
          if (req.method === 'DELETE') {
            if (state.questions.length <= 1) return json(res, 400, { error: 'Quiz must have at least one question.' });
            if (state.roundStatus === 'active' && state.currentQuestionIndex === state.questions.findIndex((item: any) => item.id === questionId)) {
              return json(res, 400, { error: 'Cannot delete the active question while timer is running.' });
            }
            const idx = state.questions.findIndex((item: any) => item.id === questionId);
            state.questions.splice(idx, 1);
            if (state.currentQuestionIndex >= state.questions.length) state.currentQuestionIndex = state.questions.length - 1;
            await saveRoom(supabase, roomCode, state);
            return json(res, 200, { ok: true });
          }
        }
      }

      if (action === 'students' && segments[4]) {
        const student = state.students.find((item: any) => item.id === segments[4]);
        if (!student) return json(res, 404, { error: 'Student not found.' });
        if (req.method === 'POST' && segments[5] === 'eliminate') {
          if (student.status !== 'eliminated') {
            student.status = 'eliminated';
            student.streak = 0;
            student.eliminatedOnQuestion = state.currentQuestionIndex + 1;
            student.eliminatedChoice = 'HOST_OVERRIDE';
            student.eliminationReason = 'Eliminated by host override';
            appendActivity(state, 'eliminate_host', `Host manually eliminated ${student.name}`, { studentName: student.name, questionNumber: state.currentQuestionIndex + 1 });
          }
          await saveRoom(supabase, roomCode, state);
          return json(res, 200, { ok: true });
        }
        if (req.method === 'POST' && segments[5] === 'restore') {
          student.status = 'active';
          student.eliminatedOnQuestion = null;
          student.eliminatedChoice = null;
          student.eliminationReason = null;
          let streak = 0;
          for (const question of state.questions) {
            if (student.results?.[question.id]?.status === 'passed') streak += 1;
          }
          student.streak = streak;
          appendActivity(state, 'restore_host', `Host restored ${student.name}`, { studentName: student.name });
          await saveRoom(supabase, roomCode, state);
          return json(res, 200, { ok: true });
        }
        if (req.method === 'DELETE') {
          state.students = state.students.filter((item: any) => item.id !== segments[4]);
          await saveRoom(supabase, roomCode, state);
          return json(res, 200, { ok: true });
        }
      }

      return json(res, 404, { error: 'Host endpoint not found.' });
    }

    return json(res, 404, { error: 'API endpoint not found.' });
  } catch (error: any) {
    console.error(error);
    return json(res, 500, { error: error instanceof Error ? error.message : 'Server error.' });
  }
}
