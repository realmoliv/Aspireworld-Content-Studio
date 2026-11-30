/**
 * Aspire World Content Studio — G1a Accountability & Score Ledger Verification Suite
 * Environment: Ephemeral Lakebase Postgres 17 (Claimable Neon — NOT Supabase-verified)
 *
 * Verifies:
 * - Zero hardcoded penalty deductions; 0-pt recording when no active policy exists
 * - Additive due_date & immutable original_due_date (no post_date conflation, no unapproved backfill)
 * - Tests 1–14 from G1a specification, including REAL 10-connection parallel concurrency
 * - Strict visibility matrix (reviewers see item delays, never leads or scores; members see own scores only)
 * - Append-only enforcement (REVOKE + triggers) on score_ledger, delay events, revisions & excuses
 * - Clean rollback restoration back to exact post-Phase-1 schema snapshot
 * - Existing Phase 1 security-suite.sql passes with G1a applied
 */

import fs from 'fs';
import crypto from 'crypto';

function sha256(text) {
  return crypto.createHash('sha256').update(String(text).replace(/\r\n/g, '\n')).digest('hex');
}

function replaceExactlyOnce(sourceText, searchStr, replaceStr, label) {
  const normSource = sourceText.replace(/\r\n/g, '\n');
  const normSearch = searchStr.replace(/\r\n/g, '\n');
  const normReplace = replaceStr.replace(/\r\n/g, '\n');
  const occurrences = normSource.split(normSearch).length - 1;
  if (occurrences !== 1) {
    throw new Error(`INVALID REPLACEMENT [${label}]: expected 1 match, found ${occurrences}`);
  }
  return normSource.replace(normSearch, normReplace);
}

