# TA Academy

Technical analysis for **value investors** (US market, medium- to long-term horizon).
Learners move through levels one at a time: **lesson → unlimited practice → exam**.
A level unlocks only after an **80% pass on a fresh exam**. Every exam is built new, so it never repeats.

- **Front end:** React + TypeScript (Vite), hosted free on GitHub Pages.
- **Database and sign-in:** Supabase (open-source Postgres).
- **Exams are built and graded inside the database.** The answer keys never reach the browser, so the locks can't be bypassed.

Milestone 1 includes Levels 0 (Mindset) and 1 (Reading a chart). Levels 2–8 show as "coming soon".

---

## Set-up (about 20 minutes, one time)

### 1. Create the Supabase project
1. Sign up at <https://supabase.com>, click **New project**, name it `ta-academy` and choose a **US region**.
2. Save the database password in your password manager.

### 2. Create the database
1. In Supabase, open **SQL Editor → New query**.
2. Paste all of `supabase/schema.sql` and click **Run**.
3. Open a new query, paste all of `supabase/seed.sql` and click **Run**.
4. Check **Table Editor**: `levels` should show 9 rows.

### 3. Set up sign-in
1. Go to **Authentication → Sign In / Providers** and check that **Email** is enabled.
2. Go to **Authentication → URL Configuration**:
   - **Site URL:** `https://YOUR-GITHUB-USERNAME.github.io/ta-academy/`
   - **Redirect URLs:** add the same address and `http://localhost:5173/`

### 4. Copy the two connection values
Go to **Project Settings → API Keys** and copy:
- the **Project URL** (`https://xxxx.supabase.co`)
- the **Publishable key** (`sb_publishable_...`)

The publishable key is safe in a public app because every table is protected by Row Level Security.
**Never** put the secret key (`sb_secret_...`) in this repo.

### 5. Create the GitHub repository
1. Create a new repository named **`ta-academy`**. Public works with free GitHub Pages.
2. Upload every file from this folder, including the hidden `.github` folder. Either:
   - **Browser:** use *Add file → Upload files* and drag the folder contents in. Make sure `.github/workflows/deploy.yml` is included; on a Mac, press Cmd+Shift+. to show hidden files.
   - **Git:**
     ```bash
     git init && git add . && git commit -m "Milestone 1"
     git branch -M main
     git remote add origin https://github.com/YOUR-GITHUB-USERNAME/ta-academy.git
     git push -u origin main
     ```

### 6. Add the connection values as secrets
Go to **Settings → Secrets and variables → Actions → New repository secret** and add:

| Name | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | your Project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | your publishable key |

### 7. Turn on GitHub Pages
1. Go to **Settings → Pages → Source** and choose **GitHub Actions**.
2. Go to **Actions** and re-run the "Deploy to GitHub Pages" workflow, or push any change.
3. After about 2 minutes the app is live at `https://YOUR-GITHUB-USERNAME.github.io/ta-academy/`.

### 8. Test it
1. Create an account and click the link in the confirmation email.
2. Sign in, read Level 0, do a practice set, then take the exam.
3. In Supabase **Table Editor**, check `progress` and `attempts`.

**Tip for testing:** to skip the 24-hour cool-down while testing, set `cooldown_hours` to `0` in `content/course.json`. Then run `npm run seed` and re-run `seed.sql`, or edit the `levels` table directly. Set it back before real learners join.

---

## How it works

| Rule | Where it is enforced |
| --- | --- |
| Level N opens only after Level N−1 is passed | `start_attempt()` in the database |
| Pass mark 80%; time limit per exam | `levels` table |
| 24-hour cool-down after a failed exam | `start_attempt()` |
| New exam every attempt: random draw by topic, shuffled options, freshly generated chart questions, questions from your last 2 exams pushed to the back | `start_attempt()` + generator functions |
| Refreshing the page resumes the same exam (no fishing for an easier one) | `start_attempt()` |
| Exam results show only the topics missed, never the answers | `submit_attempt()` |
| Practice shows full answers and explanations | `submit_attempt()` |
| XP, weekly streak, levels passed | `submit_attempt()`, `my_summary()` |

The question bank and answer keys live in a `private` schema that the browser cannot reach.

### Question generators (Level 1)
Each call creates a brand-new question with its answer worked out by the database:

| Generator | Skill |
| --- | --- |
| `candle_part` | Read the open, high, low or close of a candle |
| `weekly_from_daily` | Combine five daily candles into a weekly candle |
| `pct_change` | Calculate % change |
| `log_compare` | Compare moves on a log-scale chart |
| `volume_ratio` | Judge volume against its average |

---

## Editing the course (no SQL needed)

- **Lessons:** `src/content/lessons/level-N.md` (Markdown).
- **Questions:** `content/questions/level-N.json`. `answer` is the position of the correct option (0 = first). Options are shuffled in every exam.
- **Levels, pass marks, exam recipes:** `content/course.json`. Each `blueprints` row says how many questions to draw per topic (`bank`) or generate (`gen:...`).

After editing:
```bash
npm run test:db    # checks the content, rebuilds supabase/seed.sql, tests the database logic
```
Then paste the new `supabase/seed.sql` into the Supabase SQL Editor and run it. It is safe to re-run.
The deploy workflow runs the same checks, so a broken question file never goes live.

## Running on your own computer (optional)
```bash
npm install
cp .env.example .env.local   # fill in the two values
npm run dev                  # http://localhost:5173
```

## Supabase free plan notes
- Free projects pause after about a week with no activity. Restore the project from the dashboard; the data is kept.
- Upgrade to Pro before real learners depend on it.

*Educational content only. Not investment advice.*
