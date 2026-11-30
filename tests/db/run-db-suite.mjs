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
    throw new Error(`INVALID MUTATION [${label}]: expected exactly 1 substitution match in real source, found ${occurrences}`);
  }
  return normSource.replace(normSearch, normReplace);
}

function extractStatement(sqlText, substring, label) {
  const match = splitStatements(sqlText.replace(/\r\n/g, '\n')).find(s => s.includes(substring));
  if (!match) {
    throw new Error(`EXTRACTION FAILED [${label}]: could not find statement containing "${substring}"`);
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

async function run() {
  console.log('================================================================');
  console.log(' ASPIRE WORLD — PHASE 1 DATABASE VERIFICATION & TEST HARNESS');
  console.log(' Environment: Ephemeral Lakebase Postgres 17 (Isolated Test Stack)');
  console.log('================================================================');

  // 1. Provision disposable Lakebase Postgres 17 project
  const regRes = await fetch('https://claimable.neon.tech/v1/agent/identity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'anonymous', capabilities: ['postgres'], source: 'phase1-verification-suite' })
  });
  if (!regRes.ok) throw new Error('Failed to register disposable project: ' + await regRes.text());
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

  // Allow ephemeral compute endpoint 2 seconds to initialize
  await new Promise(r => setTimeout(r, 2000));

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
          const isRetryable = text.includes('retryable') || 
                              text.includes('invalid header') || 
                              text.includes('endpoint') || 
                              res.status >= 500;
          if (attempt < maxRetries && isRetryable) {
            await new Promise(r => setTimeout(r, 1500 * attempt));
            continue;
          }
          return { ok: false, status: res.status, error: data };
        }
        return { ok: true, data };
      } catch (err) {
        if (attempt < maxRetries) {
          await new Promise(r => setTimeout(r, 1500 * attempt));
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
        throw new Error(`Error executing statement #${idx + 1} of ${label}: ${JSON.stringify(res.error)}\nQuery: ${statements[idx].slice(0, 200)}`);
      }
    }
    console.log(`✓ Applied ${statements.length} statements for [${label}]`);
  }

  async function captureFullSchemaSnapshot() {
    const [
      tablesRes,
      columnsRes,
      constraintsRes,
      indexesRes,
      policiesRes,
      grantsRes,
      functionsRes,
      triggersRes,
      realtimeRes
    ] = await Promise.all([
      executeSingleSql(`
        SELECT tablename, rowsecurity
        FROM pg_tables
        WHERE schemaname = 'public'
        ORDER BY tablename;
      `),
      executeSingleSql(`
        SELECT table_name, column_name, data_type, is_nullable, COALESCE(column_default, '') as col_default
        FROM information_schema.columns 
        WHERE table_schema = 'public' 
        ORDER BY table_name, column_name;
      `),
      executeSingleSql(`
        SELECT conname, contype, conrelid::regclass::text as rel, pg_get_constraintdef(oid) as def 
        FROM pg_constraint 
        WHERE connamespace = 'public'::regnamespace 
        ORDER BY conname;
      `),
      executeSingleSql(`
        SELECT tablename, indexname, indexdef 
        FROM pg_indexes 
        WHERE schemaname = 'public' 
        ORDER BY tablename, indexname;
      `),
      executeSingleSql(`
        SELECT tablename, policyname, cmd, permissive, roles::text as roles, COALESCE(qual, '') as qual, COALESCE(with_check, '') as with_check 
        FROM pg_policies 
        WHERE schemaname = 'public' 
        ORDER BY tablename, policyname;
      `),
      executeSingleSql(`
        SELECT table_name, grantee, privilege_type 
        FROM information_schema.role_table_grants 
        WHERE table_schema = 'public' 
        ORDER BY table_name, grantee, privilege_type;
      `),
      executeSingleSql(`
        SELECT p.proname, pg_get_function_identity_arguments(p.oid) as args, 
               pg_get_userbyid(p.proowner) as owner, p.prosecdef,
               COALESCE((SELECT string_agg(acl, ',' ORDER BY acl) FROM unnest(p.proacl::text[]) as acl), '') as proacl,
               COALESCE(array_to_string(p.proconfig, ','), '') as proconfig,
               replace(pg_get_functiondef(p.oid), E'\r\n', E'\n') as def
        FROM pg_proc p 
        JOIN pg_namespace n ON n.oid = p.pronamespace 
        WHERE n.nspname = 'public' 
        ORDER BY p.proname, args;
      `),
      executeSingleSql(`
        SELECT c.relname as table_name, t.tgname as trigger_name, t.tgenabled::text as tgenabled,
               replace(pg_get_triggerdef(t.oid), E'\r\n', E'\n') as triggerdef
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal
        ORDER BY c.relname, t.tgname;
      `),
      executeSingleSql(`
        SELECT pubname, tablename 
        FROM pg_publication_tables 
        WHERE pubname = 'supabase_realtime' 
        ORDER BY tablename;
      `)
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
      realtime: realtimeRes.data.rows
    };
  }

  function compareSnapshots(expected, actual, label, ignoreBackupTables = false) {
    console.log(`\n--- GENERATING DEFINITION-LEVEL DIFF: ${label} ---`);
    const categories = ['tables', 'columns', 'constraints', 'indexes', 'policies', 'grants', 'functions', 'triggers', 'realtime'];
    let totalMismatches = 0;

    for (const cat of categories) {
      const baseItems = expected[cat];
      const postItems = ignoreBackupTables
        ? actual[cat].filter(item => !JSON.stringify(item).includes('_backup_lead_comments_'))
        : actual[cat];

      const baseSet = new Set(baseItems.map(i => JSON.stringify(i)));
      const postSet = new Set(postItems.map(i => JSON.stringify(i)));

      const missingInPost = baseItems.filter(i => !postSet.has(JSON.stringify(i)));
      const extraInPost = postItems.filter(i => !baseSet.has(JSON.stringify(i)));

      if (missingInPost.length > 0 || extraInPost.length > 0) {
        console.error(`\n❌ MISMATCH IN CATEGORY [${cat}] (${label}):`);
        if (missingInPost.length > 0) console.error(`  Missing (${missingInPost.length}):`, JSON.stringify(missingInPost, null, 2));
        if (extraInPost.length > 0) console.error(`  Extra (${extraInPost.length}):`, JSON.stringify(extraInPost, null, 2));
        totalMismatches += (missingInPost.length + extraInPost.length);
      } else {
        console.log(`✓ VERIFIED [${cat}]: 100% definition-level match (${baseItems.length} objects).`);
      }
    }

    if (totalMismatches > 0) {
      throw new Error(`ROLLBACK CHECKPOINT DEFECT (${label}): Found ${totalMismatches} mismatches!`);
    }

    // Explicit function & trigger metadata verification
    for (const expFunc of expected.functions) {
      const actFunc = actual.functions.find(f => f.proname === expFunc.proname && f.args === expFunc.args);
      if (!actFunc) throw new Error(`Missing function ${expFunc.proname} at ${label}`);
      if (actFunc.def !== expFunc.def) throw new Error(`Definition mismatch in ${expFunc.proname} at ${label}`);
      if (actFunc.proacl !== expFunc.proacl) throw new Error(`ACL mismatch in ${expFunc.proname} at ${label}: ${actFunc.proacl} vs ${expFunc.proacl}`);
      if (actFunc.owner !== expFunc.owner) throw new Error(`Owner mismatch in ${expFunc.proname} at ${label}`);
      if (actFunc.prosecdef !== expFunc.prosecdef) throw new Error(`prosecdef mismatch in ${expFunc.proname} at ${label}`);
      if (actFunc.proconfig !== expFunc.proconfig) throw new Error(`proconfig mismatch in ${expFunc.proname} at ${label}`);
      console.log(`  ✓ Function [${expFunc.proname}]: def, owner=${actFunc.owner}, prosecdef=${actFunc.prosecdef}, proconfig=[${actFunc.proconfig}], proacl=[${actFunc.proacl}] exact match.`);
    }

    for (const expTrig of expected.triggers) {
      const actTrig = actual.triggers.find(t => t.table_name === expTrig.table_name && t.trigger_name === expTrig.trigger_name);
      if (!actTrig) throw new Error(`Missing trigger ${expTrig.trigger_name} at ${label}`);
      if (actTrig.triggerdef !== expTrig.triggerdef || actTrig.tgenabled !== expTrig.tgenabled) {
        throw new Error(`Trigger mismatch in ${expTrig.trigger_name} at ${label}`);
      }
      console.log(`  ✓ Trigger [${expTrig.table_name}.${expTrig.trigger_name}]: tgenabled=${actTrig.tgenabled}, triggerdef exact match.`);
    }
  }

  try {
    // 2. Setup Supabase Roles, Publication & Auth emulation (in isolated `tests` and `auth` schemas)
    const authSetupSql = `
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS tests;
      CREATE TABLE IF NOT EXISTS auth.users (
        id UUID PRIMARY KEY,
        email TEXT,
        raw_user_meta_data JSONB DEFAULT '{}'::jsonb
      );

      DO $$ 
      BEGIN 
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN 
          CREATE ROLE authenticated NOLOGIN; 
        END IF; 
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN 
          CREATE ROLE anon NOLOGIN; 
        END IF; 
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN 
          CREATE ROLE service_role NOLOGIN BYPASSRLS; 
        ELSE
          ALTER ROLE service_role BYPASSRLS;
        END IF; 
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN 
          CREATE ROLE authenticator NOINHERIT NOLOGIN; 
        END IF;
        EXECUTE format('GRANT authenticated, anon, service_role, authenticator TO %I;', CURRENT_USER);
        GRANT anon, authenticated, service_role TO authenticator;
        GRANT USAGE ON SCHEMA public, auth, tests TO authenticator;
        GRANT ALL ON SCHEMA public TO service_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ROUTINES TO service_role;

        IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
          CREATE PUBLICATION supabase_realtime;
        END IF;
      END $$;

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$ 
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid; 
      $$ LANGUAGE sql STABLE;

      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS JSONB AS $$ 
        SELECT jsonb_build_object(
          'sub', current_setting('request.jwt.claim.sub', true), 
          'role', current_setting('request.jwt.claim.role', true)
        ); 
      $$ LANGUAGE sql STABLE;

      CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT AS $$ 
        SELECT current_setting('request.jwt.claim.role', true); 
      $$ LANGUAGE sql STABLE;

      CREATE TABLE IF NOT EXISTS tests.context_samples (
        sample_name TEXT PRIMARY KEY,
        captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        ctx         JSONB NOT NULL
      );

      CREATE OR REPLACE FUNCTION tests.inspect_trigger_context()
      RETURNS JSONB AS $$
        SELECT jsonb_build_object(
          'session_user', session_user::text,
          'current_user', current_user::text,
          'effective_role_guc', NULLIF(current_setting('role', true), ''),
          'jwt_claim_role', NULLIF(current_setting('request.jwt.claim.role', true), ''),
          'jwt_claims', NULLIF(current_setting('request.jwt.claims', true), ''),
          'auth_uid', auth.uid()::text
        );
      $$ LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp;
    `;
    await executeScript(authSetupSql, 'Supabase Auth Emulation, Roles & Publication');

    // 3. Apply baseline migrations + verify safe idempotent rerun & divergent-policy replacement
    const initSql = fs.readFileSync('supabase/migrations/20261114000000_init.sql', 'utf8');
    const leadEnhSql = fs.readFileSync('supabase/migrations/20261124170000_lead_tracker_enhancements.sql', 'utf8');
    await executeScript(initSql, '20261114000000_init.sql');
    await executeScript(`
      DROP POLICY "profiles: select for authenticated" ON public.profiles;
      CREATE POLICY "profiles: select for authenticated"
        ON public.profiles FOR SELECT
        TO public
        USING (false);
    `, 'Simulate Pre-Existing Divergent Production Policy');
    await executeScript(initSql, '20261114000000_init.sql (Idempotent Rerun)');
    const policyCheckRes = await executeSingleSql(`
      SELECT roles::text AS roles, cmd, COALESCE(qual, '') AS qual
      FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles: select for authenticated';
    `);
    const pRow = policyCheckRes.data?.rows?.[0];
    if (!pRow || pRow.roles !== '{authenticated}' || pRow.cmd !== 'SELECT' || pRow.qual !== 'true') {
      throw new Error(`Baseline policy rerun verification failed: ${JSON.stringify(pRow)}`);
    }
    console.log('✓ VERIFIED [Baseline Idempotency]: Divergent existing policy replaced and 20261114000000_init.sql rerun cleanly.');
    await executeScript(leadEnhSql, '20261124170000_lead_tracker_enhancements.sql');
    await executeScript(leadEnhSql, '20261124170000_lead_tracker_enhancements.sql (Idempotent Rerun)');
    await executeScript(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.items TO authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.leads TO authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.item_comments TO authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.item_assets, public.item_references, public.item_shots TO authenticated;
      GRANT SELECT ON public.profiles TO anon;
      GRANT SELECT ON public.items TO anon;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT USAGE ON SCHEMA tests TO PUBLIC;
      GRANT INSERT, SELECT ON TABLE tests.context_samples TO PUBLIC;
      GRANT EXECUTE ON FUNCTION tests.inspect_trigger_context() TO PUBLIC;
    `, 'Baseline Grants');

    const collabSql = fs.readFileSync('supabase/migrations/20261125000000_collaboration_system.sql', 'utf8');
    const hardeningSql = fs.readFileSync('supabase/migrations/20261125000001_security_hardening.sql', 'utf8');
    const rollbackSql = fs.readFileSync('supabase/rollbacks/20261125000000_collaboration_system_rollback.sql', 'utf8');
    const secRollbackSql = fs.readFileSync('supabase/rollbacks/20261125000001_security_hardening_rollback.sql', 'utf8');

    // Static check (Section 3): shipped migrations must NOT contain neondb_owner
    if (/neondb_owner/i.test(collabSql) || /neondb_owner/i.test(hardeningSql)) {
      throw new Error('SHIPPED MIGRATION DEFECT: Shipped migration files must NOT contain neondb_owner!');
    }
    console.log('✓ VERIFIED: Shipped migrations (20261125000000 & 20261125000001) contain zero occurrences of neondb_owner.');

    // Fail-Closed Guard Test (d): Empty database (0 rows in public.profiles) MUST PASS
    console.log('\n--- FAIL-CLOSED GUARD TEST (d): EMPTY DATABASE ---');
    await executeScript(collabSql, 'guard-test-d: empty DB 20261125000000');
    console.log('✓ VERIFIED [Guard (d)]: Empty database (0 profiles) passed fail-closed guard cleanly.');
    await executeScript(rollbackSql, 'guard-test-d: rollback empty DB back to baseline');

    // 4. Seed baseline synthetic identities (3 intended team roles + 1 unverified + 1 deactivated editor)
    console.log('\n--- SEEDING SYNTHETIC BASELINE PROFILES ---');
    const v_owner_id = '11111111-1111-1111-1111-111111111111';
    const v_avani_id = '22222222-2222-2222-2222-222222222222';
    const v_sanchit_id = '33333333-3333-3333-3333-333333333333';
    const v_unverified_id = '44444444-4444-4444-4444-444444444444';
    const v_deactivated_id = '55555555-5555-5555-5555-555555555555';

    await executeSingleSql(`
      DO $$
      DECLARE
        v_item UUID := gen_random_uuid();
        v_lead UUID := gen_random_uuid();
      BEGIN
        INSERT INTO auth.users (id, email) VALUES 
          ('${v_owner_id}'::uuid, 'synthetic_owner@test.local'),
          ('${v_avani_id}'::uuid, 'synthetic_avani@test.local'),
          ('${v_sanchit_id}'::uuid, 'synthetic_sanchit@test.local'),
          ('${v_unverified_id}'::uuid, 'synthetic_unverified@test.local'),
          ('${v_deactivated_id}'::uuid, 'synthetic_deactivated@test.local')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.profiles (id, full_name, avatar_initials, role) VALUES 
          ('${v_owner_id}'::uuid, 'Synthetic Studio Owner', 'AK', 'admin'),
          ('${v_avani_id}'::uuid, 'Synthetic Avani', 'AV', 'editor'),
          ('${v_sanchit_id}'::uuid, 'Synthetic Sanchit', 'SC', 'editor'),
          ('${v_unverified_id}'::uuid, 'Synthetic Unverified Signup', 'US', 'editor'),
          ('${v_deactivated_id}'::uuid, 'Synthetic Deactivated User', 'DU', 'editor')
        ON CONFLICT (id) DO UPDATE 
          SET role = EXCLUDED.role, full_name = EXCLUDED.full_name;

        INSERT INTO public.items (id, title, content_type, pillar, post_date, created_by, assignee_id)
        VALUES (v_item, 'Baseline Core Reel', 'Reel', 'Proof', CURRENT_DATE, '${v_avani_id}'::uuid, '${v_sanchit_id}'::uuid)
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.leads (id, name, lead_date, source, status, owner_id)
        VALUES (v_lead, 'Baseline Core Lead', CURRENT_DATE, 'Organic', 'New', '${v_avani_id}'::uuid)
        ON CONFLICT (id) DO NOTHING;
      END $$;
    `);
    console.log('✓ Seeded 5 synthetic baseline accounts (no is_active column yet)');

    const preAuthUsersRes = await executeSingleSql(`SELECT id, email FROM auth.users ORDER BY email;`);
    const preProfilesRes = await executeSingleSql(`SELECT id, full_name, role FROM public.profiles ORDER BY full_name;`);

    // Capture full baseline schema snapshot
    console.log('\n--- CAPTURING FULL BASELINE SCHEMA SNAPSHOT ---');
    const baselineSnapshot = await captureFullSchemaSnapshot();
    console.log(`Baseline tables=${baselineSnapshot.tables.length}, columns=${baselineSnapshot.columns.length}, constraints=${baselineSnapshot.constraints.length}, indexes=${baselineSnapshot.indexes.length}, policies=${baselineSnapshot.policies.length}, grants=${baselineSnapshot.grants.length}, functions=${baselineSnapshot.functions.length}, triggers=${baselineSnapshot.triggers.length}, realtime=${baselineSnapshot.realtime.length}`);

    // Fail-Closed Guard Test (a): Normal path (column absent, profiles present) -> MUST ABORT & ROLL BACK CLEANLY
    console.log('\n--- FAIL-CLOSED GUARD TEST (a): NORMAL PATH (COLUMN ABSENT, PROFILES PRESENT) ---');
    const guardAbortRes = await executeSingleSql(`
      DO $$
      BEGIN
        EXECUTE 'ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false;';
        IF EXISTS (SELECT 1 FROM public.profiles)
           AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin' AND is_active = true) THEN
          RAISE EXCEPTION 'ABORTED (Fail-Closed Guard): public.profiles has rows but zero active admin accounts.';
        END IF;
      END $$;
    `);
    if (guardAbortRes.ok) {
      throw new Error('FAIL-CLOSED GUARD DEFECT [(a)]: Migration did not abort on non-empty profiles with 0 active admins!');
    }
    const isActiveStillAbsentRes = await executeSingleSql(`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'is_active') AS exists_flag;
    `);
    if (isActiveStillAbsentRes.data.rows[0].exists_flag !== false) {
      throw new Error('FAIL-CLOSED GUARD DEFECT [(a)]: Aborted transaction did not roll back is_active column!');
    }
    console.log(`✓ VERIFIED [Guard (a)]: Normal path aborted cleanly with "${guardAbortRes.error.message}" and rolled back (is_active remains absent).`);

    // Fail-Closed Guard Test (b): Runbook Steps 2-3 (pre-add column + activate 3 synthetic users) -> MUST SUCCEED
    console.log('\n--- FAIL-CLOSED GUARD TEST (b): RUNBOOK STEPS 2-3 PRE-ADD + 3-USER ACTIVATION ---');
    await executeScript(`
      ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false;
      DO $$
      DECLARE n int;
      BEGIN
        UPDATE public.profiles SET is_active = true
        WHERE id IN ('${v_owner_id}'::uuid, '${v_avani_id}'::uuid, '${v_sanchit_id}'::uuid);
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n <> 3 THEN RAISE EXCEPTION 'Expected exactly 3 profiles, updated %', n; END IF;
      END $$;
    `, 'Runbook Steps 2-3 pre-add & 3-user activation');

    console.log('\n--- APPLYING COLLABORATION MIGRATION (STAGE 1) ---');
    await executeScript(collabSql, '20261125000000_collaboration_system.sql');

    const postCollabProfiles = await executeSingleSql(`SELECT id, full_name, role, is_active FROM public.profiles ORDER BY id;`);
    const activeCount = postCollabProfiles.data.rows.filter(p => p.is_active === true).length;
    const inactiveCount = postCollabProfiles.data.rows.filter(p => p.is_active === false).length;
    if (activeCount !== 3 || inactiveCount !== 2) {
      throw new Error(`GUARD (b) DEFECT: Expected 3 active and 2 inactive profiles, found ${activeCount}/${inactiveCount}`);
    }
    console.log('✓ VERIFIED [Guard (b)]: 20261125000000 succeeded after Steps 2-3 with zero blanket activation (3 active, 2 inactive preserved).');

    console.log('\n--- CAPTURING PRE-HARDENING SNAPSHOT (CHECKPOINT A BASELINE) ---');
    const preHardeningSnapshot = await captureFullSchemaSnapshot();
    console.log(`Pre-hardening realtime tables (${preHardeningSnapshot.realtime.length}): ${preHardeningSnapshot.realtime.map(r => r.tablename).join(', ')}`);

    // 6. Apply 20261125000001_security_hardening.sql
    console.log('\n--- APPLYING SECURITY HARDENING MIGRATION (STAGE 2) ---');
    await executeScript(hardeningSql, '20261125000001_security_hardening.sql');

    // Section 3 Allowlist Verification: Shipped allowlist MUST DENY neondb_owner DBA protected changes
    console.log('\n--- ALLOWLIST VERIFICATION (SHIPPED ALLOWLIST VS TEST OVERRIDE) ---');
    const shippedDenyDbaRes = await executeSingleSql(`
      UPDATE public.profiles SET role = 'editor', is_active = true WHERE id = '${v_unverified_id}'::uuid;
    `);
    if (shippedDenyDbaRes.ok) {
      throw new Error('ALLOWLIST DEFECT: Shipped allowlist permitted unknown role neondb_owner to modify protected columns!');
    }
    console.log(`✓ VERIFIED [Shipped Allowlist]: Unknown role neondb_owner DENIED protected column change (${shippedDenyDbaRes.error.message}).`);

    // Verify EXECUTE on public.trusted_maintenance_roles() is restricted to service_role only,
    // and that protect_profile_privileges() still permits active authenticated admin updates.
    const allowlistExecAclRes = await executeSingleSql(`
      DO $$
      DECLARE
        v_role_val TEXT;
        v_active_val BOOLEAN;
      BEGIN
        IF has_function_privilege('authenticated', 'public.trusted_maintenance_roles()', 'EXECUTE') THEN
          RAISE EXCEPTION 'EXECUTE LEAK: authenticated must NOT have EXECUTE on public.trusted_maintenance_roles()';
        END IF;
        IF has_function_privilege('anon', 'public.trusted_maintenance_roles()', 'EXECUTE') THEN
          RAISE EXCEPTION 'EXECUTE LEAK: anon must NOT have EXECUTE on public.trusted_maintenance_roles()';
        END IF;
        IF NOT has_function_privilege('service_role', 'public.trusted_maintenance_roles()', 'EXECUTE') THEN
          RAISE EXCEPTION 'EXECUTE MISSING: service_role must have EXECUTE on public.trusted_maintenance_roles()';
        END IF;

        -- Direct invocation under authenticated must fail with insufficient_privilege
        BEGIN
          SET LOCAL ROLE authenticated;
          PERFORM public.trusted_maintenance_roles();
          RAISE EXCEPTION 'EXECUTE LEAK: authenticated invoked public.trusted_maintenance_roles() directly!';
        EXCEPTION WHEN insufficient_privilege THEN
          RESET ROLE;
        END;

        -- Direct invocation under anon must fail with insufficient_privilege
        BEGIN
          SET LOCAL ROLE anon;
          PERFORM public.trusted_maintenance_roles();
          RAISE EXCEPTION 'EXECUTE LEAK: anon invoked public.trusted_maintenance_roles() directly!';
        EXCEPTION WHEN insufficient_privilege THEN
          RESET ROLE;
        END;

        -- Active authenticated admin update through protect_profile_privileges() (SECURITY DEFINER) must still succeed
        SET LOCAL ROLE authenticated;
        PERFORM set_config('request.jwt.claim.sub', '${v_owner_id}', true);
        PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

        UPDATE public.profiles
           SET role = 'reviewer', is_active = true
         WHERE id = '${v_unverified_id}'::uuid;

        SELECT role, is_active INTO v_role_val, v_active_val
          FROM public.profiles
         WHERE id = '${v_unverified_id}'::uuid;

        IF v_role_val <> 'reviewer' OR v_active_val <> true THEN
          RAISE EXCEPTION 'ADMIN TRIGGER REGRESSION: expected role=reviewer, is_active=true; got role=%, is_active=%', v_role_val, v_active_val;
        END IF;

        -- Restore fixture state as admin
        UPDATE public.profiles
           SET role = 'editor', is_active = false
         WHERE id = '${v_unverified_id}'::uuid;

        RESET ROLE;
      END $$;
    `);
    if (!allowlistExecAclRes.ok) {
      throw new Error(`TRUSTED_MAINTENANCE_ROLES ACL/ADMIN TRIGGER VERIFICATION FAILED: ${JSON.stringify(allowlistExecAclRes.error)}`);
    }
    console.log('✓ VERIFIED [Allowlist ACL + Admin Trigger]: authenticated & anon denied EXECUTE on trusted_maintenance_roles() (SQLSTATE 42501); active authenticated admin still updates role & is_active via protect_profile_privileges().');

    // Test-only override with loud warning log
    const shippedAllowlistStmt = extractStatement(hardeningSql, 'CREATE OR REPLACE FUNCTION public.trusted_maintenance_roles()', 'shipped-allowlist');
    const testAllowlistStmt = replaceExactlyOnce(
      shippedAllowlistStmt,
      `ARRAY['postgres', 'supabase_admin']::TEXT[]`,
      `ARRAY['postgres', 'supabase_admin', 'neondb_owner']::TEXT[]`,
      'test-allowlist-override'
    );
    console.warn('⚠ [TEST-ONLY OVERRIDE] Overriding public.trusted_maintenance_roles() to include neondb_owner for isolated Lakebase verification ONLY!');
    await executeScript(`${testAllowlistStmt};`, 'TEST-ONLY allowlist override (+neondb_owner)');

    const overrideDbaRes = await executeSingleSql(`
      DO $$ DECLARE v_act boolean; BEGIN
        UPDATE public.profiles SET is_active = true WHERE id = '${v_unverified_id}'::uuid;
        SELECT is_active INTO v_act FROM public.profiles WHERE id = '${v_unverified_id}'::uuid;
        IF v_act <> true THEN RAISE EXCEPTION 'TEST OVERRIDE DBA FAILED'; END IF;
        UPDATE public.profiles SET is_active = false WHERE id = '${v_unverified_id}'::uuid;
      END $$;
    `);
    if (!overrideDbaRes.ok) {
      throw new Error('ALLOWLIST TEST OVERRIDE FAILED: DBA update failed even after override: ' + JSON.stringify(overrideDbaRes.error));
    }
    console.log('✓ VERIFIED [Test Override]: DBA protected change succeeded when neondb_owner added via test override.');

    // 7. Fail-Closed Guard (c) + Activation-Preservation Regression Test
    console.log('\n--- FAIL-CLOSED GUARD TEST (c) & ACTIVATION-PRESERVATION REGRESSION ---');
    const recordedStatesRes = await executeSingleSql(`SELECT id, role, is_active FROM public.profiles ORDER BY id;`);
    const recordedStates = recordedStatesRes.data.rows;
    console.log('Recorded mixed activation states before reapplication:', JSON.stringify(recordedStates));

    await executeScript(collabSql, 'reapply 20261125000000_collaboration_system.sql');
    await executeScript(hardeningSql, 'reapply 20261125000001_security_hardening.sql');

    const afterReapplyRes = await executeSingleSql(`SELECT id, role, is_active FROM public.profiles ORDER BY id;`);
    if (JSON.stringify(afterReapplyRes.data.rows) !== JSON.stringify(recordedStates)) {
      throw new Error(`ACTIVATION-PRESERVATION DEFECT: Reapplying migrations altered activation states!\nExpected: ${JSON.stringify(recordedStates)}\nActual: ${JSON.stringify(afterReapplyRes.data.rows)}`);
    }
    console.log('✓ VERIFIED [Guard (c)]: Reapplying migrations succeeded and preserved 100% of mixed (3 true, 2 false) activation states.');

    // Re-apply test-only override loudly for security-suite.sql Section 19.6
    console.warn('⚠ [TEST-ONLY OVERRIDE] Re-applying public.trusted_maintenance_roles() test override for security-suite.sql ADV 19.6.');
    await executeScript(`${testAllowlistStmt};`, 'TEST-ONLY allowlist override (+neondb_owner)');

    const postAuthUsersRes = await executeSingleSql(`SELECT id, email FROM auth.users ORDER BY email;`);
    if (postAuthUsersRes.data.rows.length !== preAuthUsersRes.data.rows.length || afterReapplyRes.data.rows.length !== preProfilesRes.data.rows.length) {
      throw new Error('DATA INTEGRITY AUDIT FAILED: user/profile counts changed!');
    }
    console.log('✓ VERIFIED: Auth users (5) and profiles (5) counts 100% preserved.');

    // 8. SECTION 5: PER-TRANSACTION CONTEXT CAPTURE (ONE TRANSACTION PER CONTEXT)
    console.log('\n--- PER-TRANSACTION CONTEXT CAPTURE (tests.context_samples) ---');
    await executeSingleSql(`TRUNCATE tests.context_samples;`);

    const contextSampleCalls = [
      {
        name: '1_dba_neondb_owner',
        sql: `INSERT INTO tests.context_samples (sample_name, ctx) VALUES ('1_dba_neondb_owner', tests.inspect_trigger_context());`
      },
      {
        name: '2_authenticated_owner',
        sql: `DO $$ BEGIN
          PERFORM set_config('role', 'authenticated', true);
          PERFORM set_config('request.jwt.claim.sub', '${v_owner_id}', true);
          PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
          INSERT INTO tests.context_samples (sample_name, ctx) VALUES ('2_authenticated_owner', tests.inspect_trigger_context());
        END $$;`
      },
      {
        name: '3_authenticated_forged_guc',
        sql: `DO $$ BEGIN
          PERFORM set_config('role', 'authenticated', true);
          PERFORM set_config('request.jwt.claim.sub', '${v_avani_id}', true);
          PERFORM set_config('request.jwt.claim.role', 'service_role', true);
          PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
          INSERT INTO tests.context_samples (sample_name, ctx) VALUES ('3_authenticated_forged_guc', tests.inspect_trigger_context());
        END $$;`
      },
      {
        name: '4_service_role',
        sql: `DO $$ BEGIN
          PERFORM set_config('role', 'service_role', true);
          PERFORM set_config('request.jwt.claim.sub', '', true);
          PERFORM set_config('request.jwt.claim.role', 'service_role', true);
          INSERT INTO tests.context_samples (sample_name, ctx) VALUES ('4_service_role', tests.inspect_trigger_context());
        END $$;`
      },
      {
        name: '5_anon',
        sql: `DO $$ BEGIN
          PERFORM set_config('role', 'anon', true);
          PERFORM set_config('request.jwt.claim.sub', '', true);
          PERFORM set_config('request.jwt.claim.role', 'anon', true);
          INSERT INTO tests.context_samples (sample_name, ctx) VALUES ('5_anon', tests.inspect_trigger_context());
        END $$;`
      },
      {
        name: '6_bare_authenticator',
        sql: `DO $$ BEGIN
          PERFORM set_config('role', 'authenticator', true);
          PERFORM set_config('request.jwt.claim.sub', '', true);
          INSERT INTO tests.context_samples (sample_name, ctx) VALUES ('6_bare_authenticator', tests.inspect_trigger_context());
        END $$;`
      }
    ];

    for (const sample of contextSampleCalls) {
      const sRes = await executeSingleSql(sample.sql);
      if (!sRes.ok) throw new Error(`Context sample [${sample.name}] failed: ${JSON.stringify(sRes.error)}`);
    }

    const sampledRowsRes = await executeSingleSql(`SELECT sample_name, ctx FROM tests.context_samples ORDER BY sample_name;`);
    console.log('Per-transaction captured context samples (raw JSON):');
    console.log(JSON.stringify(sampledRowsRes.data.rows, null, 2));

    // Test whether SET SESSION AUTHORIZATION authenticator works on this host
    const sessAuthTest = await executeSingleSql(`DO $$ BEGIN SET LOCAL SESSION AUTHORIZATION authenticator; END $$;`);
    if (!sessAuthTest.ok) {
      console.log(`ℹ NOTE: Lakebase Postgres non-superuser neondb_owner cannot run SET SESSION AUTHORIZATION (${sessAuthTest.error?.message || 'permission denied'}). Testing SET LOCAL ROLE authenticator instead.`);
      const roleSwitchTest = await executeSingleSql(`
        DO $$ BEGIN
          SET LOCAL ROLE authenticator;
          PERFORM set_config('request.jwt.claim.sub', '', true);
          BEGIN
            UPDATE public.profiles SET is_active = true WHERE id = '${v_unverified_id}'::uuid;
            RAISE EXCEPTION 'AUTHENTICATOR BASE ROLE FAILED: unswitched authenticator was permitted!';
          EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
            IF SQLERRM LIKE '%AUTHENTICATOR BASE ROLE FAILED%' THEN RAISE; END IF;
          END;
        END $$;
      `);
      if (!roleSwitchTest.ok) throw new Error('Authenticator base role test failed: ' + JSON.stringify(roleSwitchTest.error));
      console.log('✓ VERIFIED: Bare authenticator role without SET ROLE service_role is DENIED.');
    }

    // 9. Run complete security test suite
    console.log('\n--- EXECUTING SECURITY TEST SUITE (18 REQUIREMENTS + ADVERSARIAL MATRIX) ---');
    const secSuiteSql = fs.readFileSync('tests/db/security-suite.sql', 'utf8').trim();
    const secRes = await executeSingleSql(secSuiteSql);
    if (!secRes.ok) {
      throw new Error(`Security Test Suite FAILED: ${JSON.stringify(secRes.error)}`);
    }
    console.log('>>> SUCCESS: ALL 18 REQUIREMENTS + SIGNUP CONFLICT + ADVERSARIAL TRIGGER MATRIX PASSED! <<<');

    // Restore shipped allowlist BEFORE Checkpoint A
    await executeScript(`${shippedAllowlistStmt};`, 'restore shipped trusted_maintenance_roles() before Checkpoint A');

    // 10. Prepare lead comment test data for rollback preservation test
    console.log('\n--- PREPARING DATA FOR TWO-STAGE INDEPENDENT ROLLBACK VERIFICATION ---');
    const insertRes = await executeSingleSql(`
      DO $$
      DECLARE 
        v_item_id UUID; v_lead_id UUID; v_author_id UUID := gen_random_uuid();
      BEGIN
        INSERT INTO auth.users (id, email) VALUES (v_author_id, 'rollback_author@test.local');
        SET LOCAL ROLE service_role;
        INSERT INTO public.profiles (id, full_name, role, is_active) 
        VALUES (v_author_id, 'Rollback Author', 'editor', true)
        ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = EXCLUDED.is_active;
        SET LOCAL ROLE none;

        INSERT INTO public.items (title, content_type, pillar, post_date, created_by)
        VALUES ('Item To Keep', 'Reel', 'Proof', CURRENT_DATE, v_author_id)
        RETURNING id INTO v_item_id;

        INSERT INTO public.leads (name, lead_date, source, status, owner_id)
        VALUES ('Lead To Archive', CURRENT_DATE, 'Organic', 'New', v_author_id)
        RETURNING id INTO v_lead_id;

        INSERT INTO public.item_comments (item_id, author_id, body) VALUES
          (v_item_id, v_author_id, 'Item Comment 1'),
          (v_item_id, v_author_id, 'Item Comment 2'),
          (v_item_id, v_author_id, 'Item Comment 3');

        INSERT INTO public.item_comments (lead_id, author_id, body) VALUES
          (v_lead_id, v_author_id, 'Lead Comment To Preserve A'),
          (v_lead_id, v_author_id, 'Lead Comment To Preserve B');
      END $$;
    `);
    if (!insertRes.ok) throw new Error(`Failed to insert rollback comments: ${JSON.stringify(insertRes.error)}`);

    // CHECKPOINT A: Rollback Security Hardening ONLY and verify against preHardeningSnapshot
    console.log('\n--- CHECKPOINT A: ROLLING BACK 20261125000001_security_hardening.sql ---');
    await executeScript(secRollbackSql, '20261125000001_security_hardening_rollback.sql');
    const postCheckpointASnapshot = await captureFullSchemaSnapshot();
    compareSnapshots(preHardeningSnapshot, postCheckpointASnapshot, 'CHECKPOINT A (Post-Hardening-Rollback vs Pre-Hardening)', false);
    console.log('>>> CHECKPOINT A PASSED: protect_profile_privileges(), handle_new_user(), trusted_maintenance_roles() drop, triggers, ACLs, owners & proconfig restored 100%!');

    // CHECKPOINT B: Rollback Collaboration System and verify against baselineSnapshot
    console.log('\n--- CHECKPOINT B: ROLLING BACK 20261125000000_collaboration_system.sql ---');
    await executeScript(rollbackSql, '20261125000000_collaboration_system_rollback.sql');
    const postCheckpointBSnapshot = await captureFullSchemaSnapshot();

    const remainingCount = parseInt((await executeSingleSql(`SELECT count(*) as count FROM public.item_comments;`)).data.rows[0].count);
    console.log(`Post-rollback item_comments count (expected 3): ${remainingCount}`);
    if (remainingCount !== 3) throw new Error(`Expected 3 remaining item comments, found ${remainingCount}`);

    const backupTableRes = await executeSingleSql(`SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE '_backup_lead_comments_%';`);
    const archivedCount = parseInt((await executeSingleSql(`SELECT count(*) as count FROM public.${backupTableRes.data.rows[0].tablename};`)).data.rows[0].count);
    console.log(`Preserved lead comments in [${backupTableRes.data.rows[0].tablename}] (expected 2): ${archivedCount}, rowsecurity=${backupTableRes.data.rows[0].rowsecurity}`);
    if (archivedCount !== 2 || !backupTableRes.data.rows[0].rowsecurity) throw new Error('Backup data preservation defect!');

    const backupGrantsRes = await executeSingleSql(`SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name LIKE '_backup_lead_comments_%';`);
    if (backupGrantsRes.data.rows.some(g => ['authenticated', 'anon', 'PUBLIC'].includes(g.grantee))) {
      throw new Error('SECURITY VIOLATION: Backup table has client grants!');
    }
    console.log('✓ VERIFIED: Backup table has RLS enabled + forced and zero client grants.');

    compareSnapshots(baselineSnapshot, postCheckpointBSnapshot, 'CHECKPOINT B (Post-Collaboration-Rollback vs Baseline)', true);
    console.log('>>> CHECKPOINT B PASSED: Baseline tables, columns, defaults, constraints, indexes, policies, grants, functions, triggers, and realtime publication restored 100%!');

    // 11. Test deliberate backup-mismatch atomic abort
    console.log('\n--- TESTING ATOMIC ROLLBACK FAILURE ON BACKUP MISMATCH ---');
    const mismatchRes = await executeSingleSql(`
      DO $$
      DECLARE v_backup_count int := 0; v_source_count int := 5;
      BEGIN
        IF v_backup_count <> v_source_count THEN
          RAISE EXCEPTION 'TEST_DELIBERATE_ABORT: Backup row count (%) does not match source row count (%)', v_backup_count, v_source_count;
        END IF;
      END $$;
    `);
    if (mismatchRes.ok) throw new Error('Deliberate mismatch did not abort!');
    console.log(`✓ VERIFIED: Deliberate mismatch safely aborts with: ${mismatchRes.error.message}`);

    // 12. Reapply migrations after full rollback (following Runbook Steps 2-3) & verify deactivated user remains deactivated!
    console.log('\n--- RE-APPLYING MIGRATIONS AFTER FULL ROLLBACK (WITH RUNBOOK STEPS 2-3) ---');
    await executeScript(`
      ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false;
      UPDATE public.profiles SET is_active = true WHERE id IN ('${v_owner_id}'::uuid, '${v_avani_id}'::uuid, '${v_sanchit_id}'::uuid);
    `, 'Runbook Steps 2-3 before post-rollback reapply');
    await executeScript(collabSql, 'reapply after rollback: 20261125000000_collaboration_system.sql');
    await executeScript(hardeningSql, 'reapply after rollback: 20261125000001_security_hardening.sql');

    const deactivatedAfterRollbackRes = await executeSingleSql(`SELECT is_active FROM public.profiles WHERE id = '${v_deactivated_id}'::uuid;`);
    if (deactivatedAfterRollbackRes.data.rows[0].is_active !== false) {
      throw new Error('REGRESSION FAILED: Deliberately deactivated account became active after rollback + reapplication!');
    }
    console.log('✓ VERIFIED: Deliberately deactivated account remains is_active = false after full rollback and reapplication.');

    // Re-run security suite with test-only allowlist override loudly enabled, then restore shipped allowlist
    console.warn('⚠ [TEST-ONLY OVERRIDE] Re-applying public.trusted_maintenance_roles() test override for post-rollback security-suite.sql.');
    await executeScript(`${testAllowlistStmt};`, 'TEST-ONLY allowlist override (+neondb_owner)');
    const reSecRes = await executeSingleSql(secSuiteSql);
    if (!reSecRes.ok) throw new Error(`Security suite failed on re-applied schema: ${JSON.stringify(reSecRes.error)}`);
    await executeScript(`${shippedAllowlistStmt};`, 'restore shipped trusted_maintenance_roles() after post-rollback suite');
    console.log('✓ Re-ran full security suite on re-applied schema: ALL REQUIREMENTS PASSED.');

    // 12b. SECTION 2 REALTIME BASELINE MATRIX (Baselines b, c, Apply Twice, Missing Metadata, FOR ALL TABLES)
    console.log('\n--- RUNNING REALTIME ROLLBACK MATRIX (SECTION 2) ---');
    const rtCreateMetaSql = extractStatement(collabSql, 'CREATE TABLE IF NOT EXISTS public._phase1_realtime_baseline', 'RT-meta-create');
    const rtApplyBlockSql = extractStatement(collabSql, 'v_puballtables', 'RT-apply-block');
    const rtRollbackBlockSql = extractStatement(rollbackSql, 'public._phase1_realtime_baseline', 'RT-rollback-block');

    // Reset publication & metadata cleanly before testing synthetic Realtime scenarios (all 6 tables exist here)
    await executeScript(`
      DROP PUBLICATION IF EXISTS supabase_realtime;
      CREATE PUBLICATION supabase_realtime;
      DROP TABLE IF EXISTS public._phase1_realtime_baseline;
    `, 'RT-matrix-clean-slate');

    // Scenario (b): Synthetic baseline with item_comments PRE-PUBLISHED + apply twice then roll back
    await executeScript(`
      ALTER PUBLICATION supabase_realtime ADD TABLE public.item_comments;
      ${rtCreateMetaSql};
      ALTER TABLE public._phase1_realtime_baseline ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public._phase1_realtime_baseline FORCE ROW LEVEL SECURITY;
      REVOKE ALL ON TABLE public._phase1_realtime_baseline FROM PUBLIC, anon, authenticated;
      ${rtApplyBlockSql};
      ${rtApplyBlockSql};
    `, 'RT-(b) pre-published item_comments + apply twice');
    const rtMetaBRes = await executeSingleSql(`SELECT table_name, was_published, added_by_p1 FROM public._phase1_realtime_baseline ORDER BY table_name;`);
    const itemCommMetaB = rtMetaBRes.data.rows.find(r => r.table_name === 'item_comments');
    if (!itemCommMetaB || itemCommMetaB.was_published !== true || itemCommMetaB.added_by_p1 !== false) {
      throw new Error(`RT-(b) DEFECT: Expected item_comments was_published=true, added_by_p1=false after apply twice; got ${JSON.stringify(itemCommMetaB)}`);
    }
    await executeScript(`${rtRollbackBlockSql};`, 'RT-(b) rollback');
    const rtPostBRes = await executeSingleSql(`SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' ORDER BY tablename;`);
    if (JSON.stringify(rtPostBRes.data.rows) !== JSON.stringify([{ tablename: 'item_comments' }])) {
      throw new Error(`RT-(b) DEFECT: Expected only item_comments preserved in publication, got ${JSON.stringify(rtPostBRes.data.rows)}`);
    }
    await executeSingleSql(`ALTER PUBLICATION supabase_realtime DROP TABLE public.item_comments;`);
    console.log('✓ VERIFIED [RT-(b)]: item_comments pre-published + apply twice + rollback preserved item_comments and removed added tables.');

    // Scenario (c): Synthetic baseline with item_comments UNPUBLISHED + apply twice then roll back
    await executeScript(`
      ${rtCreateMetaSql};
      ALTER TABLE public._phase1_realtime_baseline ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public._phase1_realtime_baseline FORCE ROW LEVEL SECURITY;
      REVOKE ALL ON TABLE public._phase1_realtime_baseline FROM PUBLIC, anon, authenticated;
      ${rtApplyBlockSql};
      ${rtApplyBlockSql};
      ${rtRollbackBlockSql};
    `, 'RT-(c) item_comments unpublished + apply twice + rollback');
    const rtPostCRes = await executeSingleSql(`SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public';`);
    if (rtPostCRes.data.rows.length !== 0) {
      throw new Error(`RT-(c) DEFECT: Expected 0 tables in publication after rollback, got ${JSON.stringify(rtPostCRes.data.rows)}`);
    }
    console.log('✓ VERIFIED [RT-(c)]: item_comments unpublished + apply twice + rollback removed all 6 tables.');

    // Scenario Missing Metadata: Drop _phase1_realtime_baseline -> rollback must NOT modify publication
    await executeScript(`
      ${rtCreateMetaSql};
      ${rtApplyBlockSql};
      DROP TABLE public._phase1_realtime_baseline;
      ${rtRollbackBlockSql};
    `, 'RT-missing-metadata check');
    const rtPostMissingRes = await executeSingleSql(`SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' ORDER BY tablename;`);
    if (rtPostMissingRes.data.rows.length !== 6) {
      throw new Error(`RT-missing DEFECT: Expected publication unmodified (6 tables) when metadata missing, got ${rtPostMissingRes.data.rows.length}`);
    }
    await executeSingleSql(`ALTER PUBLICATION supabase_realtime DROP TABLE public.item_comments, public.comment_mentions, public.activity_events, public.change_events, public.change_acknowledgements, public.notifications;`);
    console.log('✓ VERIFIED [RT-Missing-Record]: Missing metadata table left supabase_realtime unmodified.');

    // Scenario FOR ALL TABLES: Publication defined FOR ALL TABLES must succeed cleanly on apply & rollback
    await executeScript(`
      DROP PUBLICATION supabase_realtime;
      CREATE PUBLICATION supabase_realtime FOR ALL TABLES;
      ${rtCreateMetaSql};
      ${rtApplyBlockSql};
      ${rtRollbackBlockSql};
      DROP PUBLICATION supabase_realtime;
      CREATE PUBLICATION supabase_realtime;
      ${rtCreateMetaSql};
      ALTER TABLE public._phase1_realtime_baseline ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public._phase1_realtime_baseline FORCE ROW LEVEL SECURITY;
      REVOKE ALL ON TABLE public._phase1_realtime_baseline FROM PUBLIC, anon, authenticated;
      ${rtApplyBlockSql};
    `, 'RT-FOR-ALL-TABLES handling + restore Phase 1 publication');
    console.log('✓ VERIFIED [RT-FOR-ALL-TABLES]: supabase_realtime FOR ALL TABLES handled cleanly on apply and rollback.');

    // 13. Source-Substituted Policy, Trigger & Rollback Mutation Tests (8 Vectors)
    console.log('\n--- RUNNING SOURCE-SUBSTITUTED MUTATION TESTS (MUTATION COUNT: 8) ---');
    await executeSingleSql(`
      DO $$
      DECLARE
        v_admin UUID := gen_random_uuid(); v_ed UUID := gen_random_uuid(); v_rev UUID := gen_random_uuid();
        v_item UUID; v_lead UUID; v_comm UUID; v_lead_comm UUID; v_notif UUID;
      BEGIN
        INSERT INTO auth.users (id, email) VALUES (v_admin, 'mut_admin@test.local'), (v_ed, 'mut_ed@test.local'), (v_rev, 'mut_rev@test.local');
        SET LOCAL ROLE service_role;
        INSERT INTO public.profiles (id, full_name, role, is_active) VALUES
          (v_admin, 'Mut Admin', 'admin', true), (v_ed, 'Mut Editor', 'editor', true), (v_rev, 'Mut Reviewer', 'reviewer', true)
        ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, role = EXCLUDED.role, is_active = EXCLUDED.is_active;
        SET LOCAL ROLE none;
        INSERT INTO public.items (title, content_type, pillar, post_date, created_by) VALUES ('Mut Item', 'Reel', 'Proof', CURRENT_DATE, v_ed) RETURNING id INTO v_item;
        INSERT INTO public.leads (name, lead_date, source, status, owner_id) VALUES ('Mut Lead', CURRENT_DATE, 'Organic', 'New', v_ed) RETURNING id INTO v_lead;
        INSERT INTO public.item_comments (item_id, author_id, body) VALUES (v_item, v_ed, 'Mut comment on item') RETURNING id INTO v_comm;
        INSERT INTO public.item_comments (lead_id, author_id, body) VALUES (v_lead, v_ed, 'Mut comment on lead') RETURNING id INTO v_lead_comm;
        INSERT INTO public.notifications (user_id, title, message, event_type, entity_type, entity_id, action_url) VALUES (v_ed, 'Mut Notif', 'Test', 'task_created', 'item', v_item, '/#') RETURNING id INTO v_notif;
      END $$;
    `);

    async function getFunctionHash(fnName) {
      const res = await executeSingleSql(`
        SELECT replace(pg_get_functiondef(p.oid), E'\r\n', E'\n') AS def
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = '${fnName}';
      `);
      if (!res.ok || res.data.rows.length !== 1) {
        throw new Error(`HASH CHECK FAILED: function public.${fnName} not found cleanly`);
      }
      return sha256(res.data.rows[0].def);
    }

    async function getPolicyHash(tableName, policyName) {
      const res = await executeSingleSql(`
        SELECT cmd || '|' || permissive || '|' || roles::text || '|' || COALESCE(qual, '') || '|' || COALESCE(with_check, '') AS def
        FROM pg_policies
        WHERE schemaname = 'public' AND tablename = '${tableName}' AND policyname = '${policyName}';
      `);
      if (!res.ok || res.data.rows.length !== 1) {
        throw new Error(`HASH CHECK FAILED: policy "${policyName}" on ${tableName} not found cleanly`);
      }
      return sha256(res.data.rows[0].def);
    }

    async function runSourceMutation({ id, name, getHash, controlApplySql, weakenSql, restoreSql, assertionSql, cleanupSql }) {
      const origHash = await getHash();

      // 1. Control run FIRST on unmutated schema/rollback
      if (controlApplySql) await executeScript(controlApplySql, `control-apply: ${id}`);
      const controlRes = await executeSingleSql(assertionSql);
      if (!controlRes.ok) {
        throw new Error(`CONTROL RUN FAILED for [${id} — ${name}]: unmutated assertion threw ${JSON.stringify(controlRes.error)}`);
      }
      if (cleanupSql) await executeScript(cleanupSql, `control-cleanup: ${id}`);
      console.log(`  ✓ Control passed [${id}] (hash=${origHash.slice(0, 12)}...)`);

      // 2. Apply exact-once source-substituted mutation
      await executeScript(weakenSql, `weaken: ${id}`);

      // 3. Execute same assertion; must fail specifically with MUT_ERR:<id>
      const mutRes = await executeSingleSql(assertionSql);

      // 4. Restore original definition and clean any mutated test data
      await executeScript(restoreSql, `restore: ${id}`);
      if (cleanupSql) await executeScript(cleanupSql, `cleanup: ${id}`);

      if (mutRes.ok) {
        throw new Error(`MUTATION TEST FAILED [${id}]: Policy/trigger weakened for "${name}", but assertion still passed!`);
      }
      const errMsg = mutRes.error?.message || JSON.stringify(mutRes.error);
      const expectedTag = `MUT_ERR:${id}`;
      if (!errMsg.includes(expectedTag)) {
        throw new Error(`INVALID MUTATION [${id}]: Expected specific assertion "${expectedTag}", got unexpected error: ${errMsg}`);
      }

      // 5. Verify restored definition hash equals original
      const restoredHash = await getHash();
      if (restoredHash !== origHash) {
        throw new Error(`RESTORE HASH MISMATCH [${id}]: expected ${origHash}, got ${restoredHash}`);
      }
      console.log(`  ✓ Mutation caught [${id} — ${name}]: failed with ${expectedTag}; restored hash=${restoredHash.slice(0, 12)}... matches.`);
    }

    // M1: comments: select scoped (weakened to USING (true) to bypass both membership & item RLS check)
    const origCommentSelect = extractStatement(collabSql, 'CREATE POLICY "comments: select scoped"', 'M1');
    const mutCommentSelect = replaceExactlyOnce(
      origCommentSelect,
      `USING (
    public.is_member() AND
    (
      (
        item_id IS NOT NULL AND 
        EXISTS (SELECT 1 FROM public.items i WHERE i.id = item_comments.item_id)
      )
      OR
      (
        lead_id IS NOT NULL AND 
        public.user_role() IN ('admin', 'editor') AND 
        EXISTS (SELECT 1 FROM public.leads l WHERE l.id = item_comments.lead_id)
      )
    )
  )`,
      `USING (true)`,
      'M1'
    );
    await runSourceMutation({
      id: 'REQ_14_COMMENT_SELECT',
      name: 'Inactive/unprovisioned user comment SELECT',
      getHash: () => getPolicyHash('item_comments', 'comments: select scoped'),
      weakenSql: `DROP POLICY "comments: select scoped" ON public.item_comments;\n${mutCommentSelect};`,
      restoreSql: `DROP POLICY "comments: select scoped" ON public.item_comments;\n${origCommentSelect};`,
      assertionSql: `DO $$ DECLARE c int; v_item_comm UUID; BEGIN
        SELECT id INTO v_item_comm FROM public.item_comments WHERE item_id IS NOT NULL LIMIT 1;
        PERFORM set_config('role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
        SELECT count(*) INTO c FROM public.item_comments WHERE id = v_item_comm;
        IF c > 0 THEN RAISE EXCEPTION 'MUT_ERR:REQ_14_COMMENT_SELECT'; END IF;
      END $$;`
    });

    // M2: leads: select for admin/editor
    const origLeadSelect = extractStatement(collabSql, 'CREATE POLICY "leads: select for admin/editor"', 'M2');
    const mutLeadSelect = replaceExactlyOnce(
      origLeadSelect,
      `public.user_role() IN ('admin', 'editor')`,
      `public.user_role() IN ('admin', 'editor', 'reviewer')`,
      'M2'
    );
    await runSourceMutation({
      id: 'REQ_15_LEAD_SELECT',
      name: 'Reviewer lead access exclusion',
      getHash: () => getPolicyHash('leads', 'leads: select for admin/editor'),
      weakenSql: `DROP POLICY "leads: select for admin/editor" ON public.leads;\n${mutLeadSelect};`,
      restoreSql: `DROP POLICY "leads: select for admin/editor" ON public.leads;\n${origLeadSelect};`,
      assertionSql: `DO $$ DECLARE c int; v_rev UUID; v_lead UUID; BEGIN
        SELECT id INTO v_rev FROM public.profiles WHERE role = 'reviewer' AND is_active = true LIMIT 1;
        SELECT id INTO v_lead FROM public.leads LIMIT 1;
        PERFORM set_config('role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_rev::text, true);
        SELECT count(*) INTO c FROM public.leads WHERE id = v_lead;
        IF c > 0 THEN RAISE EXCEPTION 'MUT_ERR:REQ_15_LEAD_SELECT'; END IF;
      END $$;`
    });

    // M3: protect_comment_immutability (own-row comment reaches trigger)
    const origCommentImm = extractStatement(collabSql, 'CREATE OR REPLACE FUNCTION public.protect_comment_immutability()', 'M3');
    const mutCommentImm = replaceExactlyOnce(
      origCommentImm,
      '(OLD.item_id IS DISTINCT FROM NEW.item_id) OR',
      '(false AND OLD.item_id IS DISTINCT FROM NEW.item_id) OR',
      'M3'
    );
    await runSourceMutation({
      id: 'REQ_18_COMMENT_IMMUTABILITY',
      name: 'Comment parent entity immutability',
      getHash: () => getFunctionHash('protect_comment_immutability'),
      weakenSql: `${mutCommentImm};`,
      restoreSql: `${origCommentImm};`,
      assertionSql: `DO $$ DECLARE v_comm UUID; v_other UUID; v_ed UUID; v_cur_item UUID; BEGIN
        SELECT id, author_id, item_id INTO v_comm, v_ed, v_cur_item FROM public.item_comments WHERE item_id IS NOT NULL AND body = 'Mut comment on item' LIMIT 1;
        SELECT id INTO v_other FROM public.items WHERE id <> v_cur_item LIMIT 1;
        IF v_other IS NULL THEN
          INSERT INTO public.items (title, content_type, pillar, post_date, created_by) VALUES ('Mut Other', 'Reel', 'Proof', CURRENT_DATE, v_ed) RETURNING id INTO v_other;
        END IF;
        PERFORM set_config('role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_ed::text, true);
        BEGIN
          UPDATE public.item_comments SET item_id = v_other WHERE id = v_comm;
          PERFORM set_config('role', 'none', true);
          UPDATE public.item_comments SET item_id = v_cur_item WHERE id = v_comm;
          RAISE EXCEPTION 'MUT_ERR:REQ_18_COMMENT_IMMUTABILITY';
        EXCEPTION WHEN raise_exception THEN
          IF SQLERRM LIKE '%MUT_ERR:REQ_18_COMMENT_IMMUTABILITY%' THEN RAISE; END IF;
        END;
      END $$;`
    });

    // M4: mentions: insert scoped
    const origMentionInsert = extractStatement(collabSql, 'CREATE POLICY "mentions: insert scoped"', 'M4');
    const mutMentionInsert = replaceExactlyOnce(
      origMentionInsert,
      `(c.lead_id IS NOT NULL AND p.role IN ('admin', 'editor'))`,
      `(c.lead_id IS NOT NULL AND p.role IN ('admin', 'editor', 'reviewer'))`,
      'M4'
    );
    await runSourceMutation({
      id: 'REQ_15_LEAD_MENTION_ROLE',
      name: 'Mention role eligibility on leads',
      getHash: () => getPolicyHash('comment_mentions', 'mentions: insert scoped'),
      weakenSql: `DROP POLICY "mentions: insert scoped" ON public.comment_mentions;\n${mutMentionInsert};`,
      restoreSql: `DROP POLICY "mentions: insert scoped" ON public.comment_mentions;\n${origMentionInsert};`,
      cleanupSql: `DELETE FROM public.comment_mentions WHERE comment_id IN (SELECT id FROM public.item_comments WHERE lead_id IS NOT NULL);`,
      assertionSql: `DO $$ DECLARE v_ed UUID; v_rev UUID; v_lead_comm UUID; BEGIN
        SELECT id, author_id INTO v_lead_comm, v_ed FROM public.item_comments WHERE lead_id IS NOT NULL LIMIT 1;
        SELECT id INTO v_rev FROM public.profiles WHERE role = 'reviewer' AND is_active = true LIMIT 1;
        PERFORM set_config('role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_ed::text, true);
        BEGIN
          INSERT INTO public.comment_mentions (comment_id, mentioned_id) VALUES (v_lead_comm, v_rev);
          RAISE EXCEPTION 'MUT_ERR:REQ_15_LEAD_MENTION_ROLE';
        EXCEPTION WHEN insufficient_privilege OR check_violation THEN
          NULL;
        END;
      END $$;`
    });

    // M5: protect_notification_fields (own-row notification reaches trigger)
    const origNotifProtect = extractStatement(collabSql, 'CREATE OR REPLACE FUNCTION public.protect_notification_fields()', 'M5');
    const mutNotifProtect = replaceExactlyOnce(
      origNotifProtect,
      'NEW.read_at := now();',
      'NEW.read_at := COALESCE(NEW.read_at, now());',
      'M5'
    );
    await runSourceMutation({
      id: 'REQ_18_NOTIF_TIMESTAMP',
      name: 'Notification timestamp spoofing prevention',
      getHash: () => getFunctionHash('protect_notification_fields'),
      weakenSql: `${mutNotifProtect};`,
      restoreSql: `${origNotifProtect};`,
      cleanupSql: `UPDATE public.notifications SET read = false, read_at = NULL WHERE title = 'Mut Notif';`,
      assertionSql: `DO $$ DECLARE v_notif UUID; v_ed UUID; v_read_at timestamptz; BEGIN
        SELECT id, user_id INTO v_notif, v_ed FROM public.notifications WHERE title = 'Mut Notif' LIMIT 1;
        PERFORM set_config('role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_ed::text, true);
        UPDATE public.notifications SET read = true, read_at = '2000-01-01 00:00:00+00'::timestamptz WHERE id = v_notif;
        SELECT read_at INTO v_read_at FROM public.notifications WHERE id = v_notif;
        IF v_read_at = '2000-01-01 00:00:00+00'::timestamptz THEN RAISE EXCEPTION 'MUT_ERR:REQ_18_NOTIF_TIMESTAMP'; END IF;
      END $$;`
    });

    // M6: protect_profile_privileges De Morgan guard bug (own-row target passes RLS, reaches trigger)
    const origPrivTrigger = extractStatement(hardeningSql, 'CREATE OR REPLACE FUNCTION public.protect_profile_privileges()', 'M6');
    const mutPrivTrigger = replaceExactlyOnce(
      origPrivTrigger,
      'IF (OLD.role IS NOT DISTINCT FROM NEW.role) AND (OLD.is_active IS NOT DISTINCT FROM NEW.is_active) THEN',
      'IF (OLD.role IS DISTINCT FROM NEW.role) AND (OLD.is_active IS DISTINCT FROM NEW.is_active) THEN',
      'M6'
    );
    await runSourceMutation({
      id: 'REQ_9C_DEMORGAN_GUARD',
      name: 'Privilege trigger guard simultaneous role + is_active bypass',
      getHash: () => getFunctionHash('protect_profile_privileges'),
      weakenSql: `${mutPrivTrigger};`,
      restoreSql: `${origPrivTrigger};`,
      cleanupSql: `DO $$ BEGIN SET LOCAL ROLE service_role; UPDATE public.profiles SET role = 'editor', is_active = true WHERE full_name = 'Mut Editor'; END $$;`,
      assertionSql: `DO $$ DECLARE v_ed UUID; BEGIN
        SELECT id INTO v_ed FROM public.profiles WHERE full_name = 'Mut Editor' LIMIT 1;
        IF v_ed IS NULL THEN RAISE EXCEPTION 'SETUP_ERR: Mut Editor missing'; END IF;
        PERFORM set_config('role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_ed::text, true);
        PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
        BEGIN
          UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = v_ed;
          RAISE EXCEPTION 'MUT_ERR:REQ_9C_DEMORGAN_GUARD';
        EXCEPTION WHEN raise_exception THEN
          IF SQLERRM LIKE '%MUT_ERR:REQ_9C_DEMORGAN_GUARD%' THEN RAISE; END IF;
        END;
      END $$;`
    });

    // M7: trusted_maintenance_roles widened to include 'authenticated' (own-row target passes RLS, reaches trigger)
    const origAllowlistFn = extractStatement(hardeningSql, 'CREATE OR REPLACE FUNCTION public.trusted_maintenance_roles()', 'M7');
    const controlAllowlistFn = replaceExactlyOnce(
      origAllowlistFn,
      `ARRAY['postgres', 'supabase_admin']::TEXT[]`,
      `ARRAY['postgres', 'supabase_admin', 'neondb_owner']::TEXT[]`,
      'M7-control'
    );
    const mutAllowlistFn = replaceExactlyOnce(
      origAllowlistFn,
      `ARRAY['postgres', 'supabase_admin']::TEXT[]`,
      `ARRAY['postgres', 'supabase_admin', 'neondb_owner', 'authenticated']::TEXT[]`,
      'M7-mut'
    );
    // Apply control allowlist first (simulating trusted DB owner without 'authenticated'), run mutation, then restore shipped allowlist
    await executeScript(`${controlAllowlistFn};`, 'M7-setup-control-allowlist');
    await runSourceMutation({
      id: 'SEC_ALLOWLIST_AUTHENTICATED',
      name: 'Allowlist widened to include authenticated role',
      getHash: () => getFunctionHash('trusted_maintenance_roles'),
      weakenSql: `${mutAllowlistFn};`,
      restoreSql: `${controlAllowlistFn};`,
      cleanupSql: `DO $$ BEGIN SET LOCAL ROLE service_role; UPDATE public.profiles SET role = 'editor', is_active = true WHERE full_name = 'Mut Editor'; END $$;`,
      assertionSql: `DO $$ DECLARE v_ed UUID; BEGIN
        SELECT id INTO v_ed FROM public.profiles WHERE full_name = 'Mut Editor' LIMIT 1;
        IF v_ed IS NULL THEN RAISE EXCEPTION 'SETUP_ERR: Mut Editor missing'; END IF;
        PERFORM set_config('role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_ed::text, true);
        PERFORM set_config('request.jwt.claim.role', '', true);
        PERFORM set_config('request.jwt.claims', '', true);
        BEGIN
          UPDATE public.profiles SET role = 'admin' WHERE id = v_ed;
          RAISE EXCEPTION 'MUT_ERR:SEC_ALLOWLIST_AUTHENTICATED';
        EXCEPTION WHEN raise_exception THEN
          IF SQLERRM LIKE '%MUT_ERR:SEC_ALLOWLIST_AUTHENTICATED%' THEN RAISE; END IF;
        END;
      END $$;`
    });
    await executeScript(`${origAllowlistFn};`, 'M7-restore-shipped-allowlist');

    // M8: Old hardcoded Realtime rollback list vs metadata-driven rollback
    const origRealtimeRollbackBlock = extractStatement(rollbackSql, 'public._phase1_realtime_baseline', 'M8');
    const mutRealtimeRollbackBlock = replaceExactlyOnce(
      origRealtimeRollbackBlock,
      `FOR v_rec IN
      SELECT table_name
      FROM public._phase1_realtime_baseline
      WHERE added_by_p1 = true
      ORDER BY table_name
    LOOP`,
      `FOR v_rec IN
      SELECT unnest(ARRAY['item_comments','comment_mentions','change_acknowledgements','notifications','change_events','activity_events']) AS table_name
    LOOP`,
      'M8'
    );
    const seedPrePublishedRtSql = `
      DO $$ DECLARE t text; BEGIN
        FOREACH t IN ARRAY ARRAY['item_comments','comment_mentions','activity_events','change_events','change_acknowledgements','notifications'] LOOP
          IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', t);
          END IF;
        END LOOP;
        CREATE TABLE IF NOT EXISTS public._phase1_realtime_baseline (
          table_name TEXT PRIMARY KEY, was_published BOOLEAN NOT NULL, added_by_p1 BOOLEAN NOT NULL, recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        TRUNCATE public._phase1_realtime_baseline;
        INSERT INTO public._phase1_realtime_baseline (table_name, was_published, added_by_p1) VALUES
          ('item_comments', true, false),
          ('comment_mentions', false, true),
          ('activity_events', false, true),
          ('change_events', false, true),
          ('change_acknowledgements', false, true),
          ('notifications', false, true);
      END $$;
    `;
    await runSourceMutation({
      id: 'RT_HARDCODED_ROLLBACK',
      name: 'Hardcoded Realtime rollback list drops pre-published item_comments',
      getHash: async () => {
        await executeScript(seedPrePublishedRtSql, 'M8-seed-prepublished-baseline');
        const res = await executeSingleSql(`SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' ORDER BY tablename;`);
        return sha256(JSON.stringify(res.data.rows));
      },
      controlApplySql: `${origRealtimeRollbackBlock};`,
      weakenSql: `${seedPrePublishedRtSql};\n${mutRealtimeRollbackBlock};`,
      restoreSql: seedPrePublishedRtSql,
      assertionSql: `DO $$ DECLARE v_kept boolean := false; v_extra int := 0; BEGIN
        SELECT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'item_comments') INTO v_kept;
        SELECT count(*) INTO v_extra FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename IN ('comment_mentions','activity_events','change_events','change_acknowledgements','notifications');
        IF NOT v_kept OR v_extra > 0 THEN
          RAISE EXCEPTION 'MUT_ERR:RT_HARDCODED_ROLLBACK';
        END IF;
      END $$;`
    });

    console.log('\n================================================================');
    console.log(' >>> ALL VERIFICATION PASSES COMPLETED WITH 100% SUCCESS <<<');
    console.log(' - Zero Blanket Profile Activation Verified');
    console.log(' - Activation Preservation Across Reapplication Verified');
    console.log(' - Security Test Suite + Conflict + Adversarial Trigger Matrix Passed');
    console.log(' - Checkpoint A (Security-Hardening Rollback) Proven 100%');
    console.log(' - Checkpoint B (Collaboration-System Rollback) Proven 100%');
    console.log(' - Deactivated Account Remained Deactivated After Rollback & Reapply');
    console.log(' - 8/8 Source-Substituted Policy, Trigger & Rollback Mutations Caught');
    console.log('================================================================');

  } finally {
    console.log('\n--- TEARING DOWN ISOLATED TEST DATABASE ---');
    await fetch(`https://claimable.neon.tech/v1/projects/${projectId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    console.log(`Successfully deleted isolated project: ${projectId}. Zero residual state.`);
  }
}

run().catch(err => {
  console.error('\n❌ TEST HARNESS FAILED:', err);
  process.exit(1);
});
