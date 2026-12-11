import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ROUND_DURATION_MS = 15000;

type AnswerChoice = 'TRUE' | 'FALSE';
type RoundStatus = 'waiting' | 'active' | 'paused' | 'ended';
type StudentStatus = 'active' | 'eliminated';
type EliminationChoice = AnswerChoice | 'TIMEOUT' | 'HOST_OVERRIDE';

interface QuestionRecord {
  id: string;
  statement: string;
  answer: AnswerChoice;
}

interface QuestionResult {
  status: 'passed' | 'eliminated';
  choice: EliminationChoice;
  answeredAt: number;
  questionNumber: number;
  autoScaled?: boolean;
}

interface StudentRecord {
  id: string;
  token: string;
  name: string;
  normalizedName: string;
  joinedAt: number;
  status: StudentStatus;
  streak: number;
  autoScaleUsed: boolean;
  eliminatedOnQuestion: number | null;
  eliminatedQuestionId: string | null;
  eliminatedChoice: EliminationChoice | null;
  eliminationReason: string | null;
  results: Record<string, QuestionResult>;
}

interface ActivityEntry {
  id: string;
  timestamp: number;
  type:
    | 'join'
    | 'pass'
    | 'eliminate_wrong'
    | 'eliminate_timeout'
    | 'eliminate_host'
    | 'restore_host'
    | 'auto_scale'
    | 'round_start'
    | 'round_pause'
    | 'round_resume'
    | 'round_end'
    | 'session_reset';
  message: string;
  studentName?: string;
  questionNumber?: number;
}

interface QuizRoom {
  roomCode: string;
  hostToken: string;
  hostPasswordSalt: string;
  hostPasswordHash: string;
  createdAt: number;
  questions: QuestionRecord[];
  currentQuestionIndex: number;
  roundStatus: RoundStatus;
  roundStartedAt: number | null;
  roundEndsAt: number | null;
  pausedRemainingMs: number | null;
  revealAnswer: boolean;
  quizFinished: boolean;
  students: Map<string, StudentRecord>;
  activityLog: ActivityEntry[];
  roundTimerHandle: ReturnType<typeof setTimeout> | null;
  hostSockets: Set<WebSocket>;
  studentSockets: Map<string, Set<WebSocket>>;
}

const DEFAULT_QUESTIONS: Array<{ statement: string; answer: AnswerChoice }> = [
  {
    statement: 'Honeybees can recognize human faces using pattern configuration.',
    answer: 'TRUE',
  },
  {
    statement: 'The Great Wall of China is visible to the naked eye from low Earth orbit.',
    answer: 'FALSE',
  },
  {
    statement: 'An octopus has three hearts and copper-based blue blood.',
    answer: 'TRUE',
  },
  {
    statement: 'Lightning never strikes the same location twice.',
    answer: 'FALSE',
  },
  {
    statement: 'A day on Venus is longer than a year on Venus.',
    answer: 'TRUE',
  },
  {
    statement: 'Bananas grow on trees with woody trunks.',
    answer: 'FALSE',
  },
];

const rooms = new Map<string, QuizRoom>();
let roomDatabase: SupabaseClient | null = null;

interface RoomPersistenceWaiter {
  version: number;
  resolve: () => void;
  reject: (error: Error) => void;
}

interface RoomPersistenceQueue {
  version: number;
  savedVersion: number;
  failedVersion: number;
  running: boolean;
  waiters: RoomPersistenceWaiter[];
}

const roomPersistenceQueues = new Map<string, RoomPersistenceQueue>();

function configureRoomPersistence(): void {
  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    process.env.RENDER === 'true' ||
    Boolean(process.env.RENDER_SERVICE_ID);

  if (!url && !serviceRoleKey) {
    if (isProduction) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required in production.');
    }
    console.warn('Room persistence is disabled; local rooms will be lost when the server stops.');
    return;
  }
  if (!url || !serviceRoleKey) {
    throw new Error('Both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.');
  }

  roomDatabase = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function serializeRoom(room: QuizRoom) {
  return {
    roomCode: room.roomCode,
    hostToken: room.hostToken,
    hostPasswordSalt: room.hostPasswordSalt,
    hostPasswordHash: room.hostPasswordHash,
    createdAt: room.createdAt,
    questions: room.questions,
    currentQuestionIndex: room.currentQuestionIndex,
    roundStatus: room.roundStatus,
    roundStartedAt: room.roundStartedAt,
    roundEndsAt: room.roundEndsAt,
    pausedRemainingMs: room.pausedRemainingMs,
    revealAnswer: room.revealAnswer,
    quizFinished: room.quizFinished,
    students: Array.from(room.students.values()),
    activityLog: room.activityLog.slice(0, 5000),
  };
}

async function insertPersistedRoom(room: QuizRoom): Promise<void> {
  if (!roomDatabase) return;
  const { error } = await roomDatabase.from('quiz_rooms').insert({
    room_code: room.roomCode,
    host_token: room.hostToken,
    state: serializeRoom(room),
  });
  if (error) throw error;
}

function flushRoomPersistence(room: QuizRoom, queue: RoomPersistenceQueue): void {
  if (!roomDatabase || queue.running || queue.savedVersion >= queue.version) return;
  queue.running = true;

  void (async () => {
    try {
      while (queue.savedVersion < queue.version) {
        const targetVersion = queue.version;
        const { data, error } = await roomDatabase!
          .from('quiz_rooms')
          .update({
            host_token: room.hostToken,
            state: serializeRoom(room),
            updated_at: new Date().toISOString(),
          })
          .eq('room_code', room.roomCode)
          .select('room_code')
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error(`Room ${room.roomCode} disappeared during persistence.`);

        queue.savedVersion = targetVersion;
        const completed = queue.waiters.filter((waiter) => waiter.version <= targetVersion);
        queue.waiters = queue.waiters.filter((waiter) => waiter.version > targetVersion);
        completed.forEach((waiter) => waiter.resolve());
      }
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      queue.failedVersion = queue.version;
      const failed = queue.waiters;
      queue.waiters = [];
      failed.forEach((waiter) => waiter.reject(failure));
      console.error(`Room ${room.roomCode} persistence failed:`, failure);
    } finally {
      queue.running = false;
      if (queue.version > queue.failedVersion && queue.savedVersion < queue.version) {
        flushRoomPersistence(room, queue);
      }
    }
  })();
}

