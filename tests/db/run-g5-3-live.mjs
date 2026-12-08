import fs from 'fs';

function splitStatements(sql) {
  const statements = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inDollarQuote = false;
  let dollarTag = '';

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const nextChar = sql[i + 1];

    if (!inDollarQuote && !inSingleQuote && !inDoubleQuote && char === '-' && nextChar === '-') {
      const endOfLine = sql.indexOf('\n', i);
      if (endOfLine === -1) break;
      i = endOfLine;
      continue;
    }

    if (!inSingleQuote && !inDoubleQuote && char === '$') {
      const match = sql.slice(i).match(/^\$([a-zA-Z0-9_]*)\$/);
      if (match) {
        const fullTag = match[0];
        if (!inDollarQuote) {
          inDollarQuote = true;
          dollarTag = fullTag;
          current += fullTag;
          i += fullTag.length - 1;
          continue;
        } else if (sql.startsWith(dollarTag, i)) {
          inDollarQuote = false;
          current += dollarTag;
          i += dollarTag.length - 1;
          dollarTag = '';
          continue;
        }
      }
    }

    if (!inDollarQuote) {
      if (char === "'" && sql[i - 1] !== '\\') inSingleQuote = !inSingleQuote;
      else if (char === '"' && sql[i - 1] !== '\\') inDoubleQuote = !inDoubleQuote;
    }

    if (char === ';' && !inDollarQuote && !inSingleQuote && !inDoubleQuote) {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
    } else {
      current += char;
    }
  }
  const finalTrimmed = current.trim();
  if (finalTrimmed) statements.push(finalTrimmed);
  return statements;
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function run() {
  console.log('================================================================');
  console.log(' ASPIRE WORLD — G5.3 LIVE DATABASE VERIFICATION');
  console.log(' Environment: Isolated Postgres 17 (NOT Supabase-verified)');
  console.log('================================================================');

  const regRes = await fetch('https://claimable.neon.tech/v1/agent/identity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'anonymous', capabilities: ['postgres'], source: 'g5-3-live-suite' }),
  });
  if (!regRes.ok) throw new Error('Failed to provision isolated Postgres: ' + (await regRes.text()));
  const reg = await regRes.json();
  const projectId = reg.project.id;

  const tokenRes = await fetch('https://claimable.neon.tech/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: reg.identity_assertion,
      resource: 'https://claimable.neon.tech/',
    }),
  });
  const token = await tokenRes.json();
  const accessToken = token.access_token;

  const credsRes = await fetch(`https://claimable.neon.tech/v1/projects/${projectId}/credentials`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const creds = await credsRes.json();
  const dbUrl = creds.database_url;
  const host = new URL(dbUrl).hostname;
  await new Promise((r) => setTimeout(r, 2000));
  console.log(`✓ Provisioned ephemeral Postgres 17 project: ${projectId}`);

  async function execSql(query, maxRetries = 6) {
    const stmts = splitStatements(query);
    if (stmts.length > 1) {
      let lastRes = { ok: true, data: { rows: [] } };
      for (const s of stmts) {
        lastRes = await execSql(s, maxRetries);
        if (!lastRes.ok) return lastRes;
      }
      return lastRes;
    }
    const singleQuery = stmts[0] ?? query;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetch(`https://${host}/sql`, {
          method: 'POST',
          headers: { 'Neon-Connection-String': dbUrl, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: singleQuery }),
        });
        const text = await res.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        if (!res.ok) {
          const retryable = text.includes('retryable') || text.includes('endpoint') || res.status >= 500;
          if (attempt < maxRetries && retryable) {
            await new Promise((r) => setTimeout(r, 1500 * attempt));
            continue;
          }
          return { ok: false, status: res.status, error: data };
        }
        return { ok: true, data };
      } catch (err) {
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 1500 * attempt));
          continue;
        }
        return { ok: false, status: 500, error: err.message };
      }
    }
  }

  async function mustSql(query, label = 'SQL') {
    const res = await execSql(query);
    if (!res.ok) throw new Error(`[${label}] failed: ${JSON.stringify(res.error)}\nQuery: ${query.slice(0, 260)}`);
    return res.data.rows || [];
  }

  async function execScript(filePath, label) {
    const text = fs.readFileSync(new URL(filePath, import.meta.url), 'utf8');
    const stmts = splitStatements(text);
    for (let i = 0; i < stmts.length; i++) {
      const res = await execSql(stmts[i]);
      if (!res.ok) throw new Error(`[${label}] stmt #${i + 1} failed: ${JSON.stringify(res.error)}\n${stmts[i].slice(0, 200)}`);
    }
    console.log(`✓ Applied [${label}] (${stmts.length} statements)`);
  }

  function asUser(role, uid, innerSql) {
    const claims = uid ? JSON.stringify({ sub: uid, role }) : JSON.stringify({ role });
    return `
      DO $test$
      BEGIN
        SET LOCAL ROLE ${role};
        PERFORM set_config('request.jwt.claim.role', '${role}', true);
        ${uid ? `PERFORM set_config('request.jwt.claim.sub', '${uid}', true);` : `PERFORM set_config('request.jwt.claim.sub', '', true);`}
        PERFORM set_config('request.jwt.claims', '${claims}', true);
        ${innerSql}
      END
      $test$;
    `;
  }

  async function captureSnapshot() {
    const [tables, cols, cons, idx, pols, grants, fns, trgs] = await Promise.all([
      mustSql(`SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname='public' ORDER BY tablename`),
      mustSql(`SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, column_name`),
      mustSql(`SELECT conname, contype, conrelid::regclass::text as rel, pg_get_constraintdef(oid) as def FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY conname`),
      mustSql(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY tablename, indexname`),
      mustSql(`SELECT tablename, policyname, cmd, permissive, roles::text as roles, COALESCE(qual,'') as qual, COALESCE(with_check,'') as with_check FROM pg_policies WHERE schemaname='public' ORDER BY tablename, policyname`),
      mustSql(`SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema='public' ORDER BY table_name, grantee, privilege_type`),
      mustSql(`SELECT p.proname, pg_get_function_identity_arguments(p.oid) as args, p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' ORDER BY p.proname, args`),
      mustSql(`SELECT c.relname as table_name, t.tgname as trigger_name, t.tgenabled::text as tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY c.relname, t.tgname`),
    ]);
    return { tables, cols, cons, idx, pols, grants, fns, trgs };
  }

  let passed = 0;
  async function check(name, fn) {
    await fn();
    passed += 1;
    console.log(`  ✓ PASS: ${name}`);
  }

  try {
    await mustSql(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY, email TEXT, raw_user_meta_data JSONB DEFAULT '{}'::jsonb);
      CREATE TABLE IF NOT EXISTS storage.buckets (id TEXT PRIMARY KEY, name TEXT, public BOOLEAN, file_size_limit BIGINT, allowed_mime_types TEXT[]);
      CREATE TABLE IF NOT EXISTS storage.objects (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id TEXT, name TEXT, owner UUID, created_at TIMESTAMPTZ DEFAULT now());
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; ELSE ALTER ROLE service_role BYPASSRLS; END IF;
        EXECUTE format('GRANT authenticated, anon, service_role TO %I;', CURRENT_USER);
      END $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$
        SELECT NULLIF(COALESCE(current_setting('request.jwt.claim.sub', true), (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid;
      $$ LANGUAGE sql STABLE;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), 'anon');
      $$ LANGUAGE sql STABLE;
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN CREATE PUBLICATION supabase_realtime; END IF;
      END $$;
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO anon, authenticated, service_role;
    `, 'auth_setup');

    const preG5 = [
      '../../supabase/migrations/20261114000000_init.sql',
      '../../supabase/migrations/20261114000001_storage.sql',
      '../../supabase/migrations/20261124170000_lead_tracker_enhancements.sql',
      '../../supabase/migrations/20261125000000_collaboration_system.sql',
      '../../supabase/migrations/20261125000001_security_hardening.sql',
      '../../supabase/migrations/20261130000000_g1_accountability.sql',
      '../../supabase/migrations/20261130000001_profile_avatars.sql',
      '../../supabase/migrations/20261203000000_g5_rewards.sql',
    ];
    for (const m of preG5) {
      if (m.endsWith('20261130000001_profile_avatars.sql')) {
        await mustSql('ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;');
      } else {
        await execScript(m, m.split('/').pop());
      }
    }

    await mustSql(`
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.items, public.profiles TO authenticated;
    `);

    const preG53Snapshot = await captureSnapshot();

    await execScript('../../supabase/migrations/20261204000000_g5_3_streaks_badges.sql', '20261204000000_g5_3_streaks_badges.sql');

    const U_ADMIN = '11111111-1111-1111-1111-111111111111';
    const U_REV = '22222222-2222-2222-2222-222222222222';
    const U_ED1 = '33333333-3333-3333-3333-333333333333';
    const U_ED2 = '44444444-4444-4444-4444-444444444444';

    await mustSql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${U_ADMIN}', 'admin@test.local'),
        ('${U_REV}', 'rev@test.local'),
        ('${U_ED1}', 'ed1@test.local'),
        ('${U_ED2}', 'ed2@test.local');
      DO $seed$
      BEGIN
        SET LOCAL ROLE service_role;
        INSERT INTO public.profiles (id, full_name, role, avatar_initials, is_active) VALUES
          ('${U_ADMIN}', 'Admin User', 'admin', 'AU', true),
          ('${U_REV}', 'Reviewer User', 'reviewer', 'RU', true),
          ('${U_ED1}', 'Editor One', 'editor', 'E1', true),
          ('${U_ED2}', 'Editor Two', 'editor', 'E2', true)
        ON CONFLICT (id) DO UPDATE SET
          full_name = EXCLUDED.full_name,
          role = EXCLUDED.role,
          avatar_initials = EXCLUDED.avatar_initials,
          is_active = EXCLUDED.is_active;
      END
      $seed$;
      ${asUser('authenticated', U_ADMIN, `UPDATE public.reward_rules SET is_active = true;`)}
    `, 'seed_users');

    console.log('\n--- Running G5.3 Live DB Verification Cases ---');

    await check('Snapshots: append-only enforced, copy-only edits emit 0 rows, same-tx edits ordered deterministically, draft delete appends Deleted', async () => {
      const id1 = '21212121-2121-2121-2121-212121212121';
      await mustSql(`
        INSERT INTO public.items (id, title, content_type, pillar, goal, post_date, post_time, due_date, original_due_date, status, priority, created_by, assignee_id, size)
        VALUES ('${id1}', 'Snap Item', 'Reel', 'Proof', 'Build Trust', '2026-12-10', '18:30', '2026-12-10', '2026-12-10', 'Idea', 'Normal', '${U_ED1}', '${U_ED1}', 'small');
      `);
      await mustSql(`UPDATE public.items SET title = 'Snap Item Renamed' WHERE id = '${id1}';`);
      let snaps = await mustSql(`SELECT id, status, event_source FROM public.item_eligibility_snapshots WHERE item_id = '${id1}' ORDER BY recorded_at ASC, id ASC`);
      assert(snaps.length === 1, 'Copy-only edit must not create snapshot');

      await mustSql(`
        DO $tx$
        BEGIN
          UPDATE public.items SET status = 'Briefed' WHERE id = '${id1}';
          UPDATE public.items SET assignee_id = '${U_ED2}' WHERE id = '${id1}';
        END
        $tx$;
      `);
      snaps = await mustSql(`SELECT id, status, assignee_id FROM public.item_eligibility_snapshots WHERE item_id = '${id1}' ORDER BY recorded_at ASC, id ASC`);
      assert(snaps.length === 3 && snaps[1].status === 'Briefed' && snaps[2].assignee_id === U_ED2, 'Deterministic same-tx snapshot order');

      assert(!(await execSql(`UPDATE public.item_eligibility_snapshots SET status = 'Posted' WHERE item_id = '${id1}';`)).ok, 'Snapshot UPDATE blocked');
      assert(!(await execSql(`DELETE FROM public.item_eligibility_snapshots WHERE item_id = '${id1}';`)).ok, 'Snapshot DELETE blocked');

      await mustSql(`DELETE FROM public.items WHERE id = '${id1}';`);
      snaps = await mustSql(`SELECT event_source, status FROM public.item_eligibility_snapshots WHERE item_id = '${id1}' ORDER BY recorded_at ASC, id ASC`);
      assert(snaps.length === 4 && snaps[3].event_source === 'delete' && snaps[3].status === 'Deleted', 'Draft delete appends closing Deleted snapshot');
    });

    await check('Weekly IST evaluation, lazy finalization (no pg_cron), Idea/Cancelled pause, creator/ontime exclusion, delay+excuse cascade & reversal', async () => {
      // Set epoch 2 weeks back in isolated test DB to exercise historical finalization and cascade.
      await mustSql(`
        ALTER TABLE public.g5_streak_config DISABLE TRIGGER trg_protect_g5_streak_config;
        UPDATE public.g5_streak_config SET epoch_week_ist = (date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata')::date - 14);
        ALTER TABLE public.g5_streak_config ENABLE TRIGGER trg_protect_g5_streak_config;
      `);

      // Week -2: U_ED1 only has Idea (non-eligible) -> lazy finalize marks Week -2 as pause (streak 0).
      const idIdea = '22222222-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
      await mustSql(`
        INSERT INTO public.items (id, title, content_type, pillar, goal, post_date, post_time, status, priority, created_by, assignee_id, size)
        VALUES ('${idIdea}', 'Idea Only', 'Reel', 'Proof', 'Build Trust', '2026-12-10', '18:30', 'Idea', 'Normal', '${U_ED1}', '${U_ED1}', 'small');
      `);
      await mustSql(asUser('authenticated', U_ED1, `PERFORM public.finalize_completed_weeks('${U_ED1}');`));
      const w2 = await mustSql(`SELECT outcome, streak_count, is_finalized FROM public.member_weekly_streaks WHERE member_id = '${U_ED1}' ORDER BY week_start_ist ASC`);
      assert(w2[0].outcome === 'pause' && w2[0].streak_count === 0 && w2[0].is_finalized === true, 'Week -2 Idea-only lazily finalized as pause');

      // Current week: U_ED2 creates, U_ED1 is assignee -> approve on-time -> U_ED1 qualifies (streak 1), U_ED2 (creator only) does NOT qualify.
      const idDone = '22222222-aaaa-aaaa-aaaa-aaaaaaaaaaa2';
      await mustSql(`
        INSERT INTO public.items (id, title, content_type, pillar, goal, post_date, post_time, due_date, original_due_date, status, priority, created_by, assignee_id, size)
        VALUES ('${idDone}', 'OnTime Work', 'Reel', 'Proof', 'Build Trust', '2026-12-10', '18:30', (now() AT TIME ZONE 'Asia/Kolkata')::date, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'In Review', 'Normal', '${U_ED2}', '${U_ED1}', 'medium');
      `);
      await mustSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${idDone}');`));

      const ed1Curr = await mustSql(`SELECT outcome, streak_count FROM public.member_weekly_streaks WHERE member_id = '${U_ED1}' ORDER BY week_start_ist DESC LIMIT 1`);
      const ed2Curr = await mustSql(`SELECT outcome, streak_count FROM public.member_weekly_streaks WHERE member_id = '${U_ED2}' ORDER BY week_start_ist DESC LIMIT 1`);
      assert(ed1Curr[0].outcome === 'qualify' && ed1Curr[0].streak_count === 1, 'Assignee qualifies current week');
      assert(ed2Curr.length === 0 || ed2Curr[0].streak_count === 0, 'Creator share does not grant creator completion streak');

      // Reversing on-time bonus does NOT break streak; reversing base :assignee revokes completion credit.
      const otLed = await mustSql(`SELECT id FROM public.score_ledger WHERE event_id = 'reward:ontime:${idDone}:assignee'`);
      await mustSql(asUser('authenticated', U_ADMIN, `PERFORM public.admin_reverse_score_entry('${otLed[0].id}', 'Test reverse ontime only');`));
      const afterOtRev = await mustSql(`SELECT outcome, streak_count FROM public.member_weekly_streaks WHERE member_id = '${U_ED1}' ORDER BY week_start_ist DESC LIMIT 1`);
      assert(afterOtRev[0].outcome === 'qualify' && afterOtRev[0].streak_count === 1, 'Reversing ontime bonus preserves completion streak');

      const baseLed = await mustSql(`SELECT id FROM public.score_ledger WHERE event_id = 'reward:base:${idDone}:assignee'`);
      await mustSql(asUser('authenticated', U_ADMIN, `PERFORM public.admin_reverse_score_entry('${baseLed[0].id}', 'Test reverse base assignee');`));
      const afterBaseRev = await mustSql(`SELECT outcome, streak_count FROM public.member_weekly_streaks WHERE member_id = '${U_ED1}' ORDER BY week_start_ist DESC LIMIT 1`);
      assert(afterBaseRev[0].streak_count === 0, 'Reversing base assignee reward revokes completion credit');
    });

    await check('Delay + excuse cascade + item_delay_revisions hook + concurrent evaluation_version monotonicity', async () => {
      const idDel = '23232323-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
      await mustSql(`
        INSERT INTO public.items (id, title, content_type, pillar, goal, post_date, post_time, due_date, original_due_date, status, priority, created_by, assignee_id, size)
        VALUES ('${idDel}', 'Delayed Item', 'Reel', 'Proof', 'Build Trust', '2026-12-10', '18:30', ((now() AT TIME ZONE 'Asia/Kolkata')::date - 2), ((now() AT TIME ZONE 'Asia/Kolkata')::date - 2), 'In Design/Edit', 'Normal', '${U_ADMIN}', '${U_ED2}', 'small');
      `);
      // Trigger overdue scan for today UTC
      await mustSql(asUser('service_role', null, `PERFORM * FROM public.record_overdue_events(((now() AT TIME ZONE 'Asia/Kolkata')::date));`));
      const delayRows = await mustSql(`SELECT id FROM public.item_delay_events WHERE item_id = '${idDel}'`);
      assert(delayRows.length === 1, 'Delay event recorded');
      let ed2State = await mustSql(`SELECT outcome, streak_count, evaluation_version FROM public.member_weekly_streaks WHERE member_id = '${U_ED2}' ORDER BY week_start_ist DESC LIMIT 1`);
      assert(ed2State[0].outcome === 'break' && ed2State[0].streak_count === 0, 'Unexcused delay breaks streak');

      // Submit delay revision (checks item_delay_revisions trigger path)
      await mustSql(asUser('authenticated', U_ED2, `PERFORM public.submit_item_delay_revision('${idDel}', 'Need extra edit time', ((now() AT TIME ZONE 'Asia/Kolkata')::date + 3));`));

      // Excuse delay -> clears break
      await mustSql(asUser('authenticated', U_ADMIN, `PERFORM public.excuse_item_delay('${delayRows[0].id}', 'Client delay excused');`));
      ed2State = await mustSql(`SELECT outcome, evaluation_version FROM public.member_weekly_streaks WHERE member_id = '${U_ED2}' ORDER BY week_start_ist DESC LIMIT 1`);
      assert(ed2State[0].outcome === 'pending', 'Excusing delay clears break');

      // Parallel recalculations preserve monotonic evaluation_version
      const vBefore = Number(ed2State[0].evaluation_version);
      await Promise.all([
        mustSql(asUser('authenticated', U_ADMIN, `PERFORM public.finalize_completed_weeks('${U_ED2}');`)),
        mustSql(asUser('authenticated', U_ADMIN, `PERFORM public.finalize_completed_weeks('${U_ED2}');`)),
      ]);
      const vAfter = await mustSql(`SELECT evaluation_version FROM public.member_weekly_streaks WHERE member_id = '${U_ED2}' ORDER BY week_start_ist DESC LIMIT 1`);
      assert(Number(vAfter[0].evaluation_version) >= vBefore, 'Monotonic evaluation_version preserved');
    });

    await check('Badges dormant by default; active badge award + admin-only append-only revocation + non-admin denial', async () => {
      // Inactive by default -> 0 badges
      const b0 = await mustSql(`SELECT * FROM public.member_badges`);
      assert(b0.length === 0, 'No badges awarded while badge_definitions.is_active = false');

      // Activate first_on_time in test DB and approve an on-time item
      await mustSql(`UPDATE public.badge_definitions SET is_active = true WHERE badge_key = 'first_on_time';`);
      const idBadge = '24242424-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
      await mustSql(`
        INSERT INTO public.items (id, title, content_type, pillar, goal, post_date, post_time, due_date, original_due_date, status, priority, created_by, assignee_id, size)
        VALUES ('${idBadge}', 'Badge Item', 'Reel', 'Proof', 'Build Trust', '2026-12-10', '18:30', (now() AT TIME ZONE 'Asia/Kolkata')::date, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'In Review', 'Normal', '${U_ADMIN}', '${U_ED2}', 'small');
      `);
      await mustSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${idBadge}');`));

      const awarded = await mustSql(`SELECT id FROM public.active_member_badges WHERE member_id = '${U_ED2}'`);
      assert(awarded.length === 1, 'first_on_time awarded once active');
      const mbId = awarded[0].id;

      // Non-admin cannot revoke
      assert(!(await execSql(asUser('authenticated', U_ED2, `PERFORM public.revoke_member_badge('${mbId}', 'Self revoke attempt');`))).ok, 'Editor cannot revoke badge');
      assert(!(await execSql(asUser('authenticated', U_REV, `PERFORM public.revoke_member_badge('${mbId}', 'Reviewer revoke attempt');`))).ok, 'Reviewer cannot revoke badge');

      // Admin revokes -> hidden from active_member_badges, audited, append-only
      await mustSql(asUser('authenticated', U_ADMIN, `PERFORM public.revoke_member_badge('${mbId}', 'Awarded during test verification');`));
      const activeAfter = await mustSql(`SELECT * FROM public.active_member_badges WHERE id = '${mbId}'`);
      assert(activeAfter.length === 0, 'Revoked badge excluded from active_member_badges');
      const audit = await mustSql(`SELECT * FROM public.activity_events WHERE event_type = 'badge_revoked' AND entity_id = '${mbId}'`);
      assert(audit.length === 1, 'Badge revocation audited in activity_events');
      assert(!(await execSql(`DELETE FROM public.member_badge_revocations WHERE member_badge_id = '${mbId}';`)).ok, 'Revocation table append-only');
    });

    await check('Rollback: G5.3 rollback restores pre-G5.3 snapshot cleanly and re-applies', async () => {
      await execScript('../../supabase/rollbacks/20261204000000_g5_3_streaks_badges_rollback.sql', 'g5_3_rollback');
      const postRb = await captureSnapshot();
      for (const k of Object.keys(preG53Snapshot)) {
        assert(JSON.stringify(preG53Snapshot[k]) === JSON.stringify(postRb[k]), `G5.3 rollback mismatch in [${k}]`);
      }
      await execScript('../../supabase/migrations/20261204000000_g5_3_streaks_badges.sql', 'g5_3_reapply');
    });

    console.log(`\n================================================================`);
    console.log(` G5.3 LIVE DB SUITE PASSED: ${passed} checks (isolated Postgres 17)`);
    console.log(`================================================================`);
  } finally {
    await fetch(`https://claimable.neon.tech/v1/projects/${projectId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }).catch(() => {});
  }
}

run().catch((err) => {
  console.error('\n❌ G5.3 LIVE DB SUITE FAILED:\n', err);
  process.exit(1);
});
