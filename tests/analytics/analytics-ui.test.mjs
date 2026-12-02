import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  collectNonOkMetricNotes,
  formatMetricState,
} from '../../src/components/analytics/formatMetricState.ts';

test('formatMetricState renders valid ok metrics with denominator and never coerces unavailable states to 0', () => {
  const okRes = formatMetricState(
    { status: 'ok', value: 85, denominator: 20, excludedCount: 2 },
    { unit: '%' }
  );
  assert.equal(okRes.display, '85%');
  assert.equal(okRes.badge, null);
  assert.equal(okRes.detail, 'n=20 · 2 excluded');

  const naRes = formatMetricState({
    status: 'na_zero_denominator',
    value: null,
    reason: 'No completed items with valid original deadline and completion timestamp.',
  });
  assert.equal(naRes.display, 'N/A');
  assert.equal(naRes.badge, 'ZERO DENOM');
  assert.notEqual(naRes.display, '0');
  assert.ok(naRes.detail?.includes('No completed items'));

  const partialRes = formatMetricState({
    status: 'partial_data',
    value: null,
    reason: 'Accountability schema unavailable.',
  });
  assert.equal(partialRes.display, 'Unavailable');
  assert.equal(partialRes.badge, 'PARTIAL');
  assert.equal(partialRes.tone, 'warn');

  const histRes = formatMetricState({
    status: 'unavailable_historical',
    value: null,
    reason: 'Historical snapshots not retained.',
  });
  assert.equal(histRes.display, 'Unavailable');
  assert.equal(histRes.badge, 'NO HISTORY');

  const missingRes = formatMetricState({
    status: 'missing_source',
    value: null,
    reason: 'Missing created_at.',
  });
  assert.equal(missingRes.display, 'Unavailable');
  assert.equal(missingRes.badge, 'MISSING DATA');
});

test('G4.2 components reuse G4.1 analytics engine with correct range scoping and zero duplicate Supabase queries', () => {
  const sectionSrc = fs.readFileSync(
    new URL('../../src/components/analytics/PerformanceAnalyticsSection.tsx', import.meta.url),
    'utf8'
  );
  const workloadSrc = fs.readFileSync(
    new URL('../../src/components/analytics/WorkloadBottleneckPanel.tsx', import.meta.url),
    'utf8'
  );
  const perfViewSrc = fs.readFileSync(
    new URL('../../src/views/PerformanceView.tsx', import.meta.url),
    'utf8'
  );

  assert.match(perfViewSrc, /<PerformanceAnalyticsSection/);
  assert.doesNotMatch(sectionSrc, /supabase/);
  assert.match(sectionSrc, /computeDeliveryMetrics\(rangedSummaries/);
  assert.match(sectionSrc, /buildAnalyticsTrendBuckets\(scopedSummaries/);
  assert.match(sectionSrc, /computePeriodComparison\(scopedSummaries/);
  assert.match(sectionSrc, /computeCurrentBacklogCount\(scopedSummaries/);
  assert.match(sectionSrc, /computeWorkloadAnalytics\(members,\s*summaries/);
  assert.match(workloadSrc, /ALL-TIME COMPLETED \(CURRENT OWNER\)/);
  assert.match(workloadSrc, /CURRENT SNAPSHOT ONLY/);
  assert.match(workloadSrc, /collectNonOkMetricNotes/);
  assert.match(sectionSrc, /summaries\.length === 0/);
  assert.match(sectionSrc, /NO CONTENT ITEMS RECORDED YET/);
});

test('collectNonOkMetricNotes deduplicates non-OK badge/reason pairs for non-hover display', () => {
  const notes = collectNonOkMetricNotes([
    { status: 'ok', value: 50 },
    { status: 'partial_data', value: null, reason: 'Overdue count unavailable without G1a schema.' },
    { status: 'partial_data', value: null, reason: 'Overdue count unavailable without G1a schema.' },
    { status: 'na_zero_denominator', value: null, reason: 'No completed deadline-tracked items for member.' },
  ]);
  assert.deepEqual(notes, [
    { badge: 'PARTIAL', detail: 'Overdue count unavailable without G1a schema.' },
    { badge: 'ZERO DENOM', detail: 'No completed deadline-tracked items for member.' },
  ]);
});