function persistRoom(room: QuizRoom): Promise<void> {
  if (!roomDatabase) return Promise.resolve();

  let queue = roomPersistenceQueues.get(room.roomCode);
  if (!queue) {
    queue = { version: 0, savedVersion: 0, failedVersion: 0, running: false, waiters: [] };
    roomPersistenceQueues.set(room.roomCode, queue);
  }

  const version = ++queue.version;
  const result = new Promise<void>((resolve, reject) => {
    queue!.waiters.push({ version, resolve, reject });
  });
  flushRoomPersistence(room, queue);
  return result;
}

function hydrateRoom(roomCode: string, hostToken: string, rawState: Record<string, any>): QuizRoom {
  const students = Array.isArray(rawState.students) ? rawState.students : [];
  const room: QuizRoom = {
    roomCode,
    hostToken,
    hostPasswordSalt: typeof rawState.hostPasswordSalt === 'string' ? rawState.hostPasswordSalt : '',
    hostPasswordHash: typeof rawState.hostPasswordHash === 'string' ? rawState.hostPasswordHash : '',
    createdAt: Number(rawState.createdAt) || Date.now(),
    questions: Array.isArray(rawState.questions) ? rawState.questions : [],
    currentQuestionIndex: Number(rawState.currentQuestionIndex) || 0,
    roundStatus: rawState.roundStatus ?? 'waiting',
    roundStartedAt: rawState.roundStartedAt ?? null,
    roundEndsAt: rawState.roundEndsAt ?? null,
    pausedRemainingMs: rawState.pausedRemainingMs ?? null,
    revealAnswer: Boolean(rawState.revealAnswer),
    quizFinished: Boolean(rawState.quizFinished),
    students: new Map(
      students.map((student: StudentRecord) => [
        student.id,
        {
          ...student,
          autoScaleUsed: Boolean(student.autoScaleUsed),
          eliminatedQuestionId: student.eliminatedQuestionId ?? null,
          results: student.results ?? {},
        },
      ])
    ),
    activityLog: Array.isArray(rawState.activityLog) ? rawState.activityLog.slice(0, 5000) : [],
    roundTimerHandle: null,
    hostSockets: new Set(),
    studentSockets: new Map(),
  };
  rooms.set(roomCode, room);
  return room;
}

async function restorePersistedRooms(): Promise<void> {
  if (!roomDatabase) return;

  const pageSize = 500;
  let offset = 0;
  let restored = 0;
  while (true) {
    const { data, error } = await roomDatabase
      .from('quiz_rooms')
      .select('room_code,host_token,state')
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    const rows = data ?? [];
    for (const row of rows) {
      const room = hydrateRoom(row.room_code, row.host_token, row.state ?? {});
      if (room.roundStatus !== 'active' || !room.roundEndsAt) continue;

      const remainingMs = room.roundEndsAt - Date.now();
      if (remainingMs <= 0) {
        finalizeRound(room, 'timeout');
        await persistRoom(room);
      } else {
        room.roundTimerHandle = setTimeout(() => {
          finalizeRound(room, 'timeout');
          void persistRoom(room).catch((error) =>
            console.error(`Failed to persist timed round for ${room.roomCode}:`, error)
          );
        }, remainingMs);
      }
    }
    restored += rows.length;
    if (rows.length < pageSize) break;
    offset += pageSize;
  }
  console.log(`Restored ${restored} rooms from Supabase.`);
}

function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function generateToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

function createRoom(hostPassword: string): QuizRoom {
  const roomCode = generateRoomCode();
  const hostPasswordSalt = crypto.randomBytes(16).toString('hex');
  const hostPasswordHash = crypto.scryptSync(hostPassword, hostPasswordSalt, 64).toString('hex');
  const room: QuizRoom = {
    roomCode,
    hostToken: generateToken(),
    hostPasswordSalt,
    hostPasswordHash,
    createdAt: Date.now(),
    questions: DEFAULT_QUESTIONS.map((q) => ({
      id: generateId('q'),
      statement: q.statement,
      answer: q.answer,
    })),
    currentQuestionIndex: 0,
    roundStatus: 'waiting',
    roundStartedAt: null,
    roundEndsAt: null,
    pausedRemainingMs: null,
    revealAnswer: false,
    quizFinished: false,
    students: new Map(),
    activityLog: [],
    roundTimerHandle: null,
    hostSockets: new Set(),
    studentSockets: new Map(),
  };
  rooms.set(roomCode, room);
  return room;
}

function appendActivity(
  room: QuizRoom,
  entry: Omit<ActivityEntry, 'id' | 'timestamp'>
): void {
  room.activityLog.unshift({
    id: generateId('act'),
    timestamp: Date.now(),
    ...entry,
  });
  if (room.activityLog.length > 5000) {
    room.activityLog.length = 5000;
  }
}

function getCurrentQuestion(room: QuizRoom): QuestionRecord | null {
  if (room.questions.length === 0) return null;
  const idx = Math.min(Math.max(room.currentQuestionIndex, 0), room.questions.length - 1);
  return room.questions[idx] ?? null;
}

function buildStudentPayload(room: QuizRoom, student: StudentRecord) {
  const currentQ = getCurrentQuestion(room);
  const currentResult = currentQ ? student.results[currentQ.id] : undefined;

  let currentRoundStatus: 'pending' | 'passed' | 'eliminated' = 'pending';
  if (student.status === 'eliminated') {
    currentRoundStatus = 'eliminated';
  } else if (currentResult?.status === 'passed') {
    currentRoundStatus = 'passed';
  }

  // ZERO-LEAKAGE GUARANTEE:
  // Never include question statements, full question array, or answer keys in student payloads.
  return {
    type: 'student:state',
    serverNow: Date.now(),
    roomCode: room.roomCode,
    totalQuestions: room.questions.length,
    currentQuestionNumber: room.questions.length > 0 ? room.currentQuestionIndex + 1 : 0,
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
      autoScaleUsed: student.autoScaleUsed,
      currentRoundStatus,
      currentRoundChoice:
        currentResult && (currentResult.choice === 'TRUE' || currentResult.choice === 'FALSE')
          ? currentResult.choice
          : null,
      currentRoundAutoScaled: Boolean(currentResult?.autoScaled),
    },
  };
}

