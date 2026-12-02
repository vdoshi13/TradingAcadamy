import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const configured = Boolean(url && key);

// The publishable key is safe in the browser: every table is protected by
// Row Level Security and answers live in a private schema.
// PKCE puts the sign-in code in ?code=..., which does not clash with the
// app's #/hash routes on GitHub Pages.
export const supabase = createClient(url || 'http://localhost', key || 'missing-key', {
  auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true },
});

/** Where Supabase should send people back to after email links. */
export const siteUrl = () => window.location.origin + import.meta.env.BASE_URL;
