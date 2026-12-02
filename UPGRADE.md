# Upgrade: Levels 2–7 and the weekly chart engine

Takes about 15 minutes. Learner progress is kept.

## 1. Update the database (Supabase → SQL Editor)
1. **+ New query** → paste all of `supabase/schema.sql` → **Run**. It's safe to re-run: it adds the new parts and keeps your data.
2. **+ New query** → paste all of `supabase/seed.sql` → **Run**. If Supabase asks about a "destructive operation", click **Run this query**.
3. Check: **Table Editor → levels** shows Levels 2–7 with `is_available = true`.

## 2. Update the code on GitHub
1. Unzip the package and open the `ta-academy` folder.
2. In your repo, go to **Add file → Upload files**. Drag in **everything inside** the folder, including `.github`, `pipeline`, `content`, `src`, `supabase`, `tests`, `package.json` and `package-lock.json`. Files with the same name are replaced.
3. Click **Commit changes**. The site rebuilds automatically (Actions → Deploy to GitHub Pages).
4. Check that `.github/workflows/refresh-charts.yml` appears in the repo. If the upload skipped it, create it with **Add file → Create new file**, using that exact name, and paste in its contents.

## 3. Add the secret key for the weekly job
**Settings → Secrets and variables → Actions → New repository secret**
- Name `SUPABASE_SECRET_KEY` · Value: the `sb_secret_...` key (Supabase → Project Settings → API Keys → Secret keys → copy).

Optional, for real US market data:
- Sign up free at tiingo.com, copy your API token, then add a secret named `TIINGO_API_KEY`.

## 4. Load the first chart questions now
**Actions → Refresh chart questions → Run workflow**. After about a minute it shows a green check, and the log lists how many questions were loaded per type.
Until this has run once, Levels 2–6 show "chart questions are being prepared".

From then on it runs every Monday by itself.
