export type AnswerChoice = 'TRUE' | 'FALSE';
export type RoundStatus = 'waiting' | 'active' | 'paused' | 'ended';
export type StudentStatus = 'active' | 'eliminated';
export type LiveRoundStatus = 'pending' | 'passed' | 'eliminated';
export type EliminationChoice = AnswerChoice | 'TIMEOUT' | 'HOST_OVERRIDE';

export interface HostQuestionItem {
  id: string;
  index: number;
  statement: string;
}

export interface HostStudentMatrixCell {
  status: 'passed' | 'eliminated';
  choice: EliminationChoice;
  autoScaled?: boolean;
}

export interface HostStudentItem {
  id: string;
  name: string;
  joinedAt: number;
  status: StudentStatus;
  liveStatus: LiveRoundStatus;
  streak: number;
  autoScaleUsed: boolean;
  eliminatedOnQuestion: number | null;
  eliminatedChoice: EliminationChoice | null;
  eliminationReason: string | null;
  matrix: Record<string, HostStudentMatrixCell>;
}

export interface ActivityEntry {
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
    | 'round_end'
    | 'session_reset';
  message: string;
  studentName?: string;
  questionNumber?: number;
}

export interface HostStatePayload {
  type: 'host:state';
  serverNow: number;
  roomCode: string;
  currentQuestionIndex: number;
  currentQuestionNumber: number;
  totalQuestions: number;
  roundStatus: RoundStatus;
  roundEndsAt: number | null;
  pausedRemainingMs: number | null;
  roundDurationMs: number;
  revealAnswer: boolean;
  hostPasswordConfigured: boolean;
  revealedAnswer: AnswerChoice | null;
  quizFinished: boolean;
  currentQuestion: {
    id: string;
    statement: string;
  } | null;
  questions: HostQuestionItem[];
  students: HostStudentItem[];
  activityLog: ActivityEntry[];
}

// Strict zero-leakage student state: never carries question text or answers
export interface StudentStatePayload {
  type: 'student:state';
  serverNow: number;
  roomCode: string;
  totalQuestions: number;
  currentQuestionNumber: number;
  roundStatus: RoundStatus;
  roundEndsAt: number | null;
  pausedRemainingMs: number | null;
  roundDurationMs: number;
  quizFinished: boolean;
  student: {
    id: string;
    name: string;
    status: StudentStatus;
    streak: number;
    eliminatedOnQuestion: number | null;
    eliminatedChoice: EliminationChoice | null;
    eliminationReason: string | null;
    autoScaleAvailable: boolean;
    autoScaleUsed: boolean;
    currentRoundStatus: LiveRoundStatus;
    currentRoundChoice: AnswerChoice | null;
    currentRoundAutoScaled: boolean;
  };
}
