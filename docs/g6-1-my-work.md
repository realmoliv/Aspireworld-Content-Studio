# G6.1 — My Work, Team Activity Feed & Team View

**Branch:** `feat/g6-1-my-work` (branched from `origin/main` `5bf6833`)  
**Scope:** Frontend + TypeScript types only (**zero** database migrations or rollbacks).

---

## 1. Schema Verification Against Existing Migration

Verified `src/lib/database.types.ts` against `supabase/migrations/20261125000000_collaboration_system.sql`:
- `comment_mentions` (`20261125000000_collaboration_system.sql:200-206`): `id`, `comment_id`, `mentioned_id`, `created_at`
- `activity_events` (`20261125000000_collaboration_system.sql:216-227`): `id`, `event_type`, `entity_type` (`'item' | 'lead' | 'comment' | 'asset' | 'system'`), `entity_id`, `actor_id`, `actor_name`, `summary`, `metadata`, `dedup_key`, `created_at`
- `change_events` (`20261125000000_collaboration_system.sql:238-253`): `id`, `entity_type`, `entity_id`, `change_type`, `field_name`, `old_value`, `new_value`, `actor_id`, `actor_name`, `affected_user_ids`, `summary`, `metadata`, `dedup_key`, `created_at`
- `change_acknowledgements` (`20261125000000_collaboration_system.sql:264-270`): `id`, `change_event_id`, `user_id`, `acknowledged_at`

---

## 2. Implemented Components & Privacy Rules

- **`src/lib/collaboration.ts` & `src/hooks/useActivityFeed.ts`:**
  - `selectMyWorkBuckets()`: Assigned to me (open), Created by me (`items.createdBy`), Overdue (reusing existing G1a/G3 `isOverdue` strictly), Awaiting my approval (`status === 'In Review'`, non-self `assigneeId !== userId`, admin/reviewer only).
  - `selectTeammateWorkload()`: Read-only teammate open items and overdue count with zero score/ledger exposure.
  - `useActivityFeed()`: Keyset-paginated `activity_events` (`created_at DESC, id DESC`, page size 20), filters for member/event type/entity type, error state classification (`schema_missing`, `permission_denied`, `network`, `empty`), and single deduplicated Realtime subscription cleaned up on unmount.
  - **Reviewer Privacy:** `useActivityFeed` explicitly restricts reviewer queries to `['item', 'asset', 'comment']` (never requesting `lead` or `system` rows client-side, backing up `activity: select scoped` RLS).
- **`src/views/MyWorkView.tsx`, `src/components/layout/AppLayout.tsx`, `src/App.tsx`, `src/index.css`:**
  - Added `/my-work` route behind `canAccessRoute(..., '/my-work')` (`canAccessStudio` fail-closed guard) with responsive layout (`320px–1440px`, light & dark themes).

---

## 3. Verification Results

- `tests/collaboration/collaboration.test.mjs`: **5 / 5 passed** (`EXIT:0`)
- Full 10-suite regression (`auth`, `items`, `accountability`, `leads`, `performance`, `analytics`, `analytics-ui`, `rewards`, `run-g5-suite`, `collaboration`): **117 passed, 0 failed, 1 skipped** (`TEST_DATABASE_URL` placeholder)
- `npm run build` (`tsc --noEmit && vite build`): **PASS** (`EXIT:0`)
- `git diff origin/main --stat`: **Zero** changes in `supabase/migrations/` or `supabase/rollbacks/`.
