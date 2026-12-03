import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { marked } from 'marked';
import { api, type ExamResult, type Item, type LevelRow, type PracticeResult, type SubmitResult } from '../lib/api';
import { lessons } from '../content/lessons';
import Quiz, { ItemView, formatLeft } from '../components/Quiz';
import { useCountdown } from '../components/useCountdown';

type Tab = 'lesson' | 'practice' | 'exam';
type Running = { attemptId: string; mode: 'practice' | 'exam'; items: Item[]; expiresAt: string | null };

export default function LevelPage() {
  const id = Number(useParams().id);
  const [level, setLevel] = useState<LevelRow | null>(null);
  const [tab, setTab] = useState<Tab>('lesson');
  const [running, setRunning] = useState<Running | null>(null);
  const [result, setResult] = useState<{ res: SubmitResult; items: Item[]; answers: (number | null)[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sent = useRef<(number | null)[]>([]);

  const reload = useCallback(() => {
    api.levels().then((ls) => setLevel(ls.find((l) => l.id === id) ?? null)).catch((e) => setError(e.message));
  }, [id]);
  useEffect(reload, [reload]);

  const start = async (mode: 'practice' | 'exam') => {
    setNotice(null);
    setResult(null);
    try {
      const r = await api.start(id, mode);
      if (r.status === 'ok') setRunning({ attemptId: r.attempt_id, mode, items: r.items, expiresAt: r.expires_at });
      else if (r.status === 'cooldown') { setNotice(`Next exam opens ${new Date(r.next_allowed_at).toLocaleString()}.`); reload(); }
      else if (r.status === 'preparing') setNotice('The chart questions for this level are still being prepared by the weekly data refresh. Please try again later.');
      else setNotice(r.status === 'locked' ? 'This level is locked. Pass the previous level first.' : 'This level is not available yet.');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (error) return <p className="error">{error}</p>;
  if (!level) return <p className="muted">Loading…</p>;
  if (!level.unlocked) return (
    <div className="panel">
      <h2>Level {level.id} · {level.title}</h2>
      <p>This level is locked. Pass Level {level.id - 1} to unlock it.</p>
      <Link className="btn" to="/">Back to roadmap</Link>
    </div>
  );

  if (running) {
    return (
      <div className="panel">
        <Quiz
          key={running.attemptId}
          mode={running.mode}
          items={running.items}
          expiresAt={running.expiresAt}
          onSubmit={(answers) => { sent.current = answers; return api.submit(running.attemptId, answers); }}
          onCheck={running.mode === 'practice' ? (i, c) => api.check(running.attemptId, i, c) : undefined}
          onDone={(res) => { setResult({ res, items: running.items, answers: sent.current }); setRunning(null); setTab(running.mode); reload(); }}
        />
      </div>
    );
  }

  const lesson = lessons[level.id];

  return (
    <div className="level-page">
      <Link to="/" className="link">← Roadmap</Link>
      <h2>Level {level.id} · {level.title}</h2>
      <div className="tabs">
        {(['lesson', 'practice', 'exam'] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => { setTab(t); setResult(null); setNotice(null); }}>
            {t === 'lesson' ? '1. Lesson' : t === 'practice' ? '2. Practice' : '3. Exam'}
          </button>
        ))}
      </div>

      {notice && <p className="ok">{notice}</p>}

      {tab === 'lesson' && (
        <div className="panel lesson">
          {lesson ? <div dangerouslySetInnerHTML={{ __html: marked.parse(lesson) as string }} /> : <p>Lesson coming soon.</p>}
          <button className="btn primary" onClick={() => setTab('practice')}>I've read it: go to practice</button>
        </div>
      )}

      {tab === 'practice' && (
        <div className="panel">
          {result?.res.mode === 'practice'
            ? <PracticeReview r={result.res} items={result.items} answers={result.answers} onAgain={() => start('practice')} onExam={() => { setResult(null); setTab('exam'); }} />
            : <>
                <h3>Practice</h3>
                <p>Unlimited practice. Every set is new. Check each answer as you go: you'll see straight away whether you were right, the correct answer, and why. Practice never locks anything.</p>
                <p className="muted">Sessions completed: {level.practice_sessions}</p>
                <button className="btn primary" onClick={() => start('practice')}>Start a practice set</button>
              </>}
        </div>
      )}

      {tab === 'exam' && (
        <div className="panel">
          {result?.res.mode === 'exam'
            ? <ExamReview r={result.res} levelId={level.id} onBack={() => setResult(null)} />
            : <ExamIntro level={level} onStart={() => start('exam')} />}
        </div>
      )}
    </div>
  );
}

function ExamIntro({ level, onStart }: { level: LevelRow; onStart: () => void }) {
  const left = useCountdown(level.next_exam_at);
  const cooling = left !== null && left > 0;
  return (
    <>
      <h3>Exam</h3>
      <ul className="rules">
        <li>Pass mark: <b>{Math.round(level.pass_mark * 100)}%</b>. Passing unlocks Level {level.id + 1}.</li>
        <li>Time limit: <b>{level.exam_minutes} minutes</b>. An unfinished exam counts as a fail when time runs out.</li>
        <li>Every exam is a new set of questions. You will not see the answers, only the topics to review.</li>
        <li>After a failed exam, the next one opens after <b>{level.cooldown_hours} hours</b>. Practice stays open.</li>
      </ul>
      {level.passed && <p className="ok">You have passed this level (best {Math.round((level.best_exam_score ?? 0) * 100)}%). You can retake it for practice.</p>}
      {cooling
        ? <p className="warn-box">Next exam opens in <b>{formatLeft(left!)}</b>. Use the time to practise your weak topics.</p>
        : <button className="btn primary" onClick={onStart}>{level.open_exam ? 'Resume exam' : 'Start exam'}</button>}
    </>
  );
}

function PracticeReview({ r, items, answers, onAgain, onExam }: {
  r: PracticeResult; items: Item[]; answers: (number | null)[]; onAgain: () => void; onExam: () => void;
}) {
  const pct = Math.round(r.score * 100);
  return (
    <>
      <div className={`score ${pct >= 80 ? 'good' : 'meh'}`}>
        <div className="big">{pct}%</div>
        <div>{r.correct} of {r.total} correct · +{r.xp_gained} XP</div>
        {pct >= 80 ? <div>Exam-ready score. Try the exam when you feel confident.</div> : <div>Aim for 80% in practice before taking the exam.</div>}
      </div>
      {r.weak_objectives.length > 0 && (
        <p className="muted">Review: {r.weak_objectives.map((o) => o.objective).join(', ')}</p>
      )}
      <div className="actions">
        <button className="btn primary" onClick={onAgain}>New practice set</button>
        <button className="btn" onClick={onExam}>Go to exam</button>
      </div>
      <h3>Answers</h3>
      {items.map((it, i) => (
        <div key={i} className={`review ${r.feedback[i].is_correct ? 'right' : 'wrong'}`}>
          <ItemView item={it} chosen={answers[i] ?? null} review={{ correct: r.feedback[i].correct }} />
          <p className="explain"><b>{r.feedback[i].is_correct ? 'Correct.' : 'Not quite.'}</b> {r.feedback[i].explanation}</p>
        </div>
      ))}
    </>
  );
}

function ExamReview({ r, levelId, onBack }: { r: ExamResult; levelId: number; onBack: () => void }) {
  const pct = Math.round(r.score * 100);
  return (
    <>
      <div className={`score ${r.passed ? 'good' : 'bad'}`}>
        <div className="big">{pct}%</div>
        <div>{r.correct} of {r.total} correct · pass mark {Math.round(r.pass_mark * 100)}% · +{r.xp_gained} XP</div>
        <div className="verdict">{r.passed ? (r.first_pass ? `Passed! Level ${levelId + 1} is unlocked.` : 'Passed again.') : r.expired ? 'Time ran out.' : 'Not this time.'}</div>
      </div>
      {r.missed_objectives.length > 0 && (
        <>
          <h3>Topics to review</h3>
          <ul>{r.missed_objectives.map((o) => <li key={o.objective}>{o.objective}: missed {o.missed} of {o.total}</li>)}</ul>
        </>
      )}
      {!r.passed && r.next_allowed_at && <p className="warn-box">Your next exam opens {new Date(r.next_allowed_at).toLocaleString()}. It will be a new set of questions. Practice is open now.</p>}
      <div className="actions">
        {r.passed ? <Link className="btn primary" to="/">Back to roadmap</Link> : <button className="btn" onClick={onBack}>OK</button>}
      </div>
    </>
  );
}
