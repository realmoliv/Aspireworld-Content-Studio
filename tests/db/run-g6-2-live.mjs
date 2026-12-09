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
  console.log(' ASPIRE WORLD — G6.2 LIVE DATABASE VERIFICATION');
  console.log(' Environment: Isolated Postgres 17 (NOT Supabase-verified)');
  console.log('================================================================');

  const regRes = await fetch('https://claimable.neon.tech/v1/agent/identity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'anonymous', capabilities: ['postgres'], source: 'g6-2-live-suite' }),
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

  async function execSql(query, maxRetries = 3) {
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
          signal: AbortSignal.timeout(10000),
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

    const preG62 = [
      '../../supabase/migrations/20261114000000_init.sql',
      '../../supabase/migrations/20261114000001_storage.sql',
      '../../supabase/migrations/20261124170000_lead_tracker_enhancements.sql',
      '../../supabase/migrations/20261125000000_collaboration_system.sql',
      '../../supabase/migrations/20261125000001_security_hardening.sql',
      '../../supabase/migrations/20261130000000_g1_accountability.sql',
      '../../supabase/migrations/20261130000001_profile_avatars.sql',
      '../../supabase/migrations/20261203000000_g5_rewards.sql',
      '../../supabase/migrations/20261204000000_g5_3_streaks_badges.sql',
    ];
    for (const m of preG62) {
      if (m.endsWith('20261130000001_profile_avatars.sql')) {
        await mustSql('ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;');
      } else {
        await execScript(m, m.split('/').pop());
      }
    }

    await mustSql(`
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.items, public.profiles, public.leads TO authenticated;
      GRANT SELECT ON public.item_assets, public.score_ledger TO authenticated;
    `);

    const U_ADMIN = '11111111-1111-1111-1111-111111111111';
    const U_ED1 = '22222222-2222-2222-2222-222222222222';
    const U_ED2 = '33333333-3333-3333-3333-333333333333';
    const U_REV = '44444444-4444-4444-4444-444444444444';
    const U_INACTIVE = '55555555-5555-5555-5555-555555555555';

    const ITEM_COLON = 'aaaa1111-1111-1111-1111-111111111111';
    const LEAD_ID = 'bbbb1111-1111-1111-1111-111111111111';

    const C_LEGACY_BLANK = 'cccc0001-1111-1111-1111-111111111111';
    const C_LEGACY_UNIQ = 'cccc0002-1111-1111-1111-111111111111';
    const C_LEGACY_DUP1 = 'cccc0003-1111-1111-1111-111111111111';
    const C_LEGACY_DUP2 = 'cccc0004-1111-1111-1111-111111111111';

    // Seed users, colon-titled item, lead, and pre-G6.2 legacy comments BEFORE G6.2 migrations
    await mustSql(`
      INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
        ('${U_ADMIN}', 'admin@test.local', '{"full_name":"Admin User"}'),
        ('${U_ED1}', 'ed1@test.local', '{"full_name":"Avani Editor"}'),
        ('${U_ED2}', 'ed2@test.local', '{"full_name":"Sanchit Editor"}'),
        ('${U_REV}', 'rev@test.local', '{"full_name":"Riya Reviewer"}'),
        ('${U_INACTIVE}', 'inactive@test.local', '{"full_name":"Inactive User"}');

      DO $seed$
      BEGIN
        SET LOCAL ROLE service_role;
        UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${U_ADMIN}';
        UPDATE public.profiles SET role = 'editor', is_active = true WHERE id IN ('${U_ED1}', '${U_ED2}');
        UPDATE public.profiles SET role = 'reviewer', is_active = true WHERE id = '${U_REV}';
        UPDATE public.profiles SET role = 'editor', is_active = false WHERE id = '${U_INACTIVE}';
      END
      $seed$;

      INSERT INTO public.items (id, title, content_type, pillar, post_date, status, assignee_id, created_by)
      VALUES ('${ITEM_COLON}', 'Q4: Launch Plan', 'Reel', 'Value', '2026-12-10', 'In Review', '${U_ED2}', '${U_ED1}');

      INSERT INTO public.leads (id, lead_date, name, owner_id)
      VALUES ('${LEAD_ID}', '2026-12-10', 'Lead: VIP Account', '${U_ED2}');

      -- Pre-G6.2 invalid blank comment (must not break ordered migration)
      INSERT INTO public.item_comments (id, item_id, author_id, body)
      VALUES ('${C_LEGACY_BLANK}', '${ITEM_COLON}', '${U_ED1}', '   ');

      -- Pre-G6.2 unique comment (triggers legacy preview in activity_events + notifications)
      INSERT INTO public.item_comments (id, item_id, author_id, body)
      VALUES ('${C_LEGACY_UNIQ}', '${ITEM_COLON}', '${U_ED1}', 'Unique legacy comment body');

      -- Two identical pre-G6.2 comments (ambiguous -> backfill must NOT guess)
      INSERT INTO public.item_comments (id, item_id, author_id, body)
      VALUES
        ('${C_LEGACY_DUP1}', '${ITEM_COLON}', '${U_ED1}', 'Looks good!'),
        ('${C_LEGACY_DUP2}', '${ITEM_COLON}', '${U_ED1}', 'Looks good!');
    `, 'seed_pre_g62');

    // Apply G6.2 migrations in exact order
    await execScript('../../supabase/migrations/20261208000000_g6_2_comments_mentions.sql', '20261208000000_g6_2_comments_mentions.sql');
    await execScript('../../supabase/migrations/20261209000000_g6_2_comment_hardening.sql', '20261209000000_g6_2_comment_hardening.sql');

    // 1. Legacy compatibility + NOT VALID enforcement
    await check('1. Ordered G6.2 migrations succeed with invalid legacy row and enforce new writes', async () => {
      const legacy = await mustSql(`SELECT body FROM public.item_comments WHERE id = '${C_LEGACY_BLANK}'`);
      assert(legacy.length === 1 && legacy[0].body === '   ', 'Legacy blank row preserved');

      const badUpdate = await execSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.update_item_comment_with_mentions('${C_LEGACY_BLANK}', '   ', '{}');
      `));
      assert(!badUpdate.ok, 'Updating legacy row to blank body must fail chk_comment_body_valid');

      const goodUpdate = await execSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.update_item_comment_with_mentions('${C_LEGACY_BLANK}', 'Fixed legacy body', '{}');
      `));
      assert(goodUpdate.ok, 'Updating legacy row to valid body must succeed');
    });

    // 2. Conservative backfill + colon-safe exact-ID redaction + identical-comment isolation
    await check('2. Backfill associates unique legacy comment only; soft-delete redacts exact ID & preserves colon title', async () => {
      const uniqNotif = await mustSql(`
        SELECT id, comment_id, message FROM public.notifications
        WHERE entity_id = '${ITEM_COLON}' AND message LIKE '%Unique legacy comment body'
      `);
      assert(uniqNotif.length === 1 && uniqNotif[0].comment_id === C_LEGACY_UNIQ, 'Unique legacy notification backfilled');

      const dupNotifs = await mustSql(`
        SELECT id, comment_id, message FROM public.notifications
        WHERE entity_id = '${ITEM_COLON}' AND message LIKE '%Looks good!'
      `);
      assert(dupNotifs.length === 2 && dupNotifs.every((n) => n.comment_id === null), 'Identical legacy notifications left unassociated');

      await mustSql(asUser('authenticated', U_ADMIN, `
        PERFORM * FROM public.soft_delete_item_comment('${C_LEGACY_UNIQ}');
      `), 'admin_soft_delete_legacy');

      const afterNotif = await mustSql(`SELECT message FROM public.notifications WHERE id = '${uniqNotif[0].id}'`);
      assert(
        afterNotif[0].message === 'Avani Editor commented on "Q4: Launch Plan" [Comment deleted]',
        `Expected colon title preserved & redacted, got: ${afterNotif[0].message}`
      );

      const afterAct = await mustSql(`
        SELECT metadata FROM public.activity_events
        WHERE event_type = 'comment_added' AND metadata->>'comment_id' = '${C_LEGACY_UNIQ}'
      `);
      assert(afterAct.length === 1 && !('body_preview' in afterAct[0].metadata) && afterAct[0].metadata.body_redacted === true, 'Historical activity body_preview redacted');

      // Sibling identical notifications untouched
      const dupAfter = await mustSql(`SELECT message FROM public.notifications WHERE entity_id = '${ITEM_COLON}' AND message LIKE '%Looks good!'`);
      assert(dupAfter.length === 2, 'Unrelated identical notifications remain untouched');
    });

    // 3. Atomic create RPC + rollback on invalid/inactive mention + zero previews
    await check('3. create_item_comment_with_mentions is atomic (rolls back on inactive mention) and writes zero previews', async () => {
      const rollbackAttempt = await execSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.create_item_comment_with_mentions('${ITEM_COLON}', 'Should roll back completely', ARRAY['${U_INACTIVE}']::uuid[]);
      `));
      assert(!rollbackAttempt.ok, 'Inactive mention target must fail RLS and roll back');

      const rolledBackRows = await mustSql(`SELECT id FROM public.item_comments WHERE body = 'Should roll back completely'`);
      assert(rolledBackRows.length === 0, 'Rolled-back comment must not persist');

      await mustSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.create_item_comment_with_mentions('${ITEM_COLON}', 'Secret body text @Riya', ARRAY['${U_REV}', '${U_REV}']::uuid[]);
      `), 'create_atomic_comment');

      const created = await mustSql(`SELECT id, author_name FROM public.item_comments WHERE body = 'Secret body text @Riya'`);
      assert(created.length === 1 && created[0].author_name === 'Avani Editor', 'Created comment attributed to profile');

      const mentions = await mustSql(`SELECT mentioned_id FROM public.comment_mentions WHERE comment_id = '${created[0].id}'`);
      assert(mentions.length === 1 && mentions[0].mentioned_id === U_REV, 'Duplicate mention UUIDs deduplicated');

      const act = await mustSql(`SELECT summary, metadata FROM public.activity_events WHERE metadata->>'comment_id' = '${created[0].id}'`);
      assert(act.length === 1 && !('body_preview' in act[0].metadata) && !act[0].summary.includes('Secret body text'), 'No body preview in new activity_events');

      const notifs = await mustSql(`SELECT comment_id, event_type, message FROM public.notifications WHERE comment_id = '${created[0].id}'`);
      assert(notifs.length === 2 && notifs.every((n) => !n.message.includes('Secret body text')), 'New notifications have comment_id and zero body text');
    });

    // 4. Author spoofing blocked on direct INSERT and UPDATE
    await check('4. author_name spoofing is blocked on direct INSERT and direct UPDATE', async () => {
      await mustSql(asUser('authenticated', U_ED1, `
        INSERT INTO public.item_comments (item_id, author_id, author_name, body)
        VALUES ('${ITEM_COLON}', '${U_ED1}', 'Spoofed Admin', 'Direct insert test');
      `), 'direct_insert_spoof');

      const inserted = await mustSql(`SELECT id, author_name FROM public.item_comments WHERE body = 'Direct insert test'`);
      assert(inserted.length === 1 && inserted[0].author_name === 'Avani Editor', 'Direct INSERT overwrote spoofed author_name with profile full_name');

      const updateSpoof = await execSql(asUser('authenticated', U_ED1, `
        UPDATE public.item_comments SET author_name = 'Spoofed Name' WHERE id = '${inserted[0].id}';
      `));
      assert(!updateSpoof.ok, 'Direct UPDATE changing author_name must be rejected');
    });

    // 5. Edit RPC: body-change-only activity, mention diff without re-notifying existing mentions, non-author blocked
    await check('5. update_item_comment_with_mentions diffs mentions cleanly and blocks non-authors', async () => {
      const target = await mustSql(`SELECT id FROM public.item_comments WHERE body = 'Secret body text @Riya'`);
      const cid = target[0].id;

      const nonAuthorEdit = await execSql(asUser('authenticated', U_ED2, `
        PERFORM * FROM public.update_item_comment_with_mentions('${cid}', 'Hijacked', '{}');
      `));
      assert(!nonAuthorEdit.ok, 'Non-author cannot edit another comment');

      // Same body, add U_ADMIN mention -> 0 comment_edited events, 1 new mention notification for U_ADMIN only
      await mustSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.update_item_comment_with_mentions('${cid}', 'Secret body text @Riya', ARRAY['${U_REV}', '${U_ADMIN}']::uuid[]);
      `), 'edit_mentions_only');

      const editedEv0 = await mustSql(`SELECT id FROM public.activity_events WHERE event_type = 'comment_edited' AND metadata->>'comment_id' = '${cid}'`);
      assert(editedEv0.length === 0, 'Unchanged body must not emit comment_edited');

      const revNotifs = await mustSql(`SELECT id FROM public.notifications WHERE comment_id = '${cid}' AND user_id = '${U_REV}' AND event_type = 'mention'`);
      assert(revNotifs.length === 1, 'Existing mention was not re-notified');

      // Change body -> emits 1 comment_edited event
      await mustSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.update_item_comment_with_mentions('${cid}', 'Edited secret body', ARRAY['${U_ADMIN}']::uuid[]);
      `), 'edit_body');

      const editedEv1 = await mustSql(`SELECT id FROM public.activity_events WHERE event_type = 'comment_edited' AND metadata->>'comment_id' = '${cid}'`);
      assert(editedEv1.length === 1, 'Changed body emits comment_edited');
    });

    // 6. Soft-delete boundary, hard-delete revocation, notification redaction guard, post-delete lock
    await check('6. Security boundaries: anon/inactive/non-author delete blocked, hard DELETE revoked, notification tamper blocked, post-delete lock', async () => {
      const target = await mustSql(`SELECT id FROM public.item_comments WHERE body = 'Edited secret body'`);
      const cid = target[0].id;

      assert(!(await execSql(asUser('anon', null, `PERFORM * FROM public.soft_delete_item_comment('${cid}');`))).ok, 'Anon delete rejected');
      assert(!(await execSql(asUser('authenticated', U_INACTIVE, `PERFORM * FROM public.soft_delete_item_comment('${cid}');`))).ok, 'Inactive user delete rejected');
      assert(!(await execSql(asUser('authenticated', U_ED2, `PERFORM * FROM public.soft_delete_item_comment('${cid}');`))).ok, 'Non-author non-admin delete rejected');

      // Direct hard DELETE rejected
      assert(!(await execSql(asUser('authenticated', U_ADMIN, `DELETE FROM public.item_comments WHERE id = '${cid}';`))).ok, 'Hard DELETE revoked from authenticated');

      // Direct notification message tamper ending with [Comment deleted] rejected
      assert(!(await execSql(asUser('authenticated', U_REV, `
        UPDATE public.notifications SET message = 'Tampered [Comment deleted]' WHERE user_id = '${U_REV}' AND comment_id = '${cid}';
      `))).ok, 'Authenticated client cannot exploit notification redaction exception');

      // Reviewer cannot delete a lead comment
      await mustSql(asUser('authenticated', U_ED2, `
        INSERT INTO public.item_comments (lead_id, author_id, body) VALUES ('${LEAD_ID}', '${U_ED2}', 'Lead private comment');
      `), 'seed_lead_comment');
      const leadComment = await mustSql(`SELECT id FROM public.item_comments WHERE lead_id = '${LEAD_ID}'`);
      assert(!(await execSql(asUser('authenticated', U_REV, `PERFORM * FROM public.soft_delete_item_comment('${leadComment[0].id}');`))).ok, 'Reviewer cannot access/delete lead comment');

      // Author soft-deletes -> success, body scrubbed, 1 comment_deleted event, post-delete edit/mention/delete blocked
      await mustSql(asUser('authenticated', U_ED1, `PERFORM * FROM public.soft_delete_item_comment('${cid}');`), 'author_soft_delete');
      const deletedRow = await mustSql(`SELECT body, deleted_at, deleted_by FROM public.item_comments WHERE id = '${cid}'`);
      assert(deletedRow[0].body === '[Comment deleted]' && deletedRow[0].deleted_at !== null && deletedRow[0].deleted_by === U_ED1, 'Deleted body replaced atomically');

      const delEv = await mustSql(`SELECT id FROM public.activity_events WHERE event_type = 'comment_deleted' AND metadata->>'comment_id' = '${cid}'`);
      assert(delEv.length === 1, 'Exactly one comment_deleted activity event emitted');

      assert(!(await execSql(asUser('authenticated', U_ADMIN, `PERFORM * FROM public.soft_delete_item_comment('${cid}');`))).ok, 'Double delete rejected');
      assert(!(await execSql(asUser('authenticated', U_ED1, `PERFORM * FROM public.update_item_comment_with_mentions('${cid}', 'Resurrected', '{}');`))).ok, 'Post-delete edit rejected');
      assert(!(await execSql(asUser('authenticated', U_ED1, `INSERT INTO public.comment_mentions (comment_id, mentioned_id) VALUES ('${cid}', '${U_REV}');`))).ok, 'Post-delete mention rejected');
    });

    // 7. G6.2.5: Self-mention exclusion, multiple mentions, re-added mention, and read-state preservation during redaction
    await check('7. Mention notifications exclude self, notify multiple recipients once, re-notify when re-added, and preserve read state on redaction', async () => {
      await mustSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.create_item_comment_with_mentions(
          '${ITEM_COLON}',
          'Multi-mention comment',
          ARRAY['${U_ED1}', '${U_REV}', '${U_ADMIN}']::uuid[]
        );
      `), 'create_multi_mention');

      const rows = await mustSql(`SELECT id FROM public.item_comments WHERE body = 'Multi-mention comment'`);
      const cid = rows[0].id;

      const selfNotifs = await mustSql(`SELECT id FROM public.notifications WHERE comment_id = '${cid}' AND user_id = '${U_ED1}' AND event_type = 'mention'`);
      assert(selfNotifs.length === 0, 'Author self-mention must not create a notification');

      const revNotifs = await mustSql(`SELECT id, read FROM public.notifications WHERE comment_id = '${cid}' AND user_id = '${U_REV}' AND event_type = 'mention'`);
      const adminNotifs = await mustSql(`SELECT id FROM public.notifications WHERE comment_id = '${cid}' AND user_id = '${U_ADMIN}' AND event_type = 'mention'`);
      assert(revNotifs.length === 1 && adminNotifs.length === 1, 'Each eligible mentioned user notified once');

      // Mark U_REV notification as read before removal/redaction
      await mustSql(asUser('authenticated', U_REV, `
        UPDATE public.notifications SET read = true WHERE id = '${revNotifs[0].id}';
      `), 'mark_notif_read');

      // Remove U_REV mention -> no new notification created
      await mustSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.update_item_comment_with_mentions('${cid}', 'Multi-mention comment', ARRAY['${U_ADMIN}']::uuid[]);
      `), 'remove_rev_mention');
      const revAfterRemove = await mustSql(`SELECT id FROM public.notifications WHERE comment_id = '${cid}' AND user_id = '${U_REV}' AND event_type = 'mention'`);
      assert(revAfterRemove.length === 1, 'Removing mention creates no new notification');

      // Re-add U_REV mention -> creates new notification for the new association
      await mustSql(asUser('authenticated', U_ED1, `
        PERFORM * FROM public.update_item_comment_with_mentions('${cid}', 'Multi-mention comment', ARRAY['${U_ADMIN}', '${U_REV}']::uuid[]);
      `), 'readd_rev_mention');
      const revAfterReadd = await mustSql(`SELECT id FROM public.notifications WHERE comment_id = '${cid}' AND user_id = '${U_REV}' AND event_type = 'mention'`);
      assert(revAfterReadd.length === 2, 'Re-adding removed mention creates notification for new association');

      // Soft-delete preserves existing read=true & read_at while redacting message
      await mustSql(asUser('authenticated', U_ED1, `PERFORM * FROM public.soft_delete_item_comment('${cid}');`), 'soft_delete_multi');
      const afterRedaction = await mustSql(`SELECT read, read_at, message FROM public.notifications WHERE id = '${revNotifs[0].id}'`);
      assert(
        afterRedaction[0].read === true && afterRedaction[0].read_at !== null && afterRedaction[0].message.endsWith('[Comment deleted]'),
        'Redaction preserves read/read_at state'
      );
    });

    // 8. G6.2.5: Client cannot forge activity_events or notifications, alter comment_id, or leak lead activity to reviewers
    await check('8. Clients cannot forge activity/notifications, alter notification.comment_id, or leak lead comments to reviewers', async () => {
      assert(!(await execSql(asUser('authenticated', U_ED1, `
        INSERT INTO public.activity_events (event_type, entity_type, entity_id, summary)
        VALUES ('comment_added', 'item', '${ITEM_COLON}', 'Forged event');
      `))).ok, 'Authenticated client cannot forge activity_events');

      assert(!(await execSql(asUser('authenticated', U_ED1, `
        INSERT INTO public.notifications (user_id, title, message, event_type, entity_type, entity_id)
        VALUES ('${U_REV}', 'Forged', 'Forged notification', 'mention', 'item', '${ITEM_COLON}');
      `))).ok, 'Authenticated client cannot forge notifications');

      assert(!(await execSql(asUser('authenticated', U_REV, `
        UPDATE public.notifications SET comment_id = NULL WHERE user_id = '${U_REV}';
      `))).ok, 'Authenticated client cannot alter notifications.comment_id');

      // Reviewer cannot see lead comment activity_events
      await mustSql(asUser('authenticated', U_REV, `
        DO $inner$
        DECLARE v_cnt INT;
        BEGIN
          SELECT COUNT(*) INTO v_cnt FROM public.activity_events WHERE entity_type = 'lead';
          IF v_cnt > 0 THEN
            RAISE EXCEPTION 'Reviewer saw % lead activity events!', v_cnt;
          END IF;
        END $inner$;
      `), 'reviewer_no_lead_activity');
    });

    console.log(`\n================================================================`);
    console.log(` G6.2 LIVE DB SUITE PASSED: ${passed} checks (isolated Postgres 17)`);
    console.log(`================================================================`);
  } finally {
    await fetch(`https://claimable.neon.tech/v1/projects/${projectId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }).catch(() => {});
  }
}

run().catch((err) => {
  console.error('\n❌ G6.2 LIVE DB SUITE FAILED:\n', err);
  process.exit(1);
});
