import { supabase } from './supabase';

export type Candle = { o: number; h: number; l: number; c: number; label?: string };
export type Line = { label: string; values: (number | null)[]; thick?: boolean };
export type Chart =
  | { kind: 'candles'; candles: Candle[]; showPriceLines?: boolean }
  | { kind: 'volume'; bars: { v: number; highlight?: boolean }[]; average: number; unit: string }
  | {
      kind: 'price';
      style: 'candle' | 'line';
      candles?: Candle[];
      closes?: number[];
      lines?: Line[];
      volume?: number[];
      rsi?: (number | null)[];
      yAxis?: boolean;
      xLabel?: string;
    }
  | { kind: 'compare'; series: { label: string; values: number[]; emphasis?: boolean; dashed?: boolean }[]; xLabel?: string };

export type Item = {
  prompt: string;
  options: string[];
  chart?: Chart;
  table?: { columns: string[]; rows: string[][] };
};

export type LevelRow = {
  id: number;
  title: string;
  summary: string;
  is_available: boolean;
  unlocked: boolean;
  passed: boolean;
  best_exam_score: number | null;
  exam_attempts: number;
  practice_sessions: number;
  pass_mark: number;
  exam_minutes: number;
  cooldown_hours: number;
  next_exam_at: string | null;
  open_exam: string | null;
};

export type Summary = { xp: number; display_name: string | null; weekly_streak: number; levels_passed: number };

export type StartResult =
  | { status: 'ok'; attempt_id: string; mode: 'practice' | 'exam'; items: Item[]; expires_at: string | null; resumed?: boolean }
  | { status: 'locked' | 'unavailable' | 'preparing' }
  | { status: 'cooldown'; next_allowed_at: string };

export type ObjectiveMiss = { objective: string; missed: number; total: number };

export type PracticeResult = {
  mode: 'practice';
  correct: number;
  total: number;
  score: number;
  xp_gained: number;
  weak_objectives: ObjectiveMiss[];
  feedback: { chosen: number | null; correct: number; is_correct: boolean; explanation: string }[];
};

export type ExamResult = {
  mode: 'exam';
  correct: number;
  total: number;
  score: number;
  pass_mark: number;
  passed: boolean;
  first_pass: boolean;
  expired: boolean;
  xp_gained: number;
  missed_objectives: ObjectiveMiss[];
  next_allowed_at: string | null;
};

export type SubmitResult = PracticeResult | ExamResult;

export type Feedback = {
  index: number;
  chosen: number;
  correct: number;
  is_correct: boolean;
  explanation: string;
  topic: string | null;
  locked: boolean;
};

async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const api = {
  levels: () => call<LevelRow[]>('my_levels'),
  summary: () => call<Summary>('my_summary'),
  start: (level: number, mode: 'practice' | 'exam') => call<StartResult>('start_attempt', { p_level: level, p_mode: mode }),
  check: (attemptId: string, index: number, choice: number) =>
    call<Feedback>('check_answer', { p_attempt: attemptId, p_index: index, p_choice: choice }),
  submit: (attemptId: string, answers: (number | null)[]) =>
    call<SubmitResult>('submit_attempt', { p_attempt: attemptId, p_answers: answers }),
  setName: async (userId: string, name: string) => {
    const { error } = await supabase.from('profiles').update({ display_name: name }).eq('user_id', userId);
    if (error) throw new Error(error.message);
  },
};
