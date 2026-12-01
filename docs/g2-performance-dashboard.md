# G2 — Performance Dashboard (READ-ONLY) Implementation Report

## Branch & Local Commits
- **Branch:** `feature/g2-performance-dashboard` (branched from `origin/main` `92d958b`)
- **Remote Push / PR / Deploy:** None (local commits only, per hard rules)
- **Commits on branch:**
  - `8a3d534` — `docs(g2): audit schema mapping and deadline semantics`
  - `398fbaa` — `feat(g2): add pure performance calculation engine and unit tests`
  - `48ef79b` — `feat(g2): add G1a accountability database types and usePerformanceData hook`
  - `7303a13` — `feat(g2): add PerformanceView, /performance route, and responsive styles`
  - Phase 5 report commit: `docs(g2): add G2 performance dashboard implementation report`

## Files Changed (`git diff origin/main --stat` before report commit)
- `docs/g2-schema-mapping.md` (+53)
- `src/lib/performance.ts` (+510)
- `tests/performance/performance.test.mjs` (+212)
- `src/types/index.ts` (+1/-1)
- `src/lib/database.types.ts` (+73/-1)
- `src/hooks/usePerformanceData.ts` (+411)
- `src/views/PerformanceView.tsx` (+483)
- `src/components/layout/AppLayout.tsx` (+1)
- `src/App.tsx` (+28)
- `src/index.css` (+350)
- `docs/g2-performance-dashboard.md` (added in Phase 5)
- Zero changes in `supabase/migrations/`, `supabase/rollbacks/`, `src/lib/auth.ts`, or `src/hooks/useAuth.ts`.

## Formulas & Deadline Semantics
- **Work state classification (`classifyItemWorkState` in `src/lib/performance.ts`):**
  - `cancelled`: `is_cancelled === true || status === 'Cancelled'` (excluded from active workload and on-time denominator)
  - `completed_ontime`: completed (`is_completed === true || status IN ('Approved', 'Scheduled', 'Posted')`) AND UTC date of `completed_at <= original_due_date` AND `delay_event_count === 0` (no-deadline completed items count toward `completed` work and are excluded from the on-time denominator)
  - `completed_late`: completed AND (`UTC date of completed_at > original_due_date` OR `delay_event_count > 0`)
  - `overdue`: active (`!cancelled && !completed`) AND (`is_overdue === true` or `todayUtc > due_date`; G1a view uses `(now() AT TIME ZONE 'UTC')::date > due_date`)
  - `pending`: active AND not overdue
- **On-time delivery rate (`computeOnTimeRatePct`):**
  - Formula: `round((completed_ontime / (completed_ontime + completed_late + overdue)) * 100)`
  - When denominator is `0`, returns `null` and renders as `"—"`.
- **Period bucketing & undated open items:**
  - `This month`, `Last 30 days`, and `All time` bounds computed in `Asia/Kolkata` (`getKolkataDateString`, `getPeriodBoundsKolkata`, `isDateInPeriod`).
  - Undated open items (`!cancelled && !completed` with no deadline/post/completed/detected date) are included across `This month` / `Last 30 days` via `isSummaryInPeriod` so they never silently drop from pending counts without inventing a date.
- **Historical performance (`buildHistoricalPerformance`):**
  - Aggregates monthly `score_ledger` entries (`penalty` + `reversal` net cleanly to `0`, plus `adjustment`/`reward`) and completed/late/overdue item counts.

## Role & Privacy Enforcement
- **Admin / Demo mode (`!isSupabaseConfigured`):** Views team net score, all member scores, all ledger rows, and `"DEMO DATA"` badge only in demo mode.
- **Editor:** Views own score and own `score_ledger` rows; other members' scores render as `"Private"` (never `0` or numeric fallback).
- **Reviewer:** `usePerformanceData` never queries `score_ledger` or `member_score_totals`; scorecards omit/hide personal scores and the ledger section is hidden.
- **Ordering:** Individual member scorecards are rendered in stable alphabetical order (no score-based ranking or leaderboard).

## Database Objects Required & Missing Production Dependencies
- **Views:** `public.item_accountability_summary`, `public.member_score_totals`
- **Tables:** `public.score_ledger`, `public.items`, `public.profiles`
- **Production status:** `20261130000000_g1_accountability.sql` has not yet been applied to production, so `item_accountability_summary` and `member_score_totals` are not present there. When missing (`schema_missing`), `usePerformanceData` falls back to `public.items` and enters `partial` state (`"Partial — accountability data unavailable"`), showing plain status counts and `"Unavailable"` for overdue/on-time rate/scores.

## Verification Results
- `node --test tests/performance/performance.test.mjs` — **7/7 passed**, `EXIT_CODE=0`
- `node --test tests/auth/auth.test.mjs` — **55/55 passed (9 suites)**, `EXIT_CODE=0`
- `npm run build` (`tsc --noEmit && vite build`) — **passed**, `EXIT_CODE=0`
- `node scratch/test-lead-status-transitions.mjs` — **4/4 passed**, `EXIT_CODE=0`
- **Live Browser Responsive Check (`320px`, `375px`, `768px`, `1440px`):** **BLOCKED**
  - Exact error: `Could not connect to Chrome... ENOENT: no such file or directory, open 'C:\Users\kumar\AppData\Local\Google\Chrome\User Data\DevToolsActivePort'` (Chrome remote debugging was not active in the host environment).

## Known Limitations
- Responsive layout across `320px–1440px` (dark/light themes) is implemented via CSS grid/media queries in `src/index.css` and verified at compile time, but not visually verified in a live browser due to the Chrome `DevToolsActivePort` block above.
- Role-specific live queries for `editor` and `reviewer` against a real Supabase project with `20261130000000_g1_accountability.sql` applied were not run in this read-only phase; role scoping and privacy rules are verified by unit tests in `tests/performance/performance.test.mjs`.