function extractStatement(sqlText, substring, label) {
  const match = splitStatements(sqlText.replace(/\r\n/g, '\n')).find((s) => s.includes(substring));
  if (!match) {
    throw new Error(`EXTRACTION FAILED [${label}]: could not find "${substring}"`);
  }
  return match;
}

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
          i += fullTag.length - 1;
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
  console.log(' ASPIRE WORLD — G1a ACCOUNTABILITY & SCORE LEDGER TEST SUITE');
  console.log(' Environment: Ephemeral Lakebase Postgres 17 (NOT Supabase-verified)');
  console.log('================================================================');

  const regRes = await fetch('https://claimable.neon.tech/v1/agent/identity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'anonymous', capabilities: ['postgres'], source: 'g1a-accountability-suite' })
  });
  if (!regRes.ok) throw new Error('Failed to register isolated DB: ' + (await regRes.text()));
  const reg = await regRes.json();
  const projectId = reg.project.id;
  console.log(`\n✓ Provisioned isolated database project: ${projectId} (Lakebase Postgres 17)`);

  const tokenRes = await fetch('https://claimable.neon.tech/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: reg.identity_assertion,
      resource: 'https://claimable.neon.tech/'
    })
  });
  const token = await tokenRes.json();
  const accessToken = token.access_token;

  const credsRes = await fetch(`https://claimable.neon.tech/v1/projects/${projectId}/credentials`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const creds = await credsRes.json();
  const dbUrl = creds.database_url;
  const host = new URL(dbUrl).hostname;

  await new Promise((r) => setTimeout(r, 2000));

  async function executeSingleSql(query, maxRetries = 6) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetch(`https://${host}/sql`, {
          method: 'POST',
          headers: {
            'Neon-Connection-String': dbUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ query })
        });
        const text = await res.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        if (!res.ok) {
          const isRetryable =
            text.includes('retryable') ||
            text.includes('invalid header') ||
            text.includes('endpoint') ||
            res.status >= 500;
          if (attempt < maxRetries && isRetryable) {
            await new Promise((r) => setTimeout(r, 1200 * attempt));
            continue;
          }
          return { ok: false, status: res.status, error: data };
        }
        return { ok: true, data };
      } catch (err) {
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 1200 * attempt));
          continue;
        }
        return { ok: false, status: 500, error: err.message };
      }
    }
  }

  async function executeScript(scriptText, label) {
    const statements = splitStatements(scriptText);
    for (let idx = 0; idx < statements.length; idx++) {
      const res = await executeSingleSql(statements[idx]);
      if (!res.ok) {
        throw new Error(`Error executing statement #${idx + 1} of ${label}: ${JSON.stringify(res.error)}\nQuery: ${statements[idx].slice(0, 220)}`);
      }
    }
    console.log(`✓ Applied ${statements.length} statements for [${label}]`);
  }

  async function runAs(role, uid, blockBody) {
    const setupClaims = role === 'authenticated' && uid
      ? `PERFORM set_config('role', 'authenticated', true);
         PERFORM set_config('request.jwt.claim.sub', '${uid}', true);
         PERFORM set_config('request.jwt.claim.role', 'authenticated', true);`
      : `PERFORM set_config('role', '${role}', true);`;

    return executeSingleSql(`
      DO $$
      ${blockBody.declare ? 'DECLARE ' + blockBody.declare : ''}
      BEGIN
        ${setupClaims}
        ${blockBody.body}
      END $$;
    `);
  }

  async function getRecordedResult(key) {
    const res = await executeSingleSql(`SELECT v FROM tests.g1a_results WHERE k = '${key}';`);
    assert(res.ok && res.data.rows.length === 1, `Missing recorded result for key=${key}`);
    return res.data.rows[0].v;
  }

  async function captureFullSchemaSnapshot() {
    const [tablesRes, columnsRes, constraintsRes, indexesRes, policiesRes, grantsRes, functionsRes, triggersRes, viewsRes] =
      await Promise.all([
        executeSingleSql(`SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;`),
        executeSingleSql(`SELECT table_name, column_name, data_type, is_nullable, COALESCE(column_default, '') as col_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, column_name;`),
        executeSingleSql(`SELECT conname, contype, conrelid::regclass::text as rel, pg_get_constraintdef(oid) as def FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY conname;`),
        executeSingleSql(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname;`),
        executeSingleSql(`SELECT tablename, policyname, cmd, permissive, roles::text as roles, COALESCE(qual, '') as qual, COALESCE(with_check, '') as with_check FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname;`),
        executeSingleSql(`SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' ORDER BY table_name, grantee, privilege_type;`),
        executeSingleSql(`SELECT p.proname, pg_get_function_identity_arguments(p.oid) as args, pg_get_userbyid(p.proowner) as owner, p.prosecdef, COALESCE((SELECT string_agg(acl, ',' ORDER BY acl) FROM unnest(p.proacl::text[]) as acl), '') as proacl, COALESCE(array_to_string(p.proconfig, ','), '') as proconfig, replace(pg_get_functiondef(p.oid), E'\r\n', E'\n') as def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' ORDER BY p.proname, args;`),
        executeSingleSql(`SELECT c.relname as table_name, t.tgname as trigger_name, t.tgenabled::text as tgenabled, replace(pg_get_triggerdef(t.oid), E'\r\n', E'\n') as triggerdef FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal ORDER BY c.relname, t.tgname;`),
        executeSingleSql(`SELECT viewname, replace(definition, E'\r\n', E'\n') as def FROM pg_views WHERE schemaname = 'public' ORDER BY viewname;`)
      ]);

    return {
      tables: tablesRes.data.rows,
      columns: columnsRes.data.rows,
      constraints: constraintsRes.data.rows,
      indexes: indexesRes.data.rows,
      policies: policiesRes.data.rows,
      grants: grantsRes.data.rows,
      functions: functionsRes.data.rows,
      triggers: triggersRes.data.rows,
      views: viewsRes.data.rows
    };
  }

  function diffSnapshots(beforeSnap, afterSnap, label) {
    for (const cat of ['tables', 'columns', 'constraints', 'indexes', 'policies', 'grants', 'functions', 'triggers', 'views']) {
      if (sha256(JSON.stringify(beforeSnap[cat])) !== sha256(JSON.stringify(afterSnap[cat]))) {
        throw new Error(`SNAPSHOT MISMATCH [${label}] in ${cat}:\nExpected (${beforeSnap[cat].length}): ${JSON.stringify(beforeSnap[cat]).slice(0, 500)}\nActual (${afterSnap[cat].length}): ${JSON.stringify(afterSnap[cat]).slice(0, 500)}`);
      }
    }
    console.log(`✓ VERIFIED [${label}]: 100% definition-level schema match across all 9 categories.`);
  }

  const g1aSql = fs.readFileSync('supabase/migrations/20261130000000_g1_accountability.sql', 'utf8');
  const g1aRollbackSql = fs.readFileSync('supabase/rollbacks/20261130000000_g1_accountability_rollback.sql', 'utf8');
  const collabSql = fs.readFileSync('supabase/migrations/20261125000000_collaboration_system.sql', 'utf8');
  const hardeningSql = fs.readFileSync('supabase/migrations/20261125000001_security_hardening.sql', 'utf8');

  assert(!/neondb_owner/i.test(g1aSql), 'Shipped G1a migration must NOT contain neondb_owner!');
  assert(!/VALUES\s*\([^)]*-\d+/i.test(g1aSql), 'Shipped G1a migration must NOT hardcode any penalty point value!');
  console.log('✓ STATIC CHECKS: Zero neondb_owner references and zero hardcoded penalty amounts in 20261130000000_g1_accountability.sql.');

  try {
    const authSetupSql = `
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS tests;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT UNIQUE,
        raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS tests.g1a_results (
        k TEXT PRIMARY KEY,
        v JSONB NOT NULL
      );
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
          CREATE ROLE service_role NOLOGIN BYPASSRLS;
        ELSE
          ALTER ROLE service_role BYPASSRLS;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOINHERIT NOLOGIN; END IF;
        EXECUTE format('GRANT authenticated, anon, service_role, authenticator TO %I', current_user);
        GRANT anon, authenticated, service_role TO authenticator;
        GRANT USAGE ON SCHEMA public, auth, tests TO authenticated, anon, service_role, authenticator;
        GRANT ALL ON SCHEMA public TO service_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ROUTINES TO service_role;
        IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
          CREATE PUBLICATION supabase_realtime;
        END IF;
      END $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid; $$ LANGUAGE sql STABLE;
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS JSONB AS $$ SELECT jsonb_build_object('sub', current_setting('request.jwt.claim.sub', true), 'role', current_setting('request.jwt.claim.role', true)); $$ LANGUAGE sql STABLE;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT AS $$ SELECT current_setting('request.jwt.claim.role', true); $$ LANGUAGE sql STABLE;
    `;
    await executeScript(authSetupSql, 'Supabase Auth Emulation & Roles');
    await executeScript(fs.readFileSync('supabase/migrations/20261114000000_init.sql', 'utf8'), '20261114000000_init.sql');
    await executeScript(fs.readFileSync('supabase/migrations/20261124170000_lead_tracker_enhancements.sql', 'utf8'), '20261124170000_lead_tracker_enhancements.sql');
    await executeScript(`
      GRANT USAGE ON SCHEMA public, auth, tests TO PUBLIC;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO PUBLIC;
      GRANT ALL ON TABLE tests.g1a_results TO PUBLIC;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.items TO authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.leads TO authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.item_comments TO authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.item_assets, public.item_references, public.item_shots TO authenticated;
      GRANT SELECT ON public.profiles TO anon;
      GRANT SELECT ON public.items TO anon;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    `, 'Baseline Grants');

    const v_admin = '11111111-1111-1111-1111-111111111111';
    const v_avani = '22222222-2222-2222-2222-222222222222';
    const v_sanchit = '33333333-3333-3333-3333-333333333333';
    const v_reviewer = '44444444-4444-4444-4444-444444444444';
    const v_inactive = '55555555-5555-5555-5555-555555555555';

    await executeScript(`
      INSERT INTO auth.users (id, email) VALUES
        ('${v_admin}'::uuid, 'g1a_owner@test.local'),
        ('${v_avani}'::uuid, 'g1a_avani@test.local'),
        ('${v_sanchit}'::uuid, 'g1a_sanchit@test.local'),
        ('${v_reviewer}'::uuid, 'g1a_reviewer@test.local'),
        ('${v_inactive}'::uuid, 'g1a_inactive@test.local')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.profiles (id, full_name, avatar_initials, role) VALUES
        ('${v_admin}'::uuid, 'Synthetic Studio Owner', 'AK', 'admin'),
        ('${v_avani}'::uuid, 'Synthetic Avani', 'AV', 'editor'),
        ('${v_sanchit}'::uuid, 'Synthetic Sanchit', 'SC', 'editor'),
        ('${v_reviewer}'::uuid, 'Synthetic Reviewer', 'RV', 'reviewer'),
        ('${v_inactive}'::uuid, 'Synthetic Inactive', 'IN', 'editor')
      ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, full_name = EXCLUDED.full_name;

      ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false;
      UPDATE public.profiles SET is_active = true WHERE id IN ('${v_admin}'::uuid, '${v_avani}'::uuid, '${v_sanchit}'::uuid, '${v_reviewer}'::uuid);
    `, 'Seed Synthetic Team + Active Flags');

    await executeScript(collabSql, '20261125000000_collaboration_system.sql');
    await executeScript(hardeningSql, '20261125000001_security_hardening.sql');

    const postPhase1Snap = await captureFullSchemaSnapshot();
    console.log('\n--- APPLYING G1a MIGRATION (20261130000000_g1_accountability.sql) ---');
    await executeScript(g1aSql, '20261130000000_g1_accountability.sql');

    // Seed confidential lead & legacy item without due_date
    const leadRes = await executeSingleSql(`
      INSERT INTO public.leads (lead_date, source, name, status, owner_id)
      VALUES (CURRENT_DATE, 'Organic', 'Confidential Lead', 'New', '${v_avani}'::uuid)
      RETURNING id;
    `);
    assert(leadRes.ok, 'Seed lead failed');

    const legacyItemRes = await executeSingleSql(`
      INSERT INTO public.items (title, content_type, pillar, post_date, status, assignee_id, created_by)
      VALUES ('Legacy Pre-G1 Item', 'Reel', 'Proof', (now() AT TIME ZONE 'UTC')::date - 5, 'Idea', '${v_avani}'::uuid, '${v_admin}'::uuid)
      RETURNING id, due_date, original_due_date;
    `);
    assert(legacyItemRes.ok, 'Legacy item insert failed');
    assert(
      legacyItemRes.data.rows[0].due_date === null && legacyItemRes.data.rows[0].original_due_date === null,
      'Legacy item must keep NULL due_date/original_due_date (post_date must NOT become deadline)'
    );
    const nullOrigRejectRes = await runAs('authenticated', v_admin, {
      body: `UPDATE public.items SET original_due_date = (now() AT TIME ZONE 'UTC')::date WHERE id = '${legacyItemRes.data.rows[0].id}'::uuid;`
    });
    assert(!nullOrigRejectRes.ok, 'Setting original_due_date while due_date IS NULL on UPDATE must be rejected');
    console.log('✓ VERIFIED [Legacy + Backfill Rule]: Existing/no-deadline item keeps due_date=NULL & original_due_date=NULL; setting original_due_date without due_date rejected.');

    // =========================================================================
    // TESTS 1 & 12: On-time completed + Cancelled tasks NOT penalized
    // =========================================================================
    console.log('\n--- TESTS 1 & 12: ON-TIME COMPLETED & CANCELLED ITEMS NOT PENALIZED ---');
    const itemIdsRes = await executeSingleSql(`
      WITH ins AS (
        INSERT INTO public.items (title, content_type, pillar, post_date, due_date, status, assignee_id, created_by)
        VALUES
          ('Completed Before Deadline', 'Reel', 'Proof', (now() AT TIME ZONE 'UTC')::date + 2, (now() AT TIME ZONE 'UTC')::date + 2, 'Approved', '${v_avani}'::uuid, '${v_admin}'::uuid),
          ('Completed Past Old Date', 'Post', 'Value', (now() AT TIME ZONE 'UTC')::date - 3, (now() AT TIME ZONE 'UTC')::date - 3, 'Posted', '${v_avani}'::uuid, '${v_admin}'::uuid),
          ('Cancelled Past Due Date', 'Carousel', 'Offer', (now() AT TIME ZONE 'UTC')::date - 4, (now() AT TIME ZONE 'UTC')::date - 4, 'Cancelled', '${v_sanchit}'::uuid, '${v_admin}'::uuid)
        RETURNING id, title, status, due_date, original_due_date, completed_at, cancelled_at
      )
      SELECT * FROM ins ORDER BY title;
    `);
    assert(itemIdsRes.ok && itemIdsRes.data.rows.length === 3, 'Failed inserting test 1/12 items');
    const cancelledRow = itemIdsRes.data.rows[0];
    const completedBeforeRow = itemIdsRes.data.rows[1];
    assert(completedBeforeRow.original_due_date === completedBeforeRow.due_date, 'original_due_date must auto-match initial due_date');
    assert(completedBeforeRow.completed_at !== null && cancelledRow.cancelled_at !== null, 'completed_at / cancelled_at must populate');

    const scan1Res = await runAs('service_role', null, {
      declare: 'v_cnt int;',
      body: `
        SELECT COUNT(*) INTO v_cnt FROM public.record_overdue_events();
        INSERT INTO tests.g1a_results (k, v) VALUES ('scan1', jsonb_build_object('count', v_cnt))
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(scan1Res.ok, 'scan1 failed: ' + JSON.stringify(scan1Res.error));
    const scan1Data = await getRecordedResult('scan1');
    assert(scan1Data.count === 0, `Completed/Cancelled/legacy items must produce 0 delay events, got ${scan1Data.count}`);
    console.log('✓ VERIFIED [Tests 1 & 12]: On-time completed, posted, and cancelled items are never penalized.');

    // =========================================================================
    // POLICY TEST: Missing active policy records delay event with 0 points
    // =========================================================================
    console.log('\n--- TEST [Zero-Policy Overdue]: Records delay event with 0 points ---');
    const zeroPolItemRes = await executeSingleSql(`
      INSERT INTO public.items (title, content_type, pillar, post_date, due_date, status, assignee_id, created_by)
      VALUES ('Zero-Policy Overdue Item', 'Reel', 'Proof', (now() AT TIME ZONE 'UTC')::date + 5, (now() AT TIME ZONE 'UTC')::date - 2, 'In Design/Edit', '${v_sanchit}'::uuid, '${v_admin}'::uuid)
      RETURNING id;
    `);
    const zeroPolItemId = zeroPolItemRes.data.rows[0].id;
    const scanZeroRes = await runAs('service_role', null, {
      declare: 'v_rec record;',
      body: `
        SELECT * INTO v_rec FROM public.record_overdue_events() LIMIT 1;
        INSERT INTO tests.g1a_results (k, v) VALUES ('scan_zero', jsonb_build_object('item_id', v_rec.item_id, 'pts', v_rec.points_applied, 'lid', v_rec.ledger_entry_id))
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(scanZeroRes.ok, 'scan_zero failed: ' + JSON.stringify(scanZeroRes.error));
    const sz = await getRecordedResult('scan_zero');
    assert(sz.item_id === zeroPolItemId && sz.pts === 0 && sz.lid === null, `Expected 0 points and null ledger_entry_id, got ${JSON.stringify(sz)}`);
    console.log('✓ VERIFIED [Zero-Policy]: Missing active penalty policy recorded delay event with 0 points and zero ledger deduction.');

    // =========================================================================
    // ADMIN POLICY CONFIGURATION (No hardcoded -5 in migration; admin configures dynamically)
    // =========================================================================
    console.log('\n--- ADMIN CONFIGURES PENALTY POLICY (-10 pts via RLS as admin) ---');
    const nonAdminPolicyRes = await runAs('authenticated', v_avani, {
      body: `INSERT INTO public.penalty_policies (event_type, point_delta, description, is_active) VALUES ('overdue_task', -10, 'Unauthorized', true);`
    });
    assert(!nonAdminPolicyRes.ok, 'Non-admin editor must be blocked from creating penalty policy');

    const adminPolicyRes = await runAs('authenticated', v_admin, {
      body: `INSERT INTO public.penalty_policies (event_type, point_delta, description, is_active) VALUES ('overdue_task', -10, 'Admin-configured overdue penalty', true);`
    });
    assert(adminPolicyRes.ok, 'Admin penalty policy insert failed: ' + JSON.stringify(adminPolicyRes.error));
    console.log('✓ VERIFIED [Penalty Policy]: Non-admin rejected; admin dynamically configured -10 pt policy.');

    // =========================================================================
    // TESTS 2, 7, 8, 9 (REAL 10-CONNECTION PARALLEL CONCURRENCY!)
    // =========================================================================
    console.log('\n--- TESTS 2, 7, 8, 9: REAL 10-CONNECTION PARALLEL record_overdue_events() CONCURRENCY TEST ---');
    const overdueItemRes = await executeSingleSql(`
      INSERT INTO public.items (title, content_type, pillar, post_date, due_date, status, assignee_id, created_by)
      VALUES ('Parallel Overdue Reel', 'Reel', 'Value', (now() AT TIME ZONE 'UTC')::date + 7, (now() AT TIME ZONE 'UTC')::date - 3, 'In Design/Edit', '${v_avani}'::uuid, '${v_admin}'::uuid)
      RETURNING id, due_date, original_due_date;
    `);
    const overdueItemId = overdueItemRes.data.rows[0].id;
    const origDueDate = overdueItemRes.data.rows[0].original_due_date;

    // Derived overdue view check as reviewer
    const summaryBeforeRes = await runAs('authenticated', v_reviewer, {
      declare: 'v_over boolean; v_needs boolean;',
      body: `
        SELECT is_overdue, needs_delay_explanation INTO v_over, v_needs
        FROM public.item_accountability_summary WHERE item_id = '${overdueItemId}'::uuid;
        INSERT INTO tests.g1a_results (k, v) VALUES ('summary_before', jsonb_build_object('is_overdue', v_over, 'needs', v_needs))
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(summaryBeforeRes.ok, 'summary_before failed');
    const sb = await getRecordedResult('summary_before');
    assert(sb.is_overdue === true && sb.needs === true, 'Derived view must mark item overdue automatically');

    // Launch 10 REAL PARALLEL HTTP SQL requests simultaneously calling record_overdue_events()
    const parallelOverdueCalls = await Promise.all(
      Array.from({ length: 10 }, (_, idx) => {
        const callerUid = idx % 2 === 0 ? v_admin : v_avani;
        return runAs('authenticated', callerUid, {
          body: `PERFORM * FROM public.record_overdue_events();`
        });
      })
    );
    assert(parallelOverdueCalls.every((r) => r.ok), 'All 10 parallel record_overdue_events calls must succeed cleanly: ' + JSON.stringify(parallelOverdueCalls.filter((r) => !r.ok)));

    // Repeat sequentially (Tests 7 & 8)
    const seqRepeatRes = await runAs('authenticated', v_avani, {
      declare: 'v_cnt int;',
      body: `
        SELECT COUNT(*) INTO v_cnt FROM public.record_overdue_events();
        INSERT INTO tests.g1a_results (k, v) VALUES ('seq_repeat', jsonb_build_object('count', v_cnt))
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(seqRepeatRes.ok && (await getRecordedResult('seq_repeat')).count === 0, 'Repeat call must create 0 new events');

    const countsAfterParallel = await executeSingleSql(`
      SELECT
        (SELECT COUNT(*)::int FROM public.item_delay_events WHERE item_id = '${overdueItemId}'::uuid) AS delay_cnt,
        (SELECT COUNT(*)::int FROM public.score_ledger WHERE item_id = '${overdueItemId}'::uuid AND entry_type = 'penalty') AS penalty_cnt,
        (SELECT COALESCE(SUM(point_delta), 0)::int FROM public.score_ledger WHERE member_id = '${v_avani}'::uuid) AS avani_score,
        (SELECT COUNT(*)::int FROM public.activity_events WHERE entity_id = '${overdueItemId}'::uuid AND event_type = 'task_overdue') AS act_overdue_cnt,
        (SELECT COUNT(*)::int FROM public.notifications WHERE user_id = '${v_avani}'::uuid AND entity_id = '${overdueItemId}'::uuid AND event_type = 'score_adjusted') AS notif_score_cnt;
    `);
    const cRow = countsAfterParallel.data.rows[0];
    assert(cRow.delay_cnt === 1, `Expected 1 delay_event, got ${cRow.delay_cnt}`);
    assert(cRow.penalty_cnt === 1, `Expected 1 penalty row, got ${cRow.penalty_cnt}`);
    assert(cRow.avani_score === -10, `Expected Avani score -10, got ${cRow.avani_score}`);
    assert(cRow.act_overdue_cnt === 1, `Expected 1 task_overdue activity, got ${cRow.act_overdue_cnt}`);
    assert(cRow.notif_score_cnt === 1, `Expected 1 score notification, got ${cRow.notif_score_cnt}`);
    console.log('✓ VERIFIED [Tests 2, 7, 8, 9]: 10 real parallel connections + repeat call produced 1 delay event, 1 penalty (-10 pts), 1 activity & 1 notification.');

    const spoofDateRes = await runAs('authenticated', v_admin, {
      body: `PERFORM * FROM public.record_overdue_events('2099-01-01'::date);`
    });
    assert(!spoofDateRes.ok, 'Client custom p_as_of_date must be rejected');

    // =========================================================================
    // TESTS 3, 4, 5, 6: IMMUTABILITY, VALIDATION & DELAY REVISIONS
    // =========================================================================
    console.log('\n--- TESTS 3, 4, 5, 6: ORIGINAL DEADLINE IMMUTABILITY & DELAY REVISIONS ---');
    const mutateOrigRes = await runAs('authenticated', v_admin, {
      body: `UPDATE public.items SET original_due_date = (now() AT TIME ZONE 'UTC')::date + 10 WHERE id = '${overdueItemId}'::uuid;`
    });
    assert(!mutateOrigRes.ok, 'Test 3 FAILED: original_due_date mutation must be rejected');

    const directDueBypassRes = await runAs('authenticated', v_avani, {
      body: `UPDATE public.items SET due_date = (now() AT TIME ZONE 'UTC')::date + 5 WHERE id = '${overdueItemId}'::uuid;`
    });
    assert(!directDueBypassRes.ok, 'Direct overdue due_date bypass without reason must be rejected');

    const wrongMemberRevRes = await runAs('authenticated', v_sanchit, {
      body: `PERFORM public.submit_item_delay_revision('${overdueItemId}'::uuid, 'Teammate attempting edit', (now() AT TIME ZONE 'UTC')::date + 4);`
    });
    assert(!wrongMemberRevRes.ok, 'Non-assignee editor must be blocked from submitting delay revision');

    const emptyReasonRes = await runAs('authenticated', v_avani, {
      body: `PERFORM public.submit_item_delay_revision('${overdueItemId}'::uuid, '   ', (now() AT TIME ZONE 'UTC')::date + 4);`
    });
    assert(!emptyReasonRes.ok, 'Test 4 FAILED: Blank delay reason must be rejected');

    const invalidDateRes = await runAs('authenticated', v_avani, {
      body: `PERFORM public.submit_item_delay_revision('${overdueItemId}'::uuid, 'Client shoot delayed', '${origDueDate}'::date);`
    });
    assert(!invalidDateRes.ok, 'Test 5 FAILED: Revised date <= original_due_date must be rejected');

    const validRevRes = await runAs('authenticated', v_avani, {
      body: `PERFORM public.submit_item_delay_revision('${overdueItemId}'::uuid, 'Client requested color grade reshoot', ((now() AT TIME ZONE 'UTC')::date + 5));`
    });
    assert(validRevRes.ok, 'Test 6 FAILED: Valid delay revision rejected: ' + JSON.stringify(validRevRes.error));

    const validRev2Res = await runAs('authenticated', v_avani, {
      body: `PERFORM public.submit_item_delay_revision('${overdueItemId}'::uuid, 'Second revision for audio master', ((now() AT TIME ZONE 'UTC')::date + 8));`
    });
    assert(validRev2Res.ok, 'Subsequent deadline revision failed: ' + JSON.stringify(validRev2Res.error));

    const verifyOrigAfterRev = await executeSingleSql(`
      SELECT original_due_date, due_date, (SELECT COUNT(*)::int FROM public.item_delay_revisions WHERE item_id = '${overdueItemId}'::uuid) AS rev_count
      FROM public.items WHERE id = '${overdueItemId}'::uuid;
    `);
    assert(verifyOrigAfterRev.data.rows[0].original_due_date === origDueDate, 'original_due_date changed after revision!');
    assert(verifyOrigAfterRev.data.rows[0].rev_count === 2, 'Complete delay history (2 revisions) not preserved');
    console.log('✓ VERIFIED [Tests 3, 4, 5, 6]: original_due_date immutable; invalid inputs & bypasses rejected; 2-revision history saved.');

    // =========================================================================
    // TEST 10 & VISIBILITY MATRIX
    // =========================================================================
    console.log('\n--- TEST 10 & VISIBILITY MATRIX: REVIEWER/MEMBER ISOLATION & APPEND-ONLY ---');
    const revVisRun = await runAs('authenticated', v_reviewer, {
      declare: 'v_rev_vis int; v_summary_reason text; v_leads_vis int; v_avani_ledger int; v_avani_total int; v_score_act int;',
      body: `
        SELECT COUNT(*) INTO v_rev_vis FROM public.item_delay_revisions WHERE item_id = '${overdueItemId}'::uuid;
        SELECT latest_delay_reason INTO v_summary_reason FROM public.item_accountability_summary WHERE item_id = '${overdueItemId}'::uuid;
        SELECT COUNT(*) INTO v_leads_vis FROM public.leads;
        SELECT COUNT(*) INTO v_avani_ledger FROM public.score_ledger WHERE member_id = '${v_avani}'::uuid;
        SELECT COUNT(*) INTO v_avani_total FROM public.member_score_totals WHERE member_id = '${v_avani}'::uuid;
        SELECT COUNT(*) INTO v_score_act FROM public.activity_events WHERE entity_type = 'score';
        INSERT INTO tests.g1a_results (k, v) VALUES (
          'reviewer_vis',
          jsonb_build_object('rev_vis', v_rev_vis, 'reason', v_summary_reason, 'leads', v_leads_vis, 'ledger', v_avani_ledger, 'total', v_avani_total, 'score_act', v_score_act)
        ) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(revVisRun.ok, 'reviewer_vis failed: ' + JSON.stringify(revVisRun.error));
    const rv = await getRecordedResult('reviewer_vis');
    assert(rv.rev_vis === 2 && rv.reason === 'Second revision for audio master', 'Reviewer must see item delay reason & revisions');
    assert(rv.leads === 0, 'Reviewer must NEVER see lead data');
    assert(rv.ledger === 0 && rv.total === 0 && rv.score_act === 0, 'Reviewer must NEVER see Avani scores');

    const sanchitVisRun = await runAs('authenticated', v_sanchit, {
      declare: 'v_cnt int;',
      body: `
        SELECT COUNT(*) INTO v_cnt FROM public.member_score_totals WHERE member_id = '${v_avani}'::uuid;
        INSERT INTO tests.g1a_results (k, v) VALUES ('sanchit_vis', jsonb_build_object('cnt', v_cnt))
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(sanchitVisRun.ok && (await getRecordedResult('sanchit_vis')).cnt === 0, 'Sanchit must NOT see Avani score');

    const avaniOwnRun = await runAs('authenticated', v_avani, {
      declare: 'v_tot int;',
      body: `
        SELECT total_score::int INTO v_tot FROM public.member_score_totals WHERE member_id = '${v_avani}'::uuid;
        INSERT INTO tests.g1a_results (k, v) VALUES ('avani_own', jsonb_build_object('tot', v_tot))
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(avaniOwnRun.ok && (await getRecordedResult('avani_own')).tot === -10, 'Avani must see own -10 score');

    // Non-assignee non-admin calling record_overdue_events() must NOT receive another member's points_applied / ledger_entry_id
    const maskItemRes = await executeSingleSql(`
      INSERT INTO public.items (title, content_type, pillar, post_date, due_date, status, assignee_id, created_by)
      VALUES ('Masking Overdue Check', 'Reel', 'Value', (now() AT TIME ZONE 'UTC')::date + 7, (now() AT TIME ZONE 'UTC')::date - 2, 'In Design/Edit', '${v_sanchit}'::uuid, '${v_admin}'::uuid)
      RETURNING id;
    `);
    const maskItemId = maskItemRes.data.rows[0].id;
    const maskedCallRes = await runAs('authenticated', v_reviewer, {
      declare: 'v_pts int; v_lid uuid;',
      body: `
        SELECT r.points_applied, r.ledger_entry_id INTO v_pts, v_lid
        FROM public.record_overdue_events() r
        WHERE r.item_id = '${maskItemId}'::uuid;
        INSERT INTO tests.g1a_results (k, v) VALUES (
          'masked_scan',
          jsonb_build_object('pts', v_pts, 'lid', v_lid)
        ) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(maskedCallRes.ok, 'masked_scan call failed');
    const ms = await getRecordedResult('masked_scan');
    assert(ms.pts === null && ms.lid === null, `Reviewer calling record_overdue_events() must get NULL points_applied/ledger_entry_id for Sanchit, got ${JSON.stringify(ms)}`);
    console.log('✓ VERIFIED [RPC Score Masking]: Non-admin/non-assignee receives NULL points_applied and ledger_entry_id from record_overdue_events().');

    // Verify inactive and anon roles are completely blocked from G1a RPCs and tables/views
    for (const [label, rRole, rUid, body] of [
      ['inactive record_overdue_events', 'authenticated', v_inactive, `PERFORM * FROM public.record_overdue_events();`],
      ['inactive submit_item_delay_revision', 'authenticated', v_inactive, `PERFORM public.submit_item_delay_revision('${overdueItemId}'::uuid, 'Inactive attempt', ((now() AT TIME ZONE 'UTC')::date + 10));`],
      ['anon record_overdue_events', 'anon', null, `PERFORM * FROM public.record_overdue_events();`],
      ['anon SELECT item_accountability_summary', 'anon', null, `PERFORM COUNT(*) FROM public.item_accountability_summary;`]
    ]) {
      const r = await runAs(rRole, rUid, { body });
      assert(!r.ok, `Inactive/anon check failed — ${label} should have been rejected!`);
    }

    // Append-only, TRUNCATE revoke, FK RESTRICT & non-admin RPC protection
    for (const [label, rRole, rUid, body] of [
      ['authenticated INSERT score_ledger', 'authenticated', v_admin, `INSERT INTO public.score_ledger (event_id, member_id, entry_type, point_delta, reason, source_event_type) VALUES ('forged', '${v_avani}'::uuid, 'reward', 100, 'forged', 'manual');`],
      ['authenticated UPDATE score_ledger', 'authenticated', v_admin, `UPDATE public.score_ledger SET point_delta = 999 WHERE member_id = '${v_avani}'::uuid;`],
      ['authenticated DELETE score_ledger', 'authenticated', v_admin, `DELETE FROM public.score_ledger WHERE member_id = '${v_avani}'::uuid;`],
      ['service_role UPDATE score_ledger', 'service_role', null, `UPDATE public.score_ledger SET point_delta = 999 WHERE member_id = '${v_avani}'::uuid;`],
      ['service_role TRUNCATE score_ledger', 'service_role', null, `TRUNCATE TABLE public.score_ledger;`],
      ['non-admin admin_adjust_score', 'authenticated', v_avani, `PERFORM public.admin_adjust_score('${v_avani}'::uuid, 50, 'self reward');`],
      ['non-admin excuse_item_delay', 'authenticated', v_avani, `PERFORM public.excuse_item_delay((SELECT id FROM public.item_delay_events WHERE item_id = '${overdueItemId}'::uuid), 'self excuse');`],
      ['zero admin_adjust_score', 'authenticated', v_admin, `PERFORM public.admin_adjust_score('${v_avani}'::uuid, 0, 'zero points test');`],
      ['inactive target admin_adjust_score', 'authenticated', v_admin, `PERFORM public.admin_adjust_score('${v_inactive}'::uuid, 10, 'inactive target test');`]
    ]) {
      const r = await runAs(rRole, rUid, { body });
      assert(!r.ok, `Security/append-only check failed — ${label} should have been rejected!`);
    }

    // Direct trigger function calls blocked and _record_single_overdue_item hidden from authenticated
    const privHiddenRes = await runAs('authenticated', v_admin, {
      body: `PERFORM public._record_single_overdue_item('${overdueItemId}'::uuid, 'x', '${v_avani}'::uuid, CURRENT_DATE, CURRENT_DATE, NULL, 0, '{}');`
    });
    assert(!privHiddenRes.ok, 'authenticated must NOT execute _record_single_overdue_item');

    // [High #1] 'Cancelled' status-flip bypass attempts MUST be blocked
    const bypassTestRes = await executeSingleSql(`
      INSERT INTO public.items (title, content_type, pillar, post_date, due_date, status, assignee_id, created_by)
      VALUES ('Status Flip Bypass Target', 'Reel', 'Value', (now() AT TIME ZONE 'UTC')::date + 7, (now() AT TIME ZONE 'UTC')::date - 2, 'In Design/Edit', '${v_avani}'::uuid, '${v_admin}'::uuid)
      RETURNING id;
    `);
    const bypassItemId = bypassTestRes.data.rows[0].id;
    const cancelStepRes = await runAs('authenticated', v_avani, {
      body: `UPDATE public.items SET status = 'Cancelled' WHERE id = '${bypassItemId}'::uuid;`
    });
    assert(cancelStepRes.ok, 'Legitimate status change to Cancelled should succeed');
    const flipDirectDueRes = await runAs('authenticated', v_avani, {
      body: `UPDATE public.items SET due_date = (now() AT TIME ZONE 'UTC')::date + 20 WHERE id = '${bypassItemId}'::uuid;`
    });
    assert(!flipDirectDueRes.ok, '[High #1] Changing due_date while Cancelled on past-due item must be rejected');
    const flipReopenDueRes = await runAs('authenticated', v_avani, {
      body: `UPDATE public.items SET status = 'In Design/Edit', due_date = (now() AT TIME ZONE 'UTC')::date + 20 WHERE id = '${bypassItemId}'::uuid;`
    });
    assert(!flipReopenDueRes.ok, '[High #1] Flipping Cancelled -> open with new due_date must be rejected');

    // [High #3] FK ON DELETE RESTRICT preserves audit history while un-delayed drafts remain deletable
    const draftDelRes = await runAs('authenticated', v_admin, {
      declare: 'v_draft_id uuid;',
      body: `
        INSERT INTO public.items (title, content_type, pillar, post_date, status, created_by)
        VALUES ('Deletable Draft', 'Post', 'Proof', CURRENT_DATE + 5, 'Idea', '${v_admin}'::uuid)
        RETURNING id INTO v_draft_id;
        DELETE FROM public.items WHERE id = v_draft_id;
      `
    });
    assert(draftDelRes.ok, 'Deleting un-delayed draft item must still succeed');
    const delayedDelRes = await runAs('authenticated', v_admin, {
      body: `DELETE FROM public.items WHERE id = '${overdueItemId}'::uuid;`
    });
    assert(!delayedDelRes.ok, '[High #3] Deleting delayed item must be blocked cleanly by FK RESTRICT');
    const usedPolDelRes = await runAs('authenticated', v_admin, {
      body: `DELETE FROM public.penalty_policies WHERE event_type = 'overdue_task' AND is_active = true;`
    });
    assert(!usedPolDelRes.ok, '[High #3] Deleting used penalty policy must be blocked cleanly by FK RESTRICT');
    console.log('✓ VERIFIED [Test 10, Visibility, Bypass & FK RESTRICT]: Append-only, Cancelled bypass guard, FK RESTRICT, and strict visibility matrix enforced.');

    // =========================================================================
    // TESTS 11 & 13: EXCUSE, 10-WAY PARALLEL EXCUSE, REPEATED MISSED DEADLINES & REVERSE->EXCUSE ORDER
    // =========================================================================
    console.log('\n--- TESTS 11 & 13: ADMIN EXCUSE, REPEATED OVERDUE, REVERSE->EXCUSE & COMPLETION ---');
    const delayEvRes = await executeSingleSql(`SELECT id FROM public.item_delay_events WHERE item_id = '${overdueItemId}'::uuid;`);
    const delayEventId = delayEvRes.data.rows[0].id;

    const parallelExcuseCalls = await Promise.all(
      Array.from({ length: 10 }, () =>
        runAs('authenticated', v_admin, {
          body: `PERFORM public.excuse_item_delay('${delayEventId}'::uuid, 'Approved client-side delay excuse');`
        })
      )
    );
    const excuseSuccessCount = parallelExcuseCalls.filter((r) => r.ok).length;
    assert(excuseSuccessCount === 1, `Expected 1 winning parallel excuse_item_delay call, got ${excuseSuccessCount}`);

    // [High #2] Repeated missed revised deadline on overdueItemId (currently revised to today + 8)
    const futureScanCalls = await Promise.all(
      Array.from({ length: 5 }, () =>
        runAs('service_role', null, {
          body: `PERFORM * FROM public.record_overdue_events(((now() AT TIME ZONE 'UTC')::date + 10));`
        })
      )
    );
    assert(futureScanCalls.every((r) => r.ok), '[High #2] Repeated future scan calls must succeed cleanly');
    const repeatStats = await executeSingleSql(`
      SELECT
        (SELECT COUNT(*)::int FROM public.item_delay_events WHERE item_id = '${overdueItemId}'::uuid AND event_type = 'overdue_revised') AS rev_delay_cnt,
        (SELECT COUNT(*)::int FROM public.score_ledger WHERE item_id = '${overdueItemId}'::uuid AND entry_type = 'penalty') AS pen_cnt,
        (SELECT is_excused FROM public.item_accountability_summary WHERE item_id = '${overdueItemId}'::uuid) AS latest_excused;
    `);
    const rs = repeatStats.data.rows[0];
    assert(rs.rev_delay_cnt === 1 && rs.pen_cnt === 2 && rs.latest_excused === false, `[High #2] Repeated missed revised deadline must add 1 overdue_revised event, 2nd penalty, and reset is_excused=false; got ${JSON.stringify(rs)}`);

    // [Medium #4] admin_reverse_score_entry() BEFORE excuse_item_delay() must NOT deadlock or double-credit
    const revisedDelayRes = await executeSingleSql(`
      SELECT de.id AS delay_id, sl.id AS ledger_id
      FROM public.item_delay_events de
      JOIN public.score_ledger sl ON sl.delay_event_id = de.id AND sl.entry_type = 'penalty'
      WHERE de.item_id = '${overdueItemId}'::uuid AND de.event_type = 'overdue_revised';
    `);
    const revDelayId = revisedDelayRes.data.rows[0].delay_id;
    const revPenaltyId = revisedDelayRes.data.rows[0].ledger_id;
    const manualRevFirstRes = await runAs('authenticated', v_admin, {
      body: `PERFORM public.admin_reverse_score_entry('${revPenaltyId}'::uuid, 'Manual reversal before formal excuse');`
    });
    assert(manualRevFirstRes.ok, 'Manual reversal before excuse failed: ' + JSON.stringify(manualRevFirstRes.error));
    const excuseAfterRevRes = await runAs('authenticated', v_admin, {
      body: `PERFORM public.excuse_item_delay('${revDelayId}'::uuid, 'Formal excuse after manual reversal');`
    });
    assert(excuseAfterRevRes.ok, '[Medium #4] excuse_item_delay after manual reversal failed: ' + JSON.stringify(excuseAfterRevRes.error));

    // [Medium #6] admin_adjust_score idempotency key prefix & payload mismatch rejection
    const adjRun = await runAs('authenticated', v_admin, {
      declare: 'v1 uuid; v2 uuid; v_ev text;',
      body: `
        v1 := public.admin_adjust_score('${v_avani}'::uuid, 15, 'On-time milestone bonus', '${overdueItemId}'::uuid, 'delay:no-collision');
        v2 := public.admin_adjust_score('${v_avani}'::uuid, 15, 'Duplicate retry bonus', '${overdueItemId}'::uuid, 'delay:no-collision');
        SELECT event_id INTO v_ev FROM public.score_ledger WHERE id = v1;
        INSERT INTO tests.g1a_results (k, v) VALUES ('adj_idem', jsonb_build_object('same', v1 = v2, 'v1', v1, 'ev', v_ev))
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    const adjData = await getRecordedResult('adj_idem');
    assert(adjRun.ok && adjData.same === true && adjData.ev === 'manual:delay:no-collision', `Adjust key prefix check failed: ${JSON.stringify(adjData)}`);
    const adjId = adjData.v1;
    const mismatchKeyRes = await runAs('authenticated', v_admin, {
      body: `PERFORM public.admin_adjust_score('${v_avani}'::uuid, 99, 'Conflicting payload', '${overdueItemId}'::uuid, 'delay:no-collision');`
    });
    assert(!mismatchKeyRes.ok, '[Medium #6] Reusing idempotency key with different point_delta must be rejected');

    // Test admin_reverse_score_entry directly + reject double reversal
    const revAdjRes = await runAs('authenticated', v_admin, {
      body: `PERFORM public.admin_reverse_score_entry('${adjId}'::uuid, 'Reversing test bonus for audit');`
    });
    assert(revAdjRes.ok, 'admin_reverse_score_entry failed: ' + JSON.stringify(revAdjRes.error));
    const dupRevAdjRes = await runAs('authenticated', v_admin, {
      body: `PERFORM public.admin_reverse_score_entry('${adjId}'::uuid, 'Duplicate reversal attempt');`
    });
    assert(!dupRevAdjRes.ok, 'Duplicate admin_reverse_score_entry must be rejected');

    // [Medium #7] Unscanned overdue item revised via submit_item_delay_revision emits identical audit/notifications
    const unscannedRes = await executeSingleSql(`
      INSERT INTO public.items (title, content_type, pillar, post_date, due_date, status, assignee_id, created_by)
      VALUES ('Unscanned Overdue Revision', 'Reel', 'Offer', (now() AT TIME ZONE 'UTC')::date + 7, (now() AT TIME ZONE 'UTC')::date - 2, 'In Design/Edit', '${v_sanchit}'::uuid, '${v_admin}'::uuid)
      RETURNING id;
    `);
    const unscannedId = unscannedRes.data.rows[0].id;
    const directRevRes = await runAs('authenticated', v_sanchit, {
      body: `PERFORM public.submit_item_delay_revision('${unscannedId}'::uuid, 'Direct revision before overdue scan', ((now() AT TIME ZONE 'UTC')::date + 4));`
    });
    assert(directRevRes.ok, 'Direct revision on unscanned item failed: ' + JSON.stringify(directRevRes.error));
    const unscannedAuditRes = await executeSingleSql(`
      SELECT
        (SELECT COUNT(*)::int FROM public.activity_events WHERE entity_id = '${unscannedId}'::uuid AND event_type = 'task_overdue') AS act_over,
        (SELECT COUNT(*)::int FROM public.change_events WHERE entity_id = '${unscannedId}'::uuid AND change_type = 'item_overdue') AS ce_over,
        (SELECT COUNT(*)::int FROM public.notifications WHERE user_id = '${v_sanchit}'::uuid AND entity_id = '${unscannedId}'::uuid AND event_type = 'score_adjusted') AS notif_score;
    `);
    const ua = unscannedAuditRes.data.rows[0];
    assert(ua.act_over === 1 && ua.ce_over === 1 && ua.notif_score === 1, `[Medium #7] submit_item_delay_revision on unscanned overdue item must emit identical audit/notifications: ${JSON.stringify(ua)}`);

    // [Medium #5 & Inactive Assignee] Inactive assignee gets 0-pt delay event; deactivated member remains visible to admin
    const inactItemRes = await executeSingleSql(`
      INSERT INTO public.items (title, content_type, pillar, post_date, due_date, status, assignee_id, created_by)
      VALUES ('Inactive Assignee Item', 'Post', 'Value', (now() AT TIME ZONE 'UTC')::date + 7, (now() AT TIME ZONE 'UTC')::date - 2, 'In Design/Edit', '${v_inactive}'::uuid, '${v_admin}'::uuid)
      RETURNING id;
    `);
    const inactItemId = inactItemRes.data.rows[0].id;
    await runAs('service_role', null, { body: `PERFORM * FROM public.record_overdue_events();` });
    const inactPenCntRes = await executeSingleSql(`SELECT COUNT(*)::int AS cnt FROM public.score_ledger WHERE item_id = '${inactItemId}'::uuid;`);
    assert(inactPenCntRes.data.rows[0].cnt === 0, 'Inactive assignee must NOT receive a score_ledger penalty');

    await executeSingleSql(`UPDATE public.profiles SET is_active = false WHERE id = '${v_sanchit}'::uuid;`);
    const deactVisAdminRun = await runAs('authenticated', v_admin, {
      declare: 'v_tot int;',
      body: `
        SELECT total_score::int INTO v_tot FROM public.member_score_totals WHERE member_id = '${v_sanchit}'::uuid;
        INSERT INTO tests.g1a_results (k, v) VALUES ('deact_admin', jsonb_build_object('tot', v_tot))
        ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(deactVisAdminRun.ok && (await getRecordedResult('deact_admin')).tot === -20, '[Medium #5] Admin must still see deactivated member score totals (-20)');
    await executeSingleSql(`UPDATE public.profiles SET is_active = true WHERE id = '${v_sanchit}'::uuid;`);

    // Complete delayed item -> fires task_completed_after_delay
    const completeDelayedRes = await runAs('authenticated', v_avani, {
      body: `UPDATE public.items SET status = 'Approved' WHERE id = '${overdueItemId}'::uuid;`
    });
    assert(completeDelayedRes.ok, 'Completing delayed item failed');

    const ledgerConsistencyRun = await runAs('authenticated', v_admin, {
      declare: 'v_sum int; v_view int; v_rows int; v_exc boolean; v_comp int;',
      body: `
        SELECT SUM(point_delta)::int INTO v_sum FROM public.score_ledger WHERE member_id = '${v_avani}'::uuid;
        SELECT total_score::int INTO v_view FROM public.member_score_totals WHERE member_id = '${v_avani}'::uuid;
        SELECT COUNT(*)::int INTO v_rows FROM public.score_ledger WHERE member_id = '${v_avani}'::uuid;
        SELECT is_excused INTO v_exc FROM public.item_accountability_summary WHERE item_id = '${overdueItemId}'::uuid;
        SELECT COUNT(*)::int INTO v_comp FROM public.activity_events WHERE entity_id = '${overdueItemId}'::uuid AND event_type = 'task_completed_after_delay';
        INSERT INTO tests.g1a_results (k, v) VALUES (
          'ledger_sum',
          jsonb_build_object('sum', v_sum, 'view', v_view, 'rows', v_rows, 'exc', v_exc, 'comp', v_comp)
        ) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
      `
    });
    assert(ledgerConsistencyRun.ok, 'ledger_sum failed');
    const lc = await getRecordedResult('ledger_sum');
    assert(lc.sum === 0 && lc.view === 0 && lc.rows === 6 && lc.exc === true && lc.comp === 1, `Ledger consistency check failed: ${JSON.stringify(lc)}`);
    console.log('✓ VERIFIED [Tests 11 & 13]: 10-way parallel excuse (+10), overdue_revised (-10), reverse->excuse (+10), reward (+15/-15) yielded 6 immutable rows (SUM=0), is_excused=true, completion logged.');

    // =========================================================================
    // TEST 14: EXISTING PHASE 1 SECURITY SUITE COMPATIBILITY WITH G1a APPLIED
    // =========================================================================
    console.log('\n--- TEST 14: RUNNING EXISTING PHASE 1 security-suite.sql WITH G1a APPLIED ---');
    const shippedAllowlistStmt = extractStatement(hardeningSql, 'CREATE OR REPLACE FUNCTION public.trusted_maintenance_roles()', 'shipped-allowlist');
    const testAllowlistStmt = replaceExactlyOnce(
      shippedAllowlistStmt,
      `ARRAY['postgres', 'supabase_admin']::TEXT[]`,
      `ARRAY['postgres', 'supabase_admin', 'neondb_owner']::TEXT[]`,
      'test-allowlist-override'
    );
    console.warn('⚠ [TEST-ONLY OVERRIDE] Enabling neondb_owner in trusted_maintenance_roles() for security-suite.sql ADV 19.6 only.');
    await executeScript(`${testAllowlistStmt};`, 'TEST-ONLY allowlist override');
    const secSuiteRes = await executeSingleSql(fs.readFileSync('tests/db/security-suite.sql', 'utf8'));
    assert(secSuiteRes.ok, 'Existing security-suite.sql failed with G1a applied: ' + JSON.stringify(secSuiteRes.error));
    await executeScript(`${shippedAllowlistStmt};`, 'Restore shipped allowlist');
    console.log('✓ VERIFIED [Test 14]: All 18 Phase 1 requirements + adversarial matrix passed with G1a applied.');

    // =========================================================================
    // ROLLBACK CHECKPOINT: 20261130000000_g1_accountability_rollback.sql
    // =========================================================================
    console.log('\n--- G1a ROLLBACK VERIFICATION (POPULATED DB CLEANUP + SCHEMA PARITY) ---');
    await executeScript(g1aRollbackSql, '20261130000000_g1_accountability_rollback.sql');
    const postRollbackSnap = await captureFullSchemaSnapshot();
    diffSnapshots(postPhase1Snap, postRollbackSnap, 'G1a Rollback vs Post-Phase-1');

    const postRollbackCleanup = await executeSingleSql(`
      SELECT
        (SELECT COUNT(*)::int FROM public.notifications WHERE event_type IN ('task_overdue', 'score_adjusted', 'score_reversed', 'revised_deadline_submitted')) AS notif_cnt,
        (SELECT COUNT(*)::int FROM public.change_events WHERE change_type IN ('item_overdue', 'item_deadline_revised') OR (field_name = 'status' AND old_value = 'Cancelled' AND new_value = 'Idea')) AS ce_cnt,
        (SELECT COUNT(*)::int FROM public.activity_events WHERE entity_type = 'score' OR event_type IN ('task_overdue', 'delay_reason_submitted', 'revised_deadline_submitted', 'delay_excused', 'task_completed_after_delay')) AS act_cnt;
    `);
    const prc = postRollbackCleanup.data.rows[0];
    assert(prc.notif_cnt === 0 && prc.ce_cnt === 0 && prc.act_cnt === 0, `[Medium #8] Populated-DB rollback left G1a audit/notification rows: ${JSON.stringify(prc)}`);
    console.log('✓ VERIFIED [Medium #8]: Zero orphaned G1a notifications, change_events, or activity_events after rollback.');

    // Re-apply cleanly after rollback to confirm re-run idempotency
    await executeScript(g1aSql, 'reapply 20261130000000_g1_accountability.sql');

    console.log('\n================================================================');
    console.log(' >>> G1a ACCOUNTABILITY SUITE: ALL TESTS PASSED 100% <<<');
    console.log(' Environment disclaimer: Lakebase Postgres 17 (NOT Supabase-verified)');
    console.log('================================================================');
  } finally {
    console.log('\n--- TEARING DOWN ISOLATED TEST DATABASE ---');
    const delRes = await fetch(`https://claimable.neon.tech/v1/projects/${projectId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (delRes.ok) {
      console.log(`Successfully deleted isolated project: ${projectId}.`);
    } else {
      console.warn(`Warning tearing down project ${projectId}: ${delRes.status}`);
    }
  }
}

run().catch((err) => {
  console.error('\nG1a TEST SUITE FAILED:', err);
  process.exit(1);
});