function buildHostPayload(room: QuizRoom) {
  const currentQ = getCurrentQuestion(room);
  const revealedAnswer =
    room.roundStatus === 'ended' && room.revealAnswer && currentQ ? currentQ.answer : null;

  const studentsList = Array.from(room.students.values())
    .sort((a, b) => a.joinedAt - b.joinedAt)
    .map((s) => {
      const currentResult = currentQ ? s.results[currentQ.id] : undefined;
      let liveStatus: 'pending' | 'passed' | 'eliminated' = 'pending';
      if (s.status === 'eliminated') {
        liveStatus = 'eliminated';
      } else if (currentResult?.status === 'passed') {
        liveStatus = 'passed';
      }

      const matrix: Record<
        string,
        { status: 'passed' | 'eliminated'; choice: EliminationChoice; autoScaled?: boolean }
      > = {};
      for (const q of room.questions) {
        if (s.results[q.id]) {
          matrix[q.id] = {
            status: s.results[q.id].status,
            choice: s.results[q.id].choice,
            autoScaled: Boolean(s.results[q.id].autoScaled),
          };
        }
      }

      return {
        id: s.id,
        name: s.name,
        joinedAt: s.joinedAt,
        status: s.status,
        liveStatus,
        streak: s.streak,
        autoScaleUsed: s.autoScaleUsed,
        eliminatedOnQuestion: s.eliminatedOnQuestion,
        eliminatedChoice: s.eliminatedChoice,
        eliminationReason: s.eliminationReason,
        matrix,
      };
    });

  return {
    type: 'host:state',
    serverNow: Date.now(),
    roomCode: room.roomCode,
    currentQuestionIndex: room.currentQuestionIndex,
    currentQuestionNumber: room.questions.length > 0 ? room.currentQuestionIndex + 1 : 0,
    totalQuestions: room.questions.length,
    roundStatus: room.roundStatus,
    roundEndsAt: room.roundEndsAt,
    pausedRemainingMs: room.pausedRemainingMs,
    roundDurationMs: ROUND_DURATION_MS,
    revealAnswer: room.roundStatus === 'ended' ? room.revealAnswer : false,
    hostPasswordConfigured: Boolean(room.hostPasswordSalt && room.hostPasswordHash),
    revealedAnswer,
    quizFinished: room.quizFinished,
    currentQuestion: currentQ
      ? {
          id: currentQ.id,
          statement: currentQ.statement,
        }
      : null,
    // Keep question statements visible to host manager, but hide answer key during active/waiting rounds
    questions: room.questions.map((q, idx) => ({
      id: q.id,
      index: idx,
      statement: q.statement,
    })),
    students: studentsList,
    activityLog: room.activityLog,
  };
}

