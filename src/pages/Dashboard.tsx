import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type LevelRow, type Summary } from '../lib/api';

export default function Dashboard() {
  const [levels, setLevels] = useState<LevelRow[] | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.levels(), api.summary()])
      .then(([l, s]) => { setLevels(l); setSummary(s); })
      .catch((e) => setError((e as Error).message));
  }, []);

  if (error) return <p className="error">Could not load your progress: {error}</p>;
  if (!levels || !summary) return <p className="muted">Loading…</p>;

  const next = levels.find((l) => l.unlocked && !l.passed);

  return (
    <div className="dashboard">
      <section className="stats">
        <div className="stat"><span className="num">{summary.xp}</span><span>XP</span></div>
        <div className="stat"><span className="num">{summary.weekly_streak}</span><span>week streak</span></div>
        <div className="stat"><span className="num">{summary.levels_passed}</span><span>levels passed</span></div>
        {next && <Link className="btn primary" to={`/level/${next.id}`}>Continue: Level {next.id}</Link>}
      </section>

      <h2>Your roadmap</h2>
      <ol className="roadmap">
        {levels.map((l) => {
          const state = !l.is_available ? 'soon' : l.passed ? 'passed' : l.unlocked ? 'open' : 'locked';
          const body = (
            <>
              <div className={`badge ${state}`}>{state === 'passed' ? '✓' : l.id}</div>
              <div className="level-text">
                <div className="level-title">Level {l.id} · {l.title}</div>
                <div className="muted">{l.summary}</div>
                <div className="level-meta">
                  {state === 'passed' && <span className="pill good">Passed · best {Math.round((l.best_exam_score ?? 0) * 100)}%</span>}
                  {state === 'open' && <span className="pill">Unlocked · pass mark {Math.round(l.pass_mark * 100)}%</span>}
                  {state === 'locked' && <span className="pill muted">Locked · pass Level {l.id - 1} to unlock</span>}
                  {state === 'soon' && <span className="pill muted">Coming soon</span>}
                  {l.open_exam && <span className="pill warn">Exam in progress</span>}
                </div>
              </div>
            </>
          );
          return (
            <li key={l.id} className={`level ${state}`}>
              {state === 'open' || state === 'passed' ? <Link to={`/level/${l.id}`}>{body}</Link> : <div>{body}</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
