# Broke Meter

**What I spent, who owes whom, and what's left.** A phone-first money app for students in India: it turns a messy
expense sheet (or a bank statement) into true spending, split balances with friends, budgets and running account
balances, in seconds.

- **Live app:** https://expense-dashboard-self.vercel.app (try **See a demo first** for sample data)
- **Demo video (7.5 min, voiceover + subtitles):** https://drive.google.com/file/d/15_0estsqSx7KFpvt0mX_5C6WYl3V6z5j/view
- **Build overview (Google Doc):** https://docs.google.com/document/d/1riYTpdSwaUy-M2gd58xir6cxSLjYSLc37l3sRANNHR0/edit
- **Evals report card:** [docs/EVALS.md](docs/EVALS.md): **824 / 824 passed, 0 critical failures**
- **Tests:** 592 unit tests (`npm test`)

> This public repository is a clean copy of the private one: real names, account endings and private notes were
> replaced with sample values. The code and tests are otherwise identical.

---

## The problem

My spending lived in a Google Sheet that an AI assistant (Instinct, on Claude) filled from bank, UPI and food-order
emails: ~125 rows a month, plus splits with friends. Everything was in there, but answering "how much did I really
spend this month?", "who still owes me for dinner?" or "how much is left in my bank?" meant filtering hundreds of
rows by hand, and the honest answer needed rules nobody applies by hand: only my share of split bills, refunds taken
off, card bill payments and transfers between my own accounts not counted twice, a brother's orders on my card left
out.

## The solution

A Next.js PWA that reads the sheet (read-only for spending; writes only to the Splits tab, with a preview and
confirm on every change), applies the rules, and shows:

| Area | What it does |
|---|---|
| **Overview** | True spend for the period (my share, after refunds, no transfers), average per day / week / month pace, timeline, categories, payment types, daily heatmap, one-time spends card |
| **Transactions** | Search, category and payment filters, transfers toggle, full detail per payment, **one-time** flag, split any bill |
| **Budget** | Monthly plan; type a total and **spread it** over categories from the last 4 months' averages; bars amber at 80 %, red past 100 %; run-rate vs daily allowance; alerts at 50 %, 75 %, then every 5 % |
| **Balances** | Bank, card dues and cash kept separate; each balance moves forward from the payments and money in since it was taken; same-day ordering never guessed; per-account currency |
| **Money in** | Income, refunds, paybacks, cashback and transfers grouped; 6-month chart; search |
| **Splits** | Splitwise-style: people, bills, groups, activity; equal / exact / % / shares / adjust; part payments oldest-first; simplest settle-up; reminders with a UPI link; repeating bills; write-offs |
| **Insights** | Category deep-dives (brands, restaurants, platforms), time-of-day and weekday trends from verified times only, subscriptions and renewals |
| **For everyone else** | Sign in with email or Google (Supabase, row-level security); upload a statement (PDF / CSV / Excel, parsed on the phone, duplicates skipped, uncertain rows ticked one by one); connect your own sheet; or let an assistant (Instinct, Claude, ChatGPT, Gemini, any bot) fill it with ready-made prompts and a sheet check |
| **Around the app** | Feature + FAQ + data search, notifications inbox and settings, display currency (INR, USD, EUR, SGD, GBP, CHF at ECB daily rates), view-only share links, FAQs, feature list, requests & feedback, privacy page |

The app itself uses **no AI**: every number comes from tested, deterministic rules. AI sits upstream (the assistant
that fills the sheet) and in how the app was built and evaluated (maker-checker evals).

## Component map

```mermaid
flowchart LR
  subgraph Upstream["Upstream (AI)"]
    E[Bank / UPI / order emails] --> I[Instinct or another assistant<br/>Claude · ChatGPT · Gemini]
    I --> S[(Google Sheet<br/>Transactions · Income · Splits · Balances)]
  end
  subgraph Ingest["Other ways in"]
    U[Statement upload<br/>PDF/CSV/Excel parsed on device] --> DB[(Supabase<br/>RLS per account)]
    M[Add by hand] --> DB
  end
  S -->|Apps Script doGet, token| API[Next.js API on Vercel]
  DB --> API
  FX[ECB rates via Frankfurter] --> API
  API --> R[Rules engine<br/>model.ts · rules.ts · accounts.ts · budget.ts]
  R --> UI[PWA screens]
  UI -->|preview → confirm| W[Splits writes<br/>Apps Script doPost, locked + re-checked]
  W --> S
  KV[(Upstash KV<br/>budget · balances · groups · flags)] <--> API
  CRON[Daily cron + 15-min notify check] --> P[Push notifications]
  R --> P
```

**Human gates:** every write to the sheet shows a preview first; statement imports need the total confirmed and
uncertain rows ticked; same-day balance ordering and not-mine purchases are never guessed (listed for the user).

## Guardrails

- The sheet's Transactions and Income tabs are never written; Splits writes are limited to known columns, checked
  against the row as last seen, under a script lock, and switch themselves off on a failed check.
- Foreign amounts are converted only with an official rate for that day; with no rate they are left out and listed.
- Anything the rules can't place (no account, ambiguous account, unknown card, duplicate reference, missing receiving
  leg) is listed with the reason, never guessed.
- Accounts: Supabase row-level security, CSRF checks, rate limits on sign-in, passcode unlock disabled once the sheet
  is linked to an account, strict CSP, no source maps, no secrets in the client.

## Evals and tests

- [`lib/evals`](lib/evals): a four-column eval table (input, expected, assertion, severity; hard / soft; five case
  types per condition: deep valid, deep invalid, boundary high, boundary low, garbage). Cases were written by maker
  agents (Claude Opus) and reviewed by a different checker model (Claude Sonnet); bugs they found were fixed and
  pinned. A critical failure fails the build. Report card: [docs/EVALS.md](docs/EVALS.md).
- 592 unit tests across parsing, money rules, balances, budgets, splits, currencies, security and access.

## Run it locally (sample data, no accounts needed)

```bash
npm install
echo "USE_FIXTURE=true
WRITES_ENABLED=true
DASHBOARD_PASSCODE=2468
SESSION_SECRET=$(openssl rand -hex 32)" > .env.local
npm run dev        # http://localhost:3000
npm test           # 592 tests + the eval report card
```

Connecting a real sheet, accounts and push notifications: [docs/SETUP.md](docs/SETUP.md).

## Stack

Next.js 16 · React 19 · TypeScript · Tailwind v4 · zod · Supabase (Postgres, Auth, RLS) · Upstash Redis · Google Apps
Script · Vercel (hosting + cron) · Web Push · GSAP · Vitest.

## My contribution

Solo build: problem framing, pre-build checks (9 checks, components map, kill criteria), data rules, every screen,
the Apps Script, security model, evals and tests, deployment. Built with Claude Code as the coding agent; product
decisions, rules and acceptance were mine.
