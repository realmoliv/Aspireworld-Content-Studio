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
      if (char === "'" && sql[i - 1] !== '\\') {
        inSingleQuote = !inSingleQuote;
      } else if (char === '"' && sql[i - 1] !== '\\') {
        inDoubleQuote = !inDoubleQuote;
      }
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
  console.log(' ASPIRE WORLD — G5.1–G5.2 LIVE DATABASE VERIFICATION');
  console.log(' Environment: Isolated Postgres 17 (NOT Supabase-verified)');
  console.log('================================================================');

  let projectId = null;
  let accessToken = null;
  let dbUrl = process.env.TEST_DATABASE_URL || '';

  if (!dbUrl) {
    const regRes = await fetch('https://claimable.neon.tech/v1/agent/identity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'anonymous', capabilities: ['postgres'], source: 'g5-live-suite' }),
    });
    if (!regRes.ok) throw new Error('Failed to provision isolated Postgres: ' + (await regRes.text()));
    const reg = await regRes.json();
    projectId = reg.project.id;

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
    accessToken = token.access_token;

    const credsRes = await fetch(`https://claimable.neon.tech/v1/projects/${projectId}/credentials`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const creds = await credsRes.json();
    dbUrl = creds.database_url;
    await new Promise((r) => setTimeout(r, 2000));
    console.log(`✓ Provisioned ephemeral Postgres 17 project: ${projectId}`);
  } else {
    console.log('✓ Using TEST_DATABASE_URL');
  }

  const host = new URL(dbUrl).hostname;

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
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
        if (!res.ok) {
          const retryable =
            text.includes('retryable') || text.includes('endpoint') || res.status >= 500;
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
    if (!res.ok) {
      throw new Error(`[${label}] failed: ${JSON.stringify(res.error)}\nQuery: ${query.slice(0, 300)}`);
    }
    return res.data.rows || [];
  }

  async function execScript(filePath, label) {
    const text = fs.readFileSync(new URL(filePath, import.meta.url), 'utf8');
    const stmts = splitStatements(text);
    for (let i = 0; i < stmts.length; i++) {
      const res = await execSql(stmts[i]);
      if (!res.ok) {
        throw new Error(`[${label}] stmt #${i + 1} failed: ${JSON.stringify(res.error)}\n${stmts[i].slice(0, 200)}`);
      }
    }
    console.log(`✓ Applied [${label}] (${stmts.length} statements)`);
  }

  function asUser(role, uid, innerSql) {
    const claims = uid
      ? JSON.stringify({ sub: uid, role })
      : JSON.stringify({ role });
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
    // 1. Emulate Supabase auth & roles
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

    // 2. Apply pre-G5 migrations
    const preG5 = [
      '../../supabase/migrations/20261114000000_init.sql',
      '../../supabase/migrations/20261114000001_storage.sql',
      '../../supabase/migrations/20261124170000_lead_tracker_enhancements.sql',
      '../../supabase/migrations/20261125000000_collaboration_system.sql',
      '../../supabase/migrations/20261125000001_security_hardening.sql',
      '../../supabase/migrations/20261130000000_g1_accountability.sql',
      '../../supabase/migrations/20261130000001_profile_avatars.sql',
    ];
    for (const m of preG5) {
      if (m.endsWith('20261130000001_profile_avatars.sql')) {
        await mustSql('ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;', '20261130000001_profile_avatars.sql (schema only)');
        console.log('✓ Applied [20261130000001_profile_avatars.sql] (schema only; skipped pre-existing malformed UUID seed)');
      } else {
        await execScript(m, m.split('/').pop());
      }
    }

    await mustSql(`
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.items, public.profiles TO authenticated;
    `, 'grant_service_role_pre_g5');

    const preG5Snapshot = await captureSnapshot();

    // Seed synthetic users & legacy pre-G5 items BEFORE applying G5 migration
    const U_ADMIN = '11111111-1111-1111-1111-111111111111';
    const U_REV = '22222222-2222-2222-2222-222222222222';
    const U_ED1 = '33333333-3333-3333-3333-333333333333';
    const U_ED2 = '44444444-4444-4444-4444-444444444444';
    const U_INACT = '55555555-5555-5555-5555-555555555555';
    const I_LEGACY = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1';

    await mustSql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${U_ADMIN}', 'admin@test.local'),
        ('${U_REV}', 'rev@test.local'),
        ('${U_ED1}', 'ed1@test.local'),
        ('${U_ED2}', 'ed2@test.local'),
        ('${U_INACT}', 'inact@test.local');
      DO $seed$
      BEGIN
        SET LOCAL ROLE service_role;
        INSERT INTO public.profiles (id, full_name, role, avatar_initials, is_active) VALUES
          ('${U_ADMIN}', 'Admin User', 'admin', 'AU', true),
          ('${U_REV}', 'Reviewer User', 'reviewer', 'RU', true),
          ('${U_ED1}', 'Editor One', 'editor', 'E1', true),
          ('${U_ED2}', 'Editor Two', 'editor', 'E2', true),
          ('${U_INACT}', 'Inactive User', 'editor', 'IU', false)
        ON CONFLICT (id) DO UPDATE SET
          full_name = EXCLUDED.full_name,
          role = EXCLUDED.role,
          avatar_initials = EXCLUDED.avatar_initials,
          is_active = EXCLUDED.is_active;
      END
      $seed$;
      INSERT INTO public.items (id, title, content_type, pillar, goal, post_date, post_time, status, priority, created_by, assignee_id)
      VALUES ('${I_LEGACY}', 'Legacy Scheduled Item', 'Reel', 'Proof', 'Build Trust', '2026-12-01', '18:30', 'Scheduled', 'Normal', '${U_ADMIN}', '${U_ED1}');
    `, 'seed_pre_g5');

    // 3. Apply G5 migration
    await execScript('../../supabase/migrations/20261203000000_g5_rewards.sql', '20261203000000_g5_rewards.sql');

    // Helper to create an item as Editor 1 in In Review
    async function createInReviewItem(id, { size = null, creator = U_ED1, assignee = U_ED2, dueExpr = `'2026-12-03'::date` } = {}) {
      await mustSql(`
        INSERT INTO public.items (id, title, content_type, pillar, goal, post_date, post_time, due_date, original_due_date, status, priority, created_by, assignee_id, size)
        VALUES ('${id}', 'Item ${id.slice(0, 6)}', 'Reel', 'Proof', 'Build Trust', '2026-12-10', '18:30', ${dueExpr}, ${dueExpr}, 'In Review', 'Normal', '${creator}', ${assignee ? `'${assignee}'` : 'NULL'}, ${size ? `'${size}'` : 'NULL'});
      `, `create_${id.slice(0, 6)}`);
    }

    console.log('\n--- Running Live DB Verification Cases ---');

    await check('Grandfathering: pre-existing Scheduled item marked legacy, 0 rewards, Scheduled -> Posted works', async () => {
      const rows = await mustSql(`SELECT size, has_been_approved_once, is_legacy_approved FROM public.items WHERE id = '${I_LEGACY}'`);
      assert(rows[0].size === null, 'Legacy item size must remain NULL');
      assert(rows[0].has_been_approved_once === true, 'Legacy item has_been_approved_once must be true');
      assert(rows[0].is_legacy_approved === true, 'Legacy item is_legacy_approved must be true');
      const ledger = await mustSql(`SELECT * FROM public.score_ledger WHERE item_id = '${I_LEGACY}'`);
      assert(ledger.length === 0, 'No retroactive rewards');
      await mustSql(asUser('authenticated', U_ED1, `UPDATE public.items SET status = 'Posted' WHERE id = '${I_LEGACY}';`));
    });

    await check('Shadow mode (rules_inactive): approval succeeds, reward_issued=false, reward_skip_reason=rules_inactive, 0 ledger rows', async () => {
      const id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1';
      await createInReviewItem(id, { size: 'medium' });
      const res = await execSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${id}');`));
      assert(res.ok, 'Approval should succeed when rules inactive: ' + JSON.stringify(res.error));
      const ev = await mustSql(`SELECT reward_issued, reward_skip_reason FROM public.item_approval_events WHERE item_id = '${id}'`);
      assert(ev[0].reward_issued === false && ev[0].reward_skip_reason === 'rules_inactive', 'Expected rules_inactive skip reason');
      const ledger = await mustSql(`SELECT * FROM public.score_ledger WHERE item_id = '${id}'`);
      assert(ledger.length === 0, 'No ledger rows when rules inactive');
    });

    await check('Rules governance: non-admin cannot toggle, admin cannot edit point_delta, admin toggle audited', async () => {
      const edAttempt = await execSql(asUser('authenticated', U_ED1, `
        DECLARE v_cnt INT;
        BEGIN
          UPDATE public.reward_rules SET is_active = true WHERE rule_key = 'base_small';
          GET DIAGNOSTICS v_cnt = ROW_COUNT;
          IF v_cnt > 0 THEN RAISE EXCEPTION 'Editor unexpectedly updated reward_rules'; END IF;
        END;
      `));
      assert(edAttempt.ok, 'Editor update affected 0 rows (blocked by RLS)');
      const amtAttempt = await execSql(asUser('authenticated', U_ADMIN, `UPDATE public.reward_rules SET point_delta = 99 WHERE rule_key = 'base_small';`));
      assert(!amtAttempt.ok, 'Admin cannot edit point_delta');
      await mustSql(asUser('authenticated', U_ADMIN, `UPDATE public.reward_rules SET is_active = true;`));
      const audit = await mustSql(`SELECT event_type FROM public.activity_events WHERE event_type = 'reward_rule_activated'`);
      assert(audit.length === 4, 'Expected 4 activation audit events');
    });

    await check('Shadow edge case: item approved during shadow, reopened, re-approved after activation still issues 0 rewards', async () => {
      const id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1';
      await mustSql(asUser('authenticated', U_ED1, `UPDATE public.items SET status = 'In Review' WHERE id = '${id}';`));
      await mustSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${id}');`));
      const ev = await mustSql(`SELECT approval_seq, reward_issued, reward_skip_reason FROM public.item_approval_events WHERE item_id = '${id}' ORDER BY approval_seq`);
      assert(ev.length === 2 && ev[1].reward_issued === false && ev[1].reward_skip_reason === 'already_rewarded', 'Re-approval must not issue retroactive reward');
      const ledger = await mustSql(`SELECT * FROM public.score_ledger WHERE item_id = '${id}'`);
      assert(ledger.length === 0, 'Still zero ledger rows');
    });

    await check('Auth boundaries: admin ok, reviewer ok, editor denied, assignee denied, inactive denied, anon denied', async () => {
      const idAdmin = 'cccccccc-cccc-cccc-cccc-ccccccccccc1';
      await createInReviewItem(idAdmin, { size: 'small', creator: U_ED1, assignee: U_ED2 });
      const rEd = await execSql(asUser('authenticated', U_ED1, `PERFORM * FROM public.approve_item('${idAdmin}');`));
      assert(!rEd.ok, 'Editor denied');
      const rSelf = await execSql(asUser('authenticated', U_ED2, `PERFORM * FROM public.approve_item('${idAdmin}');`));
      assert(!rSelf.ok, 'Assignee self-approval denied');
      const rAnon = await execSql(asUser('anon', null, `PERFORM * FROM public.approve_item('${idAdmin}');`));
      assert(!rAnon.ok, 'Anon denied');
      await mustSql(`DO $t$ BEGIN SET LOCAL ROLE service_role; UPDATE public.profiles SET is_active = false WHERE id = '${U_REV}'; END $t$;`);
      const rInact = await execSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${idAdmin}');`));
      assert(!rInact.ok, 'Inactive reviewer denied');
      await mustSql(`DO $t$ BEGIN SET LOCAL ROLE service_role; UPDATE public.profiles SET is_active = true WHERE id = '${U_REV}'; END $t$;`);
      const rAdmin = await execSql(asUser('authenticated', U_ADMIN, `PERFORM * FROM public.approve_item('${idAdmin}');`));
      assert(rAdmin.ok, 'Active admin allowed');
    });

    await check('Bypass attempts: direct Approved/approved_by/approved_at as authenticated & service_role denied; forged GUC denied; INSERT Approved denied; In Review -> Scheduled denied; reopened skip denied', async () => {
      const id = 'dddddddd-dddd-dddd-dddd-ddddddddddd1';
      await createInReviewItem(id, { size: 'medium' });
      for (const role of ['authenticated', 'service_role']) {
        const uid = role === 'authenticated' ? U_ADMIN : null;
        assert(!(await execSql(asUser(role, uid, `UPDATE public.items SET status = 'Approved' WHERE id = '${id}';`))).ok, `${role} direct Approved denied`);
        assert(!(await execSql(asUser(role, uid, `UPDATE public.items SET approved_by = '${U_ADMIN}' WHERE id = '${id}';`))).ok, `${role} approved_by denied`);
        assert(!(await execSql(asUser(role, uid, `UPDATE public.items SET approved_at = now() WHERE id = '${id}';`))).ok, `${role} approved_at denied`);
      }
      assert(!(await execSql(asUser('authenticated', U_ADMIN, `PERFORM set_config('app.g5_approve_nonce','forged',true); UPDATE public.items SET status='Approved' WHERE id='${id}';`))).ok, 'Forged GUC denied');
      assert(!(await execSql(asUser('authenticated', U_ADMIN, `INSERT INTO public.items (title, content_type, pillar, goal, post_date, post_time, status, priority, created_by) VALUES ('X','Reel','Proof','Build Trust','2026-12-10','18:30','Approved','Normal','${U_ADMIN}');`))).ok, 'INSERT Approved denied');
      assert(!(await execSql(asUser('authenticated', U_ADMIN, `UPDATE public.items SET status = 'Scheduled' WHERE id = '${id}';`))).ok, 'In Review -> Scheduled denied');
      await mustSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${id}');`));
      await mustSql(asUser('authenticated', U_ED1, `UPDATE public.items SET status = 'In Review' WHERE id = '${id}';`));
      assert(!(await execSql(asUser('authenticated', U_ED1, `UPDATE public.items SET status = 'Scheduled' WHERE id = '${id}';`))).ok, 'Reopened item skipping re-approval denied');
    });

    await check('Null size rejected with readable error', async () => {
      const id = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee1';
      await createInReviewItem(id, { size: null });
      const res = await execSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${id}');`));
      assert(!res.ok && JSON.stringify(res.error).includes('Item size'), 'Null size rejected');
    });

    await check('Rewards & IST boundaries: small(1/2), medium(2/3), large(4/4), on-time(+2:1/1) vs late(0), IST midnight SQL boundary, solo, inactive creator', async () => {
      const istBoundary = await mustSql(`
        SELECT
          ('2026-12-03T18:29:59Z'::timestamptz AT TIME ZONE 'Asia/Kolkata')::date::text AS before_midnight,
          ('2026-12-03T18:30:00Z'::timestamptz AT TIME ZONE 'Asia/Kolkata')::date::text AS after_midnight
      `);
      assert(istBoundary[0].before_midnight === '2026-12-03', '18:29:59Z must be 2026-12-03 IST');
      assert(istBoundary[0].after_midnight === '2026-12-04', '18:30:00Z must be 2026-12-04 IST');

      const idOnTime = 'ffffffff-ffff-ffff-ffff-fffffffffff1';
      await createInReviewItem(idOnTime, { size: 'medium', creator: U_ED1, assignee: U_ED2, dueExpr: `(now() AT TIME ZONE 'Asia/Kolkata')::date` });
      await mustSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${idOnTime}');`));
      const rows1 = await mustSql(`SELECT event_id, member_id, point_delta FROM public.score_ledger WHERE item_id = '${idOnTime}' ORDER BY event_id`);
      assert(rows1.length === 4, '4 ledger rows for medium on-time split');
      assert(rows1.find((r) => r.event_id === `reward:base:${idOnTime}:creator`).point_delta === 2, 'Medium creator = 2');
      assert(rows1.find((r) => r.event_id === `reward:base:${idOnTime}:assignee`).point_delta === 3, 'Medium assignee = 3');
      assert(rows1.find((r) => r.event_id === `reward:ontime:${idOnTime}:creator`).point_delta === 1, 'On-time creator = 1');
      assert(rows1.find((r) => r.event_id === `reward:ontime:${idOnTime}:assignee`).point_delta === 1, 'On-time assignee = 1');

      const idLate = 'ffffffff-ffff-ffff-ffff-fffffffffff2';
      await createInReviewItem(idLate, { size: 'large', creator: U_INACT, assignee: U_ED2, dueExpr: `((now() AT TIME ZONE 'Asia/Kolkata')::date - 1)` });
      await mustSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${idLate}');`));
      const rows2 = await mustSql(`SELECT event_id, member_id, point_delta FROM public.score_ledger WHERE item_id = '${idLate}' ORDER BY event_id`);
      assert(rows2.length === 2, '2 ledger rows for late large (inactive creator retains share)');
      assert(rows2.find((r) => r.event_id === `reward:base:${idLate}:creator`).point_delta === 4, 'Large inactive creator = 4');
      assert(rows2.find((r) => r.event_id === `reward:base:${idLate}:assignee`).point_delta === 4, 'Large assignee = 4');

      const idSolo = 'ffffffff-ffff-ffff-ffff-fffffffffff3';
      await createInReviewItem(idSolo, { size: 'small', creator: U_ED1, assignee: U_ED1, dueExpr: `(now() AT TIME ZONE 'Asia/Kolkata')::date` });
      await mustSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${idSolo}');`));
      const rows3 = await mustSql(`SELECT event_id, point_delta FROM public.score_ledger WHERE item_id = '${idSolo}' ORDER BY event_id`);
      assert(rows3.length === 2, '2 solo rows (base + ontime)');
      assert(rows3.find((r) => r.event_id === `reward:base:${idSolo}:solo`).point_delta === 3, 'Solo small = 3');
      assert(rows3.find((r) => r.event_id === `reward:ontime:${idSolo}:solo`).point_delta === 2, 'Solo on-time = 2');
    });

    await check('Idempotency: duplicate call & reopen+re-approve issue 0 extra rows', async () => {
      const id = 'ffffffff-ffff-ffff-ffff-fffffffffff1';
      assert(!(await execSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${id}');`))).ok, 'Duplicate call on Approved rejected');
      await mustSql(asUser('authenticated', U_ED1, `UPDATE public.items SET status = 'In Review' WHERE id = '${id}';`));
      await mustSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${id}');`));
      const rows = await mustSql(`SELECT * FROM public.score_ledger WHERE item_id = '${id}'`);
      assert(rows.length === 4, 'No duplicate ledger rows after re-approval');
    });

    await check('Atomicity: forced failure on 2nd ledger row rolls back status, event, and 1st ledger row', async () => {
      const id = '12121212-1212-1212-1212-121212121212';
      await createInReviewItem(id, { size: 'small' });
      await mustSql(`
        CREATE OR REPLACE FUNCTION public._test_fail_second_ledger() RETURNS TRIGGER AS $$
        BEGIN
          IF NEW.event_id LIKE 'reward:base:%:assignee' THEN RAISE EXCEPTION 'Forced ledger failure'; END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_test_fail_ledger BEFORE INSERT ON public.score_ledger FOR EACH ROW EXECUTE FUNCTION public._test_fail_second_ledger();
      `);
      const res = await execSql(asUser('authenticated', U_REV, `PERFORM * FROM public.approve_item('${id}');`));
      assert(!res.ok, 'Expected forced failure');
      await mustSql(`DROP TRIGGER trg_test_fail_ledger ON public.score_ledger; DROP FUNCTION public._test_fail_second_ledger();`);
      const st = await mustSql(`SELECT status FROM public.items WHERE id = '${id}'`);
      assert(st[0].status === 'In Review', 'Status rolled back');
      const ev = await mustSql(`SELECT * FROM public.item_approval_events WHERE item_id = '${id}'`);
      assert(ev.length === 0, 'Event rolled back');
      const ld = await mustSql(`SELECT * FROM public.score_ledger WHERE item_id = '${id}'`);
      assert(ld.length === 0, 'All ledger rows rolled back');
    });

    await check('Concurrency: two parallel approve_item() calls on separate connections -> exactly 1 succeeds and 1 reward set', async () => {
      const id = '13131313-1313-1313-1313-131313131313';
      await createInReviewItem(id, { size: 'small', dueExpr: `(now() AT TIME ZONE 'Asia/Kolkata')::date` });
      const [r1, r2] = await Promise.all([
        execSql(asUser('authenticated', U_REV, `PERFORM pg_sleep(0.2); PERFORM * FROM public.approve_item('${id}');`)),
        execSql(asUser('authenticated', U_ADMIN, `PERFORM pg_sleep(0.2); PERFORM * FROM public.approve_item('${id}');`)),
      ]);
      assert((r1.ok && !r2.ok) || (!r1.ok && r2.ok), 'Exactly one parallel approval succeeds');
      const ld = await mustSql(`SELECT * FROM public.score_ledger WHERE item_id = '${id}'`);
      assert(ld.length === 4, 'Exactly one reward set');
    });

    await check('Deletion: draft item deletable; item with approval/ledger blocked', async () => {
      const idDraft = '14141414-1414-1414-1414-141414141414';
      await createInReviewItem(idDraft, { size: 'small' });
      await mustSql(asUser('authenticated', U_ADMIN, `DELETE FROM public.items WHERE id = '${idDraft}';`));
      const blocked = await execSql(asUser('authenticated', U_ADMIN, `DELETE FROM public.items WHERE id = 'ffffffff-ffff-ffff-ffff-fffffffffff1';`));
      assert(!blocked.ok, 'Approved/rewarded item deletion blocked');
    });

    await check('G1a regression: submit_item_delay_revision, reversal, member_score_totals', async () => {
      const idRev = '15151515-1515-1515-1515-151515151515';
      await createInReviewItem(idRev, { size: 'small', dueExpr: `'2026-12-01'::date` });
      await mustSql(asUser('authenticated', U_ED1, `UPDATE public.items SET status = 'In Design/Edit' WHERE id = '${idRev}';`));
      await mustSql(asUser('authenticated', U_ED2, `PERFORM public.submit_item_delay_revision('${idRev}', 'Client requested extra footage', '2026-12-20');`));
      const sumBefore = await mustSql(`SELECT COALESCE(SUM(point_delta), 0)::int AS net FROM public.score_ledger WHERE member_id = '${U_ED1}'`);
      assert(sumBefore[0].net > 0, 'U_ED1 has positive reward total');
      const ledRows = await mustSql(`SELECT id, point_delta FROM public.score_ledger WHERE member_id = '${U_ED1}' ORDER BY created_at LIMIT 1`);
      assert(ledRows.length === 1, 'Expected ledger row for U_ED1');
      await mustSql(asUser('authenticated', U_ADMIN, `PERFORM public.admin_reverse_score_entry('${ledRows[0].id}', 'G1a reversal regression test');`));
      const sumAfter = await mustSql(`SELECT COALESCE(SUM(point_delta), 0)::int AS net FROM public.score_ledger WHERE member_id = '${U_ED1}'`);
      assert(sumAfter[0].net === sumBefore[0].net - Number(ledRows[0].point_delta), 'Reversal offsets exact reward delta');
    });

    await check('Rollback: restores pre-G5 baseline with 0 schema/policy/grant/trigger mismatches, then re-applies cleanly', async () => {
      await execScript('../../supabase/rollbacks/20261203000000_g5_rewards_rollback.sql', 'g5_rollback');
      const postRb = await captureSnapshot();
      for (const k of Object.keys(preG5Snapshot)) {
        const a = JSON.stringify(preG5Snapshot[k]);
        const b = JSON.stringify(postRb[k]);
        assert(a === b, `Rollback mismatch in [${k}]`);
      }
      await execScript('../../supabase/migrations/20261203000000_g5_rewards.sql', 'g5_reapply');
    });

    console.log(`\n================================================================`);
    console.log(` G5 LIVE DB SUITE PASSED: ${passed} checks (isolated Postgres 17)`);
    console.log(`================================================================`);
  } finally {
    if (projectId && accessToken) {
      await fetch(`https://claimable.neon.tech/v1/projects/${projectId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      }).catch(() => {});
    }
  }
}

run().catch((err) => {
  console.error('\n❌ G5 LIVE DB SUITE FAILED:\n', err);
  process.exit(1);
});
