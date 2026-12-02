import { useEffect, useState } from 'react';
import type { Item, SubmitResult } from '../lib/api';
import ItemChart from './ItemChart';
import { useCountdown } from './useCountdown';

type Props = {
  mode: 'practice' | 'exam';
  items: Item[];
  expiresAt: string | null;
  onSubmit: (answers: (number | null)[]) => Promise<SubmitResult>;
  onDone: (result: SubmitResult) => void;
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

export default function Quiz({ mode, items, expiresAt, onSubmit, onDone }: Props) {
  const [answers, setAnswers] = useState<(number | null)[]>(() => items.map(() => null));
  const [idx, setIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const left = useCountdown(expiresAt);
  const answered = answers.filter((a) => a !== null).length;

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

  const choose = (i: number) => setAnswers((a) => a.map((v, j) => (j === idx ? i : v)));
  const last = idx === items.length - 1;

  return (
    <div className="quiz">
      <div className="quiz-head">
        <span>{mode === 'exam' ? 'Exam' : 'Practice'} · Question {idx + 1} of {items.length}</span>
        {left !== null && <span className={left < 300 ? 'timer low' : 'timer'}>{formatLeft(left)} left</span>}
      </div>
      <div className="progress"><div style={{ width: `${(answered / items.length) * 100}%` }} /></div>

      <ItemView item={items[idx]} chosen={answers[idx]} onChoose={choose} />

      <div className="dots">
        {items.map((_, i) => (
          <button key={i} aria-label={`Question ${i + 1}`}
            className={'dot' + (i === idx ? ' current' : '') + (answers[i] !== null ? ' done' : '')}
            onClick={() => setIdx(i)} />
        ))}
      </div>

      <div className="quiz-nav">
        <button className="btn ghost" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>Back</button>
        {!last && <button className="btn" onClick={() => setIdx(idx + 1)}>Next</button>}
        {last && (
          <button className="btn primary" disabled={busy} onClick={() => {
            if (answered < items.length && !confirm(`${items.length - answered} question(s) unanswered. Submit anyway?`)) return;
            void submit();
          }}>
            {busy ? 'Grading…' : mode === 'exam' ? 'Submit exam' : 'Check answers'}
          </button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

export function formatLeft(sec: number) {
  if (sec <= 0) return '0:00';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${String(s).padStart(2, '0')}`;
}
