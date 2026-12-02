import { useEffect, useState } from 'react';
import { HashRouter, Link, Navigate, Route, Routes, useParams } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { configured, supabase } from './lib/supabase';
import AuthPage, { NewPassword } from './pages/AuthPage';
import Dashboard from './pages/Dashboard';
import LevelPage from './pages/LevelPage';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [notice, setNotice] = useState<string | undefined>();

  useEffect(() => {
    if (!configured) { setReady(true); return; }
    const params = new URLSearchParams(window.location.search);
    const hadCode = params.has('code');
    const urlError = params.get('error_description');

    supabase.auth.getSession().then(({ data, error }) => {
      setSession(data.session);
      if (urlError) setNotice(urlError);
      else if (hadCode && (error || !data.session)) setNotice('Email confirmed. Please sign in.');
      // Remove ?code=… from the address bar after sign-in links.
      if (hadCode || urlError) window.history.replaceState({}, '', window.location.pathname + window.location.hash);
      setReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'PASSWORD_RECOVERY') setRecovering(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  if (!configured) return <SetupNeeded />;
  if (!ready) return <p className="muted center">Loading…</p>;
  if (recovering) return <NewPassword onDone={() => setRecovering(false)} />;
  if (!session) return <AuthPage notice={notice} />;

  return (
    <HashRouter>
      <header className="topbar">
        <Link to="/" className="brand">TA Academy</Link>
        <span className="muted small">{session.user.email}</span>
        <button className="btn ghost small" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/level/:id" element={<LevelRoute />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <footer className="muted small">Educational content only. Not investment advice. Charts in exams are generated or historical, never live.</footer>
    </HashRouter>
  );
}

// A fresh page (and state) for each level, even when only the number changes.
function LevelRoute() {
  const { id } = useParams();
  return <LevelPage key={id} />;
}

function SetupNeeded() {
  return (
    <div className="auth">
      <div className="auth-card">
        <h1>Almost there</h1>
        <p>The app is not connected to a database yet. Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> as repository secrets (GitHub) or in a <code>.env.local</code> file (local), then rebuild.</p>
      </div>
    </div>
  );
}
