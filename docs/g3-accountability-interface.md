# G3 — Accountability Interface Implementation Report

## Branch & Local Commits
- **Branch:** `feature/g3-accountability-interface` (branched from `origin/main` `6ef5702`)
- **Remote Push / PR / Deploy:** None (local commits only, awaiting owner authorization)
- **Commits:**
  - `3d0b85e` — `feat(g3): add accountability helpers, types, hooks, and unit tests`
  - `d558f40` — `feat(g3): hydrate deadlines and add delay indicators on Calendar and Board`
  - `d6064e1` — `feat(g3): add DetailDrawer DELAYS tab, revision form, history, and admin excuse`
  - `c29de0d` — `feat(g3): add notifications inbox, admin scan/adjust/reverse controls, and G3 styles`
  - Phase 5 report commit: `docs(g3): add G3 accountability interface report`

## Files Changed (`git diff origin/main --stat` before report commit)
- `src/lib/accountability.ts` (+375)
- `src/hooks/useAccountability.ts` (+480)
- `src/hooks/useNotifications.ts` (+187)
- `src/types/index.ts` (+8)
- `src/lib/database.types.ts` (+107/-1)
- `src/hooks/useContentStudio.ts` (+70/-29)
- `src/views/CalendarView.tsx` (+11/-2)
- `src/views/BoardView.tsx` (+9)
- `src/views/DetailDrawer.tsx` (+372/-2)
- `src/views/PerformanceView.tsx` (+361/-2)
- `src/components/layout/AppLayout.tsx` (+71)
- `src/App.tsx` (+84)
- `src/index.css` (+233)
- `tests/accountability/accountability.test.mjs` (+155)
- `docs/g3-accountability-interface.md` (added in Phase 5)
- Zero changes to `supabase/migrations/`, `supabase/rollbacks/`, `src/lib/auth.ts`, or `src/hooks/useAuth.ts`.

## RPC Use Per Feature
| Feature | Surface | Backend Object / RPC | Demo Mode Behavior |
|---|---|---|---|
| Delayed-task indicators (`OVERDUE`, `DELAYED`, `EXCUSED`) | `CalendarView`, `BoardView`, `DetailDrawer` | `items` (`due_date`, `original_due_date`) + `item_accountability_summary` | Computed locally by `getItemDelayBadge()` |
| Delay reason submission | `DetailDrawer` (`DELAYS` tab) | `submit_item_delay_revision(p_item_id, p_reason, p_revised_due_date)` | Local state update, toast `"DEMO — not saved: ..."` |
| Chronological delay history | `DetailDrawer` (`DELAYS` tab) | `item_delay_events`, `item_delay_revisions`, `item_delay_excuses` | Local demo history arrays |
| Admin excuse delay | `DetailDrawer` (`DELAYS` tab) | `excuse_item_delay(p_delay_event_id, p_reason)` | Local excuse record, toast `"DEMO — not saved: ..."` |
| Team notifications inbox | `AppLayout` topbar (`ALERTS`) | `public.notifications` (`SELECT`, `UPDATE` `read`/`read_at`, Realtime `INSERT`) | Local demo notification, `"DEMO — not saved: ..."` |
| Admin overdue scan | `PerformanceView` | `record_overdue_events()` (confirmation dialog, never auto-run) | Toast `"DEMO — not saved: ..."` |
| Admin score adjustment | `PerformanceView` | `admin_adjust_score(..., p_idempotency_key)` (confirmation step) | Toast `"DEMO — not saved: ..."` |
| Admin ledger reversal | `PerformanceView` | `admin_reverse_score_entry(p_ledger_id, p_reason)` (confirmation step) | Toast `"DEMO — not saved: ..."` |

## Permission Matrix
| Action | `admin` | `editor` (assigned) | `editor` (unassigned) | `reviewer` |
|---|---|---|---|---|
| View delayed indicators & delay history | Yes | Yes | Yes | Yes (read-only) |
| Submit delay revision (`submit_item_delay_revision`) | Yes | Yes | No (read-only) | No (read-only) |
| View own notifications & mark `read`/`read_at` | Yes | Yes | Yes | Yes |
| `Excuse delay`, `Scan overdue`, `Adjust score`, `Reverse entry` | Yes | No | No | No |

## Error Mapping Table (`mapAccountabilityError` in `src/lib/accountability.ts`)
| Backend Code / Pattern | Kind | Plain-Language Message |
|---|---|---|
| `PGRST205`, `PGRST202`, `42P01`, `42703`, `42883`, `schema cache`, `does not exist` | `schema_missing` | Accountability database schema (G1a) is not yet applied on this environment. |
| `42501`, `PGRST301`, `401`, `403`, `unauthorized`, `only workspace administrators` | `permission_denied` | You do not have permission to perform this accountability action. |
| `assigned team member` / `only the assigned` | `permission_denied` | Only the assigned team member or an administrator can submit a delay explanation. |
| `completed or cancelled` | `validation` | Completed or cancelled items are locked and cannot receive delay revisions. |
| `later than current due date` / `later than original deadline` / `cannot be in the past` | `validation` | Specific deadline boundary message (no raw SQL). |
| `already been excused` / `already been reversed` / `idempotency key` | `conflict` | Specific conflict message without raw SQL. |
| `network` / `failed to fetch` / `timeout` | `network` | Network error while contacting the server. Please check your connection and try again. |

## Verification Results
- `node --test tests/accountability/accountability.test.mjs` — **8/8 passed**, `EXIT_CODE=0`
- `node --test tests/performance/performance.test.mjs` — **11/11 passed**, `EXIT_CODE=0`
- `node --test tests/auth/auth.test.mjs` — **55/55 passed (9 suites)**, `EXIT_CODE=0`
- `node --test tests/leads/lead-validation.test.mjs` — **7/7 passed**, `EXIT_CODE=0`
- `node scratch/test-lead-status-transitions.mjs` — **4/4 passed**, `EXIT_CODE=0`
- `npm run build` (`tsc --noEmit && vite build`) — **passed**, `EXIT_CODE=0`
- **Responsive Browser Check (`320px`, `375px`, `768px`, `1440px`, dark/light themes):** **BLOCKED** — Chrome remote debugging `DevToolsActivePort` `ENOENT` and no `playwright` npm package installed in host environment.

## Known Limitations
- Live Supabase RPC execution (`submit_item_delay_revision`, `excuse_item_delay`, `admin_adjust_score`, `admin_reverse_score_entry`, `record_overdue_events`) and Realtime `notifications` were not executed against production; live UI behavior awaits G1a migration deployment and manual browser smoke testing.