function sendJson(ws: WebSocket, data: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function broadcastRoomState(room: QuizRoom): void {
  const hostPayload = buildHostPayload(room);
  for (const ws of room.hostSockets) {
    sendJson(ws, hostPayload);
  }
  for (const [studentId, sockets] of room.studentSockets.entries()) {
    const student = room.students.get(studentId);
    if (!student) continue;
    const studentPayload = buildStudentPayload(room, student);
    for (const ws of sockets) {
      sendJson(ws, studentPayload);
    }
  }
}

function finalizeRound(room: QuizRoom, reason: 'timeout' | 'host_ended'): void {
  if (room.roundTimerHandle) {
    clearTimeout(room.roundTimerHandle);
    room.roundTimerHandle = null;
  }
  if (room.roundStatus !== 'active' && room.roundStatus !== 'paused') return;

  const currentQ = getCurrentQuestion(room);
  const questionNumber = room.currentQuestionIndex + 1;
  const now = Date.now();

  // Only eliminate unanswered students when the 15.0s timer naturally expires while active.
  // If the host stops/holds the round, unanswered students remain active and are NOT eliminated.
  if (reason === 'timeout' && currentQ) {
    for (const student of room.students.values()) {
      if (student.status === 'active' && !student.results[currentQ.id]) {
        student.status = 'eliminated';
        student.streak = 0;
        student.eliminatedOnQuestion = questionNumber;
        student.eliminatedChoice = 'TIMEOUT';
        student.eliminationReason = '15s shot clock expired';
        student.results[currentQ.id] = {
          status: 'eliminated',
          choice: 'TIMEOUT',
          answeredAt: now,
          questionNumber,
        };
        appendActivity(room, {
          type: 'eliminate_timeout',
          studentName: student.name,
          questionNumber,
          message: `${student.name} was eliminated on Q${questionNumber} (time expired)`,
        });
      }
    }
  }

  room.roundStatus = 'ended';
  room.roundEndsAt = null;
  room.pausedRemainingMs = null;
  room.revealAnswer = false;
  appendActivity(room, {
    type: 'round_end',
    questionNumber,
    message:
      reason === 'timeout'
        ? `Question ${questionNumber} ended (15.0s elapsed)`
        : `Question ${questionNumber} stopped by host (timer held — no timeout eliminations)`,
  });

  broadcastRoomState(room);
  void persistRoom(room).catch((error) =>
    console.error(`Failed to persist finalized round for ${room.roomCode}:`, error)
  );
}

function handleStudentAnswer(
  room: QuizRoom,
  student: StudentRecord,
  choice: AnswerChoice
): { ok: boolean; error?: string } {
  if (student.status === 'eliminated') {
    return { ok: false, error: 'Your session is permanently eliminated from this quiz.' };
  }
  if (room.roundStatus === 'paused') {
    return { ok: false, error: 'Timer is currently held by the host.' };
  }
  if (room.roundStatus !== 'active' || !room.roundEndsAt) {
    return { ok: false, error: 'The 15-second round is not currently active.' };
  }
  if (Date.now() > room.roundEndsAt + 250) {
    return { ok: false, error: 'Time has expired for this question.' };
  }
  const currentQ = getCurrentQuestion(room);
  if (!currentQ) {
    return { ok: false, error: 'No active question.' };
  }
  if (student.results[currentQ.id]) {
    return { ok: false, error: 'Answer already submitted for this question.' };
  }

  const questionNumber = room.currentQuestionIndex + 1;
  const now = Date.now();

  if (choice === currentQ.answer) {
    student.streak += 1;
    student.results[currentQ.id] = {
      status: 'passed',
      choice,
      answeredAt: now,
      questionNumber,
    };
    appendActivity(room, {
      type: 'pass',
      studentName: student.name,
      questionNumber,
      message: `${student.name} passed Q${questionNumber} (streak: ${student.streak})`,
    });
  } else {
    student.status = 'eliminated';
    student.streak = 0;
    student.eliminatedOnQuestion = questionNumber;
    student.eliminatedQuestionId = currentQ.id;
    student.eliminatedChoice = choice;
    student.eliminationReason = 'Incorrect answer';
    student.results[currentQ.id] = {
      status: 'eliminated',
      choice,
      answeredAt: now,
      questionNumber,
    };
    appendActivity(room, {
      type: 'eliminate_wrong',
      studentName: student.name,
      questionNumber,
      message: `${student.name} was eliminated on Q${questionNumber} (answered ${choice})`,
    });
  }

  broadcastRoomState(room);
  return { ok: true };
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

interface HostRequest extends Request {
  quizRoom?: QuizRoom;
}

function requireHostAuth(req: HostRequest, res: Response, next: NextFunction): void {
  const roomCode = String(req.params.roomCode || '').toUpperCase().trim();
  const room = rooms.get(roomCode);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token || !safeTokenEquals(token, room.hostToken)) {
    res.status(401).json({ error: 'Unauthorized host token.' });
    return;
  }
  req.quizRoom = room;
  next();
}

function parseBulkQuestions(rawText: string): Array<{ statement: string; answer: AnswerChoice }> {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parsed: Array<{ statement: string; answer: AnswerChoice }> = [];

  for (const line of lines) {
    const parts = line.split('|');
    if (parts.length < 2) continue;
    const rawAnswer = parts[parts.length - 1].trim().toUpperCase();
    const statement = parts.slice(0, -1).join('|').trim();
    if (!statement) continue;
    if (rawAnswer === 'TRUE' || rawAnswer === 'T') {
      parsed.push({ statement, answer: 'TRUE' });
    } else if (rawAnswer === 'FALSE' || rawAnswer === 'F') {
      parsed.push({ statement, answer: 'FALSE' });
    }
  }
  return parsed;
}

async function startServer() {
  configureRoomPersistence();
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));

  app.use('/api/rooms/:roomCode', (req, res, next) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase().trim();
    if (
      !roomDatabase ||
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      req.path.endsWith('/host/login')
    ) {
      next();
      return;
    }

    const sendJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.statusCode >= 400) return sendJson(body);
      const room = rooms.get(roomCode);
      if (!room) return sendJson(body);

      void persistRoom(room)
        .then(() => {
          if (!res.headersSent && !res.destroyed) sendJson(body);
        })
        .catch((error) => {
          console.error(`Failed to persist ${req.method} ${req.originalUrl}:`, error);
          if (!res.headersSent && !res.destroyed) {
            res.status(503);
            sendJson({ error: 'Room state could not be saved. Please retry.' });
          }
        });
      return res;
    }) as Response['json'];
    next();
  });

  app.get('/api/health', async (_req, res) => {
    if (!roomDatabase) {
      res.status(503).json({ status: 'unavailable', persistence: 'disabled' });
      return;
    }
    const { error } = await roomDatabase.from('quiz_rooms').select('room_code').limit(1);
    if (error) {
      console.error('Room persistence health check failed:', error);
      res.status(503).json({ status: 'unavailable', persistence: 'supabase' });
      return;
    }
    res.json({ status: 'ok', persistence: 'supabase' });
  });

  // Create a new quiz room
  app.post('/api/rooms', async (req, res) => {
    const hostPassword = typeof req.body?.hostPassword === 'string' ? req.body.hostPassword : '';
    if (hostPassword.length < 8 || hostPassword.length > 128) {
      res.status(400).json({ error: 'Host password must be between 8 and 128 characters.' });
      return;
    }
    const room = createRoom(hostPassword);
    try {
      await insertPersistedRoom(room);
    } catch (error) {
      rooms.delete(room.roomCode);
      console.error(`Failed to persist new room ${room.roomCode}:`, error);
      res.status(503).json({ error: 'Unable to save the new room. Please retry.' });
      return;
    }
    res.status(201).json({
      roomCode: room.roomCode,
      hostToken: room.hostToken,
    });
  });

  app.post('/api/rooms/:roomCode/host/login', (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (
      !room ||
      password.length > 128 ||
      !safeTokenEquals(
        crypto.scryptSync(password, room?.hostPasswordSalt ?? '', 64).toString('hex'),
        room?.hostPasswordHash ?? ''
      )
    ) {
      res.status(401).json({ error: 'Invalid room code or host password.' });
      return;
    }
    res.json({ roomCode, hostToken: room.hostToken });
  });

  // Check if host token is still valid for an existing room
  app.get('/api/rooms/:roomCode/host/verify', requireHostAuth, (req: HostRequest, res) => {
    res.json({ valid: true, roomCode: req.quizRoom!.roomCode });
  });

  app.post('/api/rooms/:roomCode/host/set-password', requireHostAuth, (req: HostRequest, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Host password must be between 8 and 128 characters.' });
      return;
    }
    const room = req.quizRoom!;
    room.hostPasswordSalt = crypto.randomBytes(16).toString('hex');
    room.hostPasswordHash = crypto.scryptSync(password, room.hostPasswordSalt, 64).toString('hex');
    broadcastRoomState(room);
    res.json({ ok: true });
  });

  // Public student-safe room check (NO question statements, NO answers)
  app.get('/api/rooms/:roomCode/status', (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    if (!room) {
      res.status(404).json({ error: 'Room not found. Check the room code on the host screen.' });
      return;
    }
    res.json({
      exists: true,
      roomCode: room.roomCode,
      totalQuestions: room.questions.length,
      currentQuestionNumber: room.questions.length > 0 ? room.currentQuestionIndex + 1 : 0,
      roundStatus: room.roundStatus,
      quizFinished: room.quizFinished,
    });
  });

  // Shared-state polling endpoints used by the Vercel and local frontend builds
  app.get('/api/rooms/:roomCode/host/state', requireHostAuth, (req: HostRequest, res) => {
    res.json(buildHostPayload(req.quizRoom!));
  });

  app.get('/api/rooms/:roomCode/student/state', (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    for (const student of room.students.values()) {
      if (token && safeTokenEquals(token, student.token)) {
        res.json(buildStudentPayload(room, student));
        return;
      }
    }
    res.status(401).json({ error: 'Invalid student session.' });
  });

  // Student join or reconnect
  app.post('/api/rooms/:roomCode/join', (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    if (!room) {
      res.status(404).json({ error: 'Quiz room not found. Check the code and try again.' });
      return;
    }

    const existingToken =
      typeof req.body?.studentToken === 'string' ? req.body.studentToken.trim() : '';

    if (existingToken) {
      for (const s of room.students.values()) {
        if (safeTokenEquals(existingToken, s.token)) {
          res.json({
            studentToken: s.token,
            state: buildStudentPayload(room, s),
          });
          return;
        }
      }
    }

    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const cleanName = rawName.replace(/\s+/g, ' ').slice(0, 32);
    if (cleanName.length < 1) {
      res.status(400).json({ error: 'Please enter your name to join.' });
      return;
    }

    const normalizedName = cleanName.toLowerCase();
    for (const existing of room.students.values()) {
      if (existing.normalizedName === normalizedName) {
        res.status(409).json({
          error:
            existing.status === 'eliminated'
              ? 'This player name has already been eliminated from this session.'
              : 'That name is already taken in this room. Try adding an initial.',
        });
        return;
      }
    }

    const student: StudentRecord = {
      id: generateId('stu'),
      token: generateToken(),
      name: cleanName,
      normalizedName,
      joinedAt: Date.now(),
      status: 'active',
      streak: 0,
      autoScaleUsed: false,
      eliminatedOnQuestion: null,
      eliminatedQuestionId: null,
      eliminatedChoice: null,
      eliminationReason: null,
      results: {},
    };
    room.students.set(student.id, student);
    appendActivity(room, {
      type: 'join',
      studentName: student.name,
      message: `${student.name} joined the arena`,
    });
    broadcastRoomState(room);

    res.status(201).json({
      studentToken: student.token,
      state: buildStudentPayload(room, student),
    });
  });

  // Student REST fallback for submitting answer
  app.post('/api/rooms/:roomCode/answer', (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Missing student token.' });
      return;
    }
    let student: StudentRecord | undefined;
    for (const s of room.students.values()) {
      if (safeTokenEquals(token, s.token)) {
        student = s;
        break;
      }
    }
    if (!student) {
      res.status(401).json({ error: 'Invalid student session.' });
      return;
    }

    const choice = req.body?.choice;
    if (choice !== 'TRUE' && choice !== 'FALSE') {
      res.status(400).json({ error: 'Answer must be TRUE or FALSE.' });
      return;
    }

    const result = handleStudentAnswer(room, student, choice);
    if (!result.ok) {
      res.status(400).json({ error: result.error, state: buildStudentPayload(room, student) });
      return;
    }
    res.json({ ok: true, state: buildStudentPayload(room, student) });
  });

  app.post('/api/rooms/:roomCode/auto-scale', (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const student = Array.from(room.students.values()).find((item) => safeTokenEquals(token, item.token));
    if (!student) {
      res.status(401).json({ error: 'Invalid student session.' });
      return;
    }
    if (student.autoScaleUsed) {
      res.status(400).json({
        error: 'Auto Scale has already been used for this quiz.',
        state: buildStudentPayload(room, student),
      });
      return;
    }
    if (
      student.status !== 'eliminated' ||
      student.eliminationReason !== 'Incorrect answer' ||
      !student.eliminatedQuestionId
    ) {
      res.status(400).json({
        error: 'Auto Scale is only available after an incorrect answer.',
        state: buildStudentPayload(room, student),
      });
      return;
    }
    const result = student.results[student.eliminatedQuestionId];
    if (!result || result.status !== 'eliminated' || (result.choice !== 'TRUE' && result.choice !== 'FALSE')) {
      res.status(400).json({
        error: 'The incorrect answer could not be found for Auto Scale.',
        state: buildStudentPayload(room, student),
      });
      return;
    }

    result.status = 'passed';
    result.autoScaled = true;
    student.autoScaleUsed = true;
    student.status = 'active';
    student.eliminatedOnQuestion = null;
    student.eliminatedQuestionId = null;
    student.eliminatedChoice = null;
    student.eliminationReason = null;
    student.streak = Object.values(student.results).filter((entry) => entry.status === 'passed').length;
    appendActivity(room, {
      type: 'auto_scale',
      studentName: student.name,
      questionNumber: result.questionNumber,
      message: `${student.name} used Auto Scale on Q${result.questionNumber} (original answer ${result.choice} preserved)`,
    });
    broadcastRoomState(room);
    res.json({ ok: true, state: buildStudentPayload(room, student) });
  });

  // Host: Round controls
  app.post('/api/rooms/:roomCode/host/start-round', requireHostAuth, (req: HostRequest, res) => {
    const room = req.quizRoom!;
    if (room.questions.length === 0) {
      res.status(400).json({ error: 'Add at least one True/False question first.' });
      return;
    }
    if (room.roundStatus !== 'waiting') {
      res.status(400).json({ error: 'Timer can only be started from a waiting question.' });
      return;
    }
    if (room.quizFinished) {
      res.status(400).json({ error: 'Quiz has finished. Reset session to play again.' });
      return;
    }

    const now = Date.now();
    room.roundStatus = 'active';
    room.roundStartedAt = now;
    room.roundEndsAt = now + ROUND_DURATION_MS;
    room.pausedRemainingMs = null;
    room.revealAnswer = false;

    if (room.roundTimerHandle) {
      clearTimeout(room.roundTimerHandle);
    }
    room.roundTimerHandle = setTimeout(() => {
      finalizeRound(room, 'timeout');
    }, ROUND_DURATION_MS);

    const qNum = room.currentQuestionIndex + 1;
    appendActivity(room, {
      type: 'round_start',
      questionNumber: qNum,
      message: `Question ${qNum} started (15.0s shot clock)`,
    });

    broadcastRoomState(room);
    res.json({ ok: true });
  });

  app.post('/api/rooms/:roomCode/host/pause-round', requireHostAuth, (req: HostRequest, res) => {
    const room = req.quizRoom!;
    if (room.roundStatus !== 'active' || !room.roundEndsAt) {
      res.status(400).json({ error: 'No active round to hold.' });
      return;
    }
    if (room.roundTimerHandle) {
      clearTimeout(room.roundTimerHandle);
      room.roundTimerHandle = null;
    }
    const remaining = Math.max(0, room.roundEndsAt - Date.now());
    room.roundStatus = 'paused';
    room.pausedRemainingMs = remaining;
    room.roundEndsAt = null;

    const qNum = room.currentQuestionIndex + 1;
    appendActivity(room, {
      type: 'round_pause',
      questionNumber: qNum,
      message: `Question ${qNum} timer held by host (${(remaining / 1000).toFixed(1)}s remaining)`,
    });

    broadcastRoomState(room);
    res.json({ ok: true });
  });

  app.post('/api/rooms/:roomCode/host/resume-round', requireHostAuth, (req: HostRequest, res) => {
    const room = req.quizRoom!;
    if (room.roundStatus !== 'paused') {
      res.status(400).json({ error: 'Round is not currently held.' });
      return;
    }
    const remaining = Math.max(200, room.pausedRemainingMs ?? ROUND_DURATION_MS);
    const now = Date.now();
    room.roundStatus = 'active';
    room.roundEndsAt = now + remaining;
    room.pausedRemainingMs = null;

    if (room.roundTimerHandle) {
      clearTimeout(room.roundTimerHandle);
    }
    room.roundTimerHandle = setTimeout(() => {
      finalizeRound(room, 'timeout');
    }, remaining);

    const qNum = room.currentQuestionIndex + 1;
    appendActivity(room, {
      type: 'round_resume',
      questionNumber: qNum,
      message: `Question ${qNum} timer resumed (${(remaining / 1000).toFixed(1)}s left)`,
    });

    broadcastRoomState(room);
    res.json({ ok: true });
  });

  app.post('/api/rooms/:roomCode/host/end-round', requireHostAuth, (req: HostRequest, res) => {
    const room = req.quizRoom!;
    if (room.roundStatus !== 'active' && room.roundStatus !== 'paused') {
      res.status(400).json({ error: 'No active or held round to stop.' });
      return;
    }
    finalizeRound(room, 'host_ended');
    res.json({ ok: true });
  });

  app.post('/api/rooms/:roomCode/host/next-question', requireHostAuth, (req: HostRequest, res) => {
    const room = req.quizRoom!;
    if (room.roundStatus === 'active') {
      res.status(400).json({ error: 'Hold or stop the active timer before moving to the next question.' });
      return;
    }
    if (room.roundTimerHandle) {
      clearTimeout(room.roundTimerHandle);
      room.roundTimerHandle = null;
    }
    room.revealAnswer = false;
    room.roundEndsAt = null;
    room.roundStartedAt = null;
    room.pausedRemainingMs = null;

    if (room.currentQuestionIndex < room.questions.length - 1) {
      room.currentQuestionIndex += 1;
      room.roundStatus = 'waiting';
      room.quizFinished = false;
    } else {
      room.quizFinished = true;
      room.roundStatus = 'ended';
    }

    broadcastRoomState(room);
    res.json({ ok: true });
  });

  app.post('/api/rooms/:roomCode/host/toggle-reveal', requireHostAuth, (req: HostRequest, res) => {
    const room = req.quizRoom!;
    if (room.roundStatus !== 'ended') {
      res.status(400).json({
        error: 'Answer reveal is only permitted after the current round has ended.',
      });
      return;
    }
    room.revealAnswer = !room.revealAnswer;
    broadcastRoomState(room);
    res.json({ ok: true, revealAnswer: room.revealAnswer });
  });

  app.post('/api/rooms/:roomCode/host/reset-session', requireHostAuth, (req: HostRequest, res) => {
    const room = req.quizRoom!;
    if (room.roundTimerHandle) {
      clearTimeout(room.roundTimerHandle);
      room.roundTimerHandle = null;
    }
    const clearStudents = Boolean(req.body?.clearStudents);
    room.currentQuestionIndex = 0;
    room.roundStatus = 'waiting';
    room.roundStartedAt = null;
    room.roundEndsAt = null;
    room.pausedRemainingMs = null;
    room.revealAnswer = false;
    room.quizFinished = false;

    if (clearStudents) {
      for (const sockets of room.studentSockets.values()) {
        for (const ws of sockets) {
          sendJson(ws, { type: 'student:kicked', reason: 'Host cleared the session roster.' });
          ws.close();
        }
      }
      room.students.clear();
      room.studentSockets.clear();
    } else {
      for (const s of room.students.values()) {
        s.status = 'active';
        s.streak = 0;
        s.eliminatedOnQuestion = null;
        s.eliminatedChoice = null;
        s.eliminationReason = null;
        s.eliminatedQuestionId = null;
        s.autoScaleUsed = false;
        s.results = {};
      }
    }

    appendActivity(room, {
      type: 'session_reset',
      message: clearStudents
        ? 'Host reset the session and cleared all contenders'
        : 'Host restarted the quiz for all connected contenders',
    });

    broadcastRoomState(room);
    res.json({ ok: true });
  });

  // Host: Question Manager APIs (supports before or during session)
  app.post('/api/rooms/:roomCode/host/questions', requireHostAuth, (req: HostRequest, res) => {
    const room = req.quizRoom!;
    const statement = typeof req.body?.statement === 'string' ? req.body.statement.trim() : '';
    const answer = req.body?.answer;
    if (!statement) {
      res.status(400).json({ error: 'Question statement is required.' });
      return;
    }
    if (answer !== 'TRUE' && answer !== 'FALSE') {
      res.status(400).json({ error: 'Answer must be TRUE or FALSE.' });
      return;
    }
    const q: QuestionRecord = {
      id: generateId('q'),
      statement,
      answer,
    };
    room.questions.push(q);
    if (room.quizFinished) {
      room.quizFinished = false;
      room.currentQuestionIndex = room.questions.length - 1;
      room.roundStatus = 'waiting';
    }
    broadcastRoomState(room);
    res.status(201).json({ ok: true, id: q.id });
  });

  app.post(
    '/api/rooms/:roomCode/host/questions/bulk',
    requireHostAuth,
    (req: HostRequest, res) => {
      const room = req.quizRoom!;
      const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
      const replaceAll = Boolean(req.body?.replaceAll);
      const parsed = parseBulkQuestions(rawText);
      if (parsed.length === 0) {
        res.status(400).json({
          error: 'No valid lines found. Format each line as: Statement | TRUE or Statement | FALSE',
        });
        return;
      }

      const newQuestions = parsed.map((item) => ({
        id: generateId('q'),
        statement: item.statement,
        answer: item.answer,
      }));

      if (replaceAll) {
        if (room.roundStatus === 'active' || room.roundStatus === 'paused') {
          res.status(400).json({ error: 'Stop the current round before replacing all questions.' });
          return;
        }
        room.questions = newQuestions;
        room.currentQuestionIndex = 0;
        room.roundStatus = 'waiting';
        room.roundEndsAt = null;
        room.pausedRemainingMs = null;
        room.revealAnswer = false;
        room.quizFinished = false;
      } else {
        room.questions.push(...newQuestions);
        if (room.quizFinished) {
          room.quizFinished = false;
          room.currentQuestionIndex = room.questions.length - newQuestions.length;
          room.roundStatus = 'waiting';
        }
      }

      broadcastRoomState(room);
      res.status(201).json({ ok: true, addedCount: newQuestions.length });
    }
  );

  app.patch(
    '/api/rooms/:roomCode/host/questions/:questionId',
    requireHostAuth,
    (req: HostRequest, res) => {
      const room = req.quizRoom!;
      const q = room.questions.find((item) => item.id === req.params.questionId);
      if (!q) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      if (typeof req.body?.statement === 'string') {
        const trimmed = req.body.statement.trim();
        if (!trimmed) {
          res.status(400).json({ error: 'Statement cannot be empty.' });
          return;
        }
        q.statement = trimmed;
      }
      if (req.body?.toggleAnswer === true) {
        q.answer = q.answer === 'TRUE' ? 'FALSE' : 'TRUE';
      } else if (req.body?.answer === 'TRUE' || req.body?.answer === 'FALSE') {
        q.answer = req.body.answer;
      }
      broadcastRoomState(room);
      res.json({ ok: true });
    }
  );

  // Explicit single-question answer peek strictly for Host inside Question Manager when round is NOT active
  app.get(
    '/api/rooms/:roomCode/host/questions/:questionId/answer',
    requireHostAuth,
    (req: HostRequest, res) => {
      const room = req.quizRoom!;
      const q = room.questions.find((item) => item.id === req.params.questionId);
      if (!q) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      if (room.roundStatus === 'active') {
        res.status(403).json({
          error: 'Hidden answers cannot be inspected while a 15-second round is active.',
        });
        return;
      }
      res.json({ id: q.id, answer: q.answer });
    }
  );

  app.post(
    '/api/rooms/:roomCode/host/questions/reorder',
    requireHostAuth,
    (req: HostRequest, res) => {
      const room = req.quizRoom!;
      const questionId = String(req.body?.questionId || '');
      const direction = req.body?.direction;
      const idx = room.questions.findIndex((q) => q.id === questionId);
      if (idx === -1) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      const targetIdx = direction === 'up' ? idx - 1 : direction === 'down' ? idx + 1 : -1;
      if (targetIdx < 0 || targetIdx >= room.questions.length) {
        res.json({ ok: true });
        return;
      }

      const activeQuestionId = getCurrentQuestion(room)?.id;
      const [moved] = room.questions.splice(idx, 1);
      room.questions.splice(targetIdx, 0, moved);

      if (activeQuestionId) {
        const newIdx = room.questions.findIndex((q) => q.id === activeQuestionId);
        if (newIdx !== -1) room.currentQuestionIndex = newIdx;
      }

      broadcastRoomState(room);
      res.json({ ok: true });
    }
  );

  app.delete(
    '/api/rooms/:roomCode/host/questions/:questionId',
    requireHostAuth,
    (req: HostRequest, res) => {
      const room = req.quizRoom!;
      if (room.questions.length <= 1) {
        res.status(400).json({ error: 'Quiz must have at least one question.' });
        return;
      }
      const idx = room.questions.findIndex((q) => q.id === req.params.questionId);
      if (idx === -1) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      if (room.roundStatus === 'active' && idx === room.currentQuestionIndex) {
        res.status(400).json({ error: 'Cannot delete the active question while timer is running.' });
        return;
      }

      room.questions.splice(idx, 1);
      if (room.currentQuestionIndex >= room.questions.length) {
        room.currentQuestionIndex = Math.max(0, room.questions.length - 1);
      } else if (idx < room.currentQuestionIndex) {
        room.currentQuestionIndex = Math.max(0, room.currentQuestionIndex - 1);
      }
      broadcastRoomState(room);
      res.json({ ok: true });
    }
  );

  // Host: Manual student override controls
  app.post(
    '/api/rooms/:roomCode/host/students/:studentId/eliminate',
    requireHostAuth,
    (req: HostRequest, res) => {
      const room = req.quizRoom!;
      const student = room.students.get(String(req.params.studentId));
      if (!student) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      if (student.status === 'eliminated') {
        res.json({ ok: true });
        return;
      }
      const qNum = room.currentQuestionIndex + 1;
      const currentQ = getCurrentQuestion(room);
      student.status = 'eliminated';
      student.streak = 0;
      student.eliminatedOnQuestion = qNum;
      student.eliminatedChoice = 'HOST_OVERRIDE';
      student.eliminationReason = 'Eliminated by host override';
      if (currentQ) {
        student.results[currentQ.id] = {
          status: 'eliminated',
          choice: 'HOST_OVERRIDE',
          answeredAt: Date.now(),
          questionNumber: qNum,
        };
      }
      appendActivity(room, {
        type: 'eliminate_host',
        studentName: student.name,
        questionNumber: qNum,
        message: `Host manually eliminated ${student.name} on Q${qNum}`,
      });
      broadcastRoomState(room);
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/rooms/:roomCode/host/students/:studentId/restore',
    requireHostAuth,
    (req: HostRequest, res) => {
      const room = req.quizRoom!;
      const student = room.students.get(String(req.params.studentId));
      if (!student) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      const prevElimQ = student.eliminatedOnQuestion;
      student.status = 'active';
      student.eliminatedOnQuestion = null;
      student.eliminatedChoice = null;
      student.eliminationReason = null;

      if (prevElimQ && room.questions[prevElimQ - 1]) {
        const failedQ = room.questions[prevElimQ - 1];
        student.results[failedQ.id] = {
          status: 'passed',
          choice: 'HOST_OVERRIDE',
          answeredAt: Date.now(),
          questionNumber: prevElimQ,
        };
      }
      // Recalculate streak
      let streak = 0;
      for (const q of room.questions) {
        if (student.results[q.id]?.status === 'passed') {
          streak += 1;
        }
      }
      student.streak = streak;

      appendActivity(room, {
        type: 'restore_host',
        studentName: student.name,
        questionNumber: prevElimQ ?? undefined,
        message: `Host restored ${student.name} back into the active quiz`,
      });
      broadcastRoomState(room);
      res.json({ ok: true });
    }
  );

  app.delete(
    '/api/rooms/:roomCode/host/students/:studentId',
    requireHostAuth,
    (req: HostRequest, res) => {
      const room = req.quizRoom!;
      const studentId = String(req.params.studentId);
      const student = room.students.get(studentId);
      if (!student) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      const sockets = room.studentSockets.get(studentId);
      if (sockets) {
        for (const ws of sockets) {
          sendJson(ws, { type: 'student:kicked', reason: 'Removed by host.' });
          ws.close();
        }
        room.studentSockets.delete(studentId);
      }
      room.students.delete(studentId);
      broadcastRoomState(room);
      res.json({ ok: true });
    }
  );

  // Vite dev middleware or production static build
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  await restorePersistedRooms();

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    let role: 'host' | 'student' | null = null;
    let boundRoom: QuizRoom | null = null;
    let boundStudentId: string | null = null;
    let isAlive = true;

    ws.on('pong', () => {
      isAlive = true;
    });

    const pingInterval = setInterval(() => {
      if (!isAlive) {
        ws.terminate();
        return;
      }
      isAlive = false;
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 25000);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'auth:host') {
          const roomCode = String(msg.roomCode || '').toUpperCase().trim();
          const hostToken = String(msg.hostToken || '').trim();
          const room = rooms.get(roomCode);
          if (!room || !hostToken || !safeTokenEquals(hostToken, room.hostToken)) {
            sendJson(ws, { type: 'auth:error', error: 'Invalid host credentials or expired room.' });
            return;
          }
          role = 'host';
          boundRoom = room;
          room.hostSockets.add(ws);
          sendJson(ws, buildHostPayload(room));
          return;
        }

        if (msg.type === 'auth:student') {
          const roomCode = String(msg.roomCode || '').toUpperCase().trim();
          const studentToken = String(msg.studentToken || '').trim();
          const room = rooms.get(roomCode);
          if (!room) {
            sendJson(ws, { type: 'auth:error', error: 'Room not found.' });
            return;
          }
          let matchedStudent: StudentRecord | undefined;
          for (const s of room.students.values()) {
            if (studentToken && safeTokenEquals(studentToken, s.token)) {
              matchedStudent = s;
              break;
            }
          }
          if (!matchedStudent) {
            sendJson(ws, { type: 'auth:error', error: 'Student session not found.' });
            return;
          }
          role = 'student';
          boundRoom = room;
          boundStudentId = matchedStudent.id;
          if (!room.studentSockets.has(matchedStudent.id)) {
            room.studentSockets.set(matchedStudent.id, new Set());
          }
          room.studentSockets.get(matchedStudent.id)!.add(ws);
          sendJson(ws, buildStudentPayload(room, matchedStudent));
          return;
        }

        if (msg.type === 'student:submit' && role === 'student' && boundRoom && boundStudentId) {
          const student = boundRoom.students.get(boundStudentId);
          if (!student) return;
          const choice = msg.choice;
          if (choice !== 'TRUE' && choice !== 'FALSE') return;
          const res = handleStudentAnswer(boundRoom, student, choice);
          if (!res.ok) {
            sendJson(ws, { type: 'student:error', error: res.error });
          } else {
            void persistRoom(boundRoom).catch((error) =>
              console.error(`Failed to persist WebSocket answer in ${boundRoom!.roomCode}:`, error)
            );
          }
        }
      } catch {
        // Ignore malformed JSON frames
      }
    });

    ws.on('close', () => {
      clearInterval(pingInterval);
      if (boundRoom && role === 'host') {
        boundRoom.hostSockets.delete(ws);
      } else if (boundRoom && role === 'student' && boundStudentId) {
        const set = boundRoom.studentSockets.get(boundStudentId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) {
            boundRoom.studentSockets.delete(boundStudentId);
          }
        }
      }
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Knockout Live server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
