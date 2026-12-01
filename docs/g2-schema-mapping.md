# G2 — Performance Dashboard: Schema Mapping & Deadline Semantics

**Branch:** `feature/g2-performance-dashboard` (from `origin/main` `92d958b`)  
**Scope:** Strictly read-only dashboard at `/performance` backed by G1a database objects ([20261130000000_g1_accountability.sql](file:///c:/Users/kumar/OneDrive/Desktop/AW-update/Aspire%20World%20Content%20Studio/supabase/migrations/20261130000000_g1_accountability.sql)) and [20261125000000_collaboration_system.sql](file:///c:/Users/kumar/OneDrive/Desktop/AW-update/Aspire%20World%20Content%20Studio/supabase/migrations/20261125000000_collaboration_system.sql).

---

## 1. Frontend Query -> Real Schema Mapping

| Dashboard Need | Supabase Object | Exact Columns Selected | Notes |
|---|---|---|---|
| **Team Roster & Avatars** | `public.profiles` (table) | `id, full_name, role, avatar_initials, avatar_url, is_active` | Read-only; combined with `avatar_url` fallback via `getTeamMemberAvatar()` |
| **Work & Accountability Status** | `public.item_accountability_summary` (view, `security_invoker = true`) | `item_id, title, status, assignee_id, due_date, original_due_date, completed_at, cancelled_at, is_completed, is_cancelled, is_overdue, delay_event_count, revision_count, is_excused, needs_delay_explanation, latest_detected_at, latest_delay_reason, latest_revised_due_date` | Exposes zero scores and zero lead data |
| **Fallback Item Counts (Pre-G1a DB)** | `public.items` (table) | `id, title, status, assignee_id, post_date` | Used ONLY when G1a views/tables are missing (`schema_missing` -> labeled `Partial — accountability data unavailable`) |
| **Member Score Totals** | `public.member_score_totals` (view, `security_invoker = true`) | `member_id, full_name, role, is_active, total_score, ledger_entry_count, last_scored_at` | **Not queried** by `reviewer`; scoped to `member_id = auth.uid()` for `editor` |
| **Score Ledger History** | `public.score_ledger` (table, append-only) | `id, event_id, member_id, item_id, delay_event_id, policy_id, entry_type, point_delta, reason, actor_id, source_event_type, source_event_id, reversal_of_id, created_at` | Paginated (`range(offset, offset + limit - 1)`), ordered `created_at DESC`; **not queried** by `reviewer`; scoped to `member_id = auth.uid()` for `editor` |

---

## 2. Actual RLS Visibility Matrix (Verified from Migrations)

All G1a objects require `public.is_member()` (`auth.uid() IS NOT NULL` and `profiles.is_active = true` with `role IN ('admin', 'editor', 'reviewer')`).

| Object | `admin` (Active) | `editor` (Active) | `reviewer` (Active) | Inactive / `anon` |
|---|---|---|---|---|
| `public.profiles` | `SELECT` all (`profiles: select for authenticated`) | `SELECT` all | `SELECT` all | Blocked from studio by fail-closed `useAuth` & `is_member()` |
| `public.items` | `SELECT` all (`items: select for members`) | `SELECT` all | `SELECT` all | `0` rows (`is_member()` false) |
| `public.item_accountability_summary` (`security_invoker`) | `SELECT` all items (`item_delay_events`, `item_delay_revisions`, `item_delay_excuses` all allow active `is_member()` when parent `items` row is visible) | `SELECT` all items | `SELECT` all items (delay reasons/dates visible; zero scores; zero leads) | `0` rows |
| `public.member_score_totals` (`security_invoker`) | `SELECT` all active members + deactivated members with ledger rows | `SELECT` **own row only** (`p.id = auth.uid() AND p.is_active = true`) | `0` rows (`p.id = auth.uid()` returns own `0`-row placeholder or filtered by UI — UI **must never query** as `reviewer`) | `0` rows |
| `public.score_ledger` (`score_ledger: select own or admin`) | `SELECT` all ledger rows | `SELECT` **own rows only** (`member_id = auth.uid()`) | `0` rows (UI **must never query** as `reviewer`) | `0` rows |
| `public.leads` | `SELECT` all (`leads: select for admin/editor`) | `SELECT` all | `0` rows | `0` rows |

---

## 3. Deadline, Delay & On-Time Semantics

1. **`original_due_date` (Immutable):** Auto-captured from the item's initial `due_date` by `protect_item_deadline_immutability()` (`20261130000000_g1_accountability.sql:231-273`). Cannot be changed or cleared once set. Existing pre-G1 items without a `due_date` keep `original_due_date = NULL` (`post_date` is publish date, never deadline).
2. **`due_date` (Current Effective Deadline):** May be extended past `original_due_date` via `submit_item_delay_revision()`, which appends to `item_delay_revisions` while preserving `original_due_date`.
3. **`completed_at` / `cancelled_at`:** Maintained by `protect_item_deadline_immutability()`: `completed_at` is populated when `status IN ('Approved', 'Scheduled', 'Posted')` and cleared if reopened; `cancelled_at` is populated when `status = 'Cancelled'`.
4. **`item_delay_events` & `item_delay_excuses`:** One immutable row per missed deadline (`(item_id, effective_due_date)`), classified as `'overdue_initial'` or `'overdue_revised'`. Excusing a delay appends to `item_delay_excuses` and inserts a `'reversal'` row in `score_ledger`, neutralizing the score deduction without erasing the delay history.
5. **Mutually Exclusive Item Work Classification:**
   - `cancelled`: `status === 'Cancelled'` (excluded from pending, completed, overdue, and on-time denominator).
   - `overdue`: not cancelled, not completed, and `is_overdue === true` (past `due_date` in UTC per G1a view `20261130000000:1270`).
   - `pending`: not cancelled, not completed, and `!is_overdue`.
   - `completed_ontime`: `status IN ('Approved', 'Scheduled', 'Posted')`, `original_due_date !== null`, `completed_at` (UTC date `YYYY-MM-DD`) `<= original_due_date`, and `delay_event_count === 0`.
   - `completed_late`: `status IN ('Approved', 'Scheduled', 'Posted')`, `original_due_date !== null`, and (`completed_at` UTC date `> original_due_date` OR `delay_event_count > 0`).
   - *No-deadline completed items (`original_due_date === null`):* Counted in `completed` work totals, **excluded** from the on-time delivery rate denominator.
6. **On-Time Delivery Rate Formula:**
   $$\text{On-Time Delivery Rate (\%)} = \text{round}\left(\frac{\text{completed\_ontime}}{\text{completed\_ontime} + \text{completed\_late} + \text{overdue}} \times 100\right)$$
   - When the denominator is `0`, returns `null` and renders as `"—"`.
7. **Timezone Boundaries:**
   - G1a SQL computes `is_overdue` using `(now() AT TIME ZONE 'UTC')::date` (`DATE` equality/comparison).
   - Dashboard period filters (`All Time`, `This Month`, `Last 30 Days`) compute calendar boundaries in **`Asia/Kolkata`** (`Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })`), while `completed_at <= original_due_date` compares the UTC `YYYY-MM-DD` date of `completed_at` against `original_due_date` to stay consistent with G1a's `DATE` trigger/view logic.
