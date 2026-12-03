import { useEffect, useState } from 'react';
import type { Feedback, Item, SubmitResult } from '../lib/api';
import ItemChart from './ItemChart';
import { useCountdown } from './useCountdown';

type Props = {
  mode: 'practice' | 'exam';
  items: Item[];
  expiresAt: string | null;
  onSubmit: (answers: (number | null)[]) => Promise<SubmitResult>;
  onDone: (result: SubmitResult) => void;
  /** Practice only: grade one question right away. */
  onCheck?: (index: number, choice: number) => Promise<Feedback>;
};

export function ItemView({ item, chosen, onChoose, review }: {
  item: Item;
  chosen: number | null;
  onChoose?: (i: number) => void;
  review?: { correct: number };
}) {
  return (
    <div className="item">
      <p className="prompt">{item.prompt}</p>
      {item.chart && <ItemChart chart={item.chart} />}
      {item.table && (
        <table className="data-table">
          <thead><tr>{item.table.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{item.table.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody>
        </table>
      )}
      <div className="options">
        {item.options.map((opt, i) => {
          let cls = 'option';
          if (review) {
            if (i === review.correct) cls += ' correct';
            else if (i === chosen) cls += ' wrong';
          } else if (i === chosen) cls += ' selected';
          return (
            <button key={i} className={cls} disabled={!onChoose} onClick={() => onChoose?.(i)}>
              <span className="letter">{String.fromCharCode(65 + i)}</span>
              <span>{opt}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function Quiz({ mode, items, expiresAt, onSubmit, onDone, onCheck }: Props) {
  const [answers, setAnswers] = useState<(number | null)[]>(() => items.map(() => null));
  const [feedback, setFeedback] = useState<(Feedback | null)[]>(() => items.map(() => null));
  const [idx, setIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const left = useCountdown(expiresAt);
  const instant = mode === 'practice' && !!onCheck;
  const answered = answers.filter((a) => a !== null).length;
  const checked = feedback.filter(Boolean) as Feedback[];
  const right = checked.filter((f) => f.is_correct).length;
  const fb = feedback[idx];
  const last = idx === items.length - 1;

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await onSubmit(answers));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  // Time is up: submit whatever is answered.
  useEffect(() => {
    if (expiresAt && left !== null && left <= 0) void submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left === 0]);

  const choose = (i: number) => {
    if (fb) return; // already checked: locked in
    setAnswers((a) => a.map((v, j) => (j === idx ? i : v)));
  };

  const check = async () => {
    const choice = answers[idx];
    if (!onCheck || choice === null || checking) return;
    setChecking(true);
    setError(null);
    try {
      const f = await onCheck(idx, choice);
      setFeedback((all) => all.map((v, j) => (j === idx ? f : v)));
      setAnswers((a) => a.map((v, j) => (j === idx ? f.chosen : v)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const finish = () => {
    const open = instant ? items.length - checked.length : items.length - answered;
    const what = instant ? 'not checked yet' : 'unanswered';
    if (open > 0 && !confirm(`${open} question(s) ${what}. Finish anyway?`)) return;
    void submit();
  };

  return (
    <div className="quiz">
      <div className="quiz-head">
        <span>{mode === 'exam' ? 'Exam' : 'Practice'} · Question {idx + 1} of {items.length}</span>
        {instant && checked.length > 0 && <span className="running">{right} of {checked.length} correct so far</span>}
        {left !== null && <span className={left < 300 ? 'timer low' : 'timer'}>{formatLeft(left)} left</span>}
      </div>
      <div className="progress"><div style={{ width: `${((instant ? checked.length : answered) / items.length) * 100}%` }} /></div>

      <ItemView item={items[idx]} chosen={fb ? fb.chosen : answers[idx]} onChoose={fb ? undefined : choose}
        review={fb ? { correct: fb.correct } : undefined} />

      {fb && <FeedbackPanel f={fb} item={items[idx]} />}

      <div className="dots">
        {items.map((_, i) => {
          const f = feedback[i];
          const state = f ? (f.is_correct ? ' right' : ' wrong') : answers[i] !== null ? ' done' : '';
          return <button key={i} aria-label={`Question ${i + 1}`} className={'dot' + (i === idx ? ' current' : '') + state} onClick={() => setIdx(i)} />;
        })}
      </div>

      <div className="quiz-nav">
        <button className="btn ghost" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>Back</button>
        {instant && !fb && (
          <button className="btn primary" disabled={answers[idx] === null || checking} onClick={check}>
            {checking ? 'Checking…' : 'Check answer'}
          </button>
        )}
        {(!instant || fb) && !last && (
          <button className={instant ? 'btn primary' : 'btn'} onClick={() => setIdx(idx + 1)}>{instant ? 'Next question' : 'Next'}</button>
        )}
        {(!instant || fb) && last && (
          <button className="btn primary" disabled={busy} onClick={finish}>
            {busy ? 'Grading…' : mode === 'exam' ? 'Submit exam' : instant ? 'See my results' : 'Check answers'}
          </button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function FeedbackPanel({ f, item }: { f: Feedback; item: Item }) {
  const letter = (i: number) => String.fromCharCode(65 + i);
  return (
    <div className={`feedback ${f.is_correct ? 'good' : 'bad'}`} role="status" aria-live="polite">
      <div className="verdict">
        {f.is_correct
          ? <>✓ Correct: {letter(f.correct)}. {item.options[f.correct]}</>
          : <>✗ Not quite. You chose {letter(f.chosen)}; the answer is {letter(f.correct)}. {item.options[f.correct]}</>}
      </div>
      <p>{f.explanation}</p>
      {f.topic && <div className="topic">Topic: {f.topic}</div>}
    </div>
  );
}

export function formatLeft(sec: number) {
  if (sec <= 0) return '0:00';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${String(s).padStart(2, '0')}`;
}
