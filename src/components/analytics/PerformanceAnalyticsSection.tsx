import { useMemo, useState } from 'react';
import { CalendarDatePicker } from '@/components/ui/CalendarDatePicker';
import { DeliveryBreakdownCard } from '@/components/analytics/DeliveryBreakdownCard';
import { MetricStateValue } from '@/components/analytics/MetricStateValue';
import { TrendSvgChart } from '@/components/analytics/TrendSvgChart';
import { WorkloadBottleneckPanel } from '@/components/analytics/WorkloadBottleneckPanel';
import {
  buildAnalyticsTrendBuckets,
  computeCurrentBacklogCount,
  computeDeliveryMetrics,
  computePeriodComparison,
  computeWorkloadAnalytics,
  filterSummariesForAnalyticsRange,
  getAnalyticsRangeBounds,
  type AnalyticsRangePreset,
  type TrendGranularity,
} from '@/lib/analytics';
import { getKolkataDateString, type MemberLikeRow, type SummaryLikeRow } from '@/lib/performance';

interface PerformanceAnalyticsSectionProps {
  summaries: SummaryLikeRow[];
  members: MemberLikeRow[];
  accountabilityAvailable: boolean;
  selectedMemberId: string;
}

const RANGE_PRESETS: Array<{ id: AnalyticsRangePreset; label: string }> = [
  { id: 'this_iso_week', label: 'THIS ISO WEEK' },
  { id: 'last_4_iso_weeks', label: 'LAST 4 WEEKS' },
  { id: 'this_month', label: 'THIS MONTH' },
  { id: 'last_3_months', label: 'LAST 3 MONTHS' },
  { id: 'all_time', label: 'ALL TIME' },
  { id: 'custom', label: 'CUSTOM' },
];

export function PerformanceAnalyticsSection({
  summaries,
  members,
  accountabilityAvailable,
  selectedMemberId,
}: PerformanceAnalyticsSectionProps) {
  const todayIst = useMemo(() => getKolkataDateString(), []);
  const [rangePreset, setRangePreset] = useState<AnalyticsRangePreset>('last_4_iso_weeks');
  const [granularity, setGranularity] = useState<TrendGranularity>('iso_week');
  const [customStart, setCustomStart] = useState<string>(() => `${todayIst.slice(0, 7)}-01`);
  const [customEnd, setCustomEnd] = useState<string>(() => todayIst);

  const scopedSummaries = useMemo(
    () =>
      selectedMemberId === 'ALL'
        ? summaries
        : summaries.filter((s) => s.assignee_id === selectedMemberId),
    [summaries, selectedMemberId]
  );

  const bounds = useMemo(
    () => getAnalyticsRangeBounds(rangePreset, customStart, customEnd),
    [rangePreset, customStart, customEnd]
  );

  const rangedSummaries = useMemo(
    () => filterSummariesForAnalyticsRange(scopedSummaries, bounds),
    [scopedSummaries, bounds]
  );

  const delivery = useMemo(
    () => computeDeliveryMetrics(rangedSummaries, { accountabilityAvailable }),
    [rangedSummaries, accountabilityAvailable]
  );

  // Trend & comparison functions receive scopedSummaries (unfiltered) so cross-period items count accurately
  const trends = useMemo(
    () =>
      buildAnalyticsTrendBuckets(scopedSummaries, granularity, bounds, {
        accountabilityAvailable,
      }),
    [scopedSummaries, granularity, bounds, accountabilityAvailable]
  );

  const comparison = useMemo(
    () => computePeriodComparison(scopedSummaries, bounds, { accountabilityAvailable }),
    [scopedSummaries, bounds, accountabilityAvailable]
  );

  const carriedForwardBacklog = useMemo(
    () => computeCurrentBacklogCount(scopedSummaries, bounds, { accountabilityAvailable }),
    [scopedSummaries, bounds, accountabilityAvailable]
  );

  // Workload always reflects current team snapshot across all members
  const workload = useMemo(
    () => computeWorkloadAnalytics(members, summaries, { accountabilityAvailable }),
    [members, summaries, accountabilityAvailable]
  );

  const rangeLabel = bounds.startDate
    ? `${bounds.startDate} to ${bounds.endDate} (IST, inclusive)`
    : `All recorded items through ${bounds.endDate} (IST)`;

  return (
    <section className="perf-section g4-analytics" aria-label="G4 Performance Analytics">
      <div className="perf-section-head">
        <div>
          <span className="eyebrow">G4 PERFORMANCE ANALYTICS · {rangeLabel}</span>
          <h2>REPORTS, TRENDS &amp; WORKLOAD</h2>
        </div>

        <div className="g4-controls">
          <div className="perf-period-group" role="group" aria-label="Analytics reporting period">
            {RANGE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`perf-period-btn ${rangePreset === p.id ? 'active' : ''}`}
                onClick={() => {
                  setRangePreset(p.id);
                  if (p.id === 'last_3_months') setGranularity('month');
                  else if (p.id === 'this_iso_week' || p.id === 'last_4_iso_weeks') {
                    setGranularity('iso_week');
                  }
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="perf-period-group" role="group" aria-label="Trend granularity">
            <button
              type="button"
              className={`perf-period-btn ${granularity === 'iso_week' ? 'active' : ''}`}
              onClick={() => setGranularity('iso_week')}
            >
              ISO WEEK
            </button>
            <button
              type="button"
              className={`perf-period-btn ${granularity === 'month' ? 'active' : ''}`}
              onClick={() => setGranularity('month')}
            >
              MONTH
            </button>
          </div>
        </div>
      </div>

      {summaries.length === 0 ? (
        <div className="g4-panel" role="status" aria-label="Empty analytics dataset">
          <div className="g4-panel-head">
            <div>
              <span className="eyebrow">EMPTY DATASET</span>
              <h3>NO CONTENT ITEMS RECORDED YET</h3>
            </div>
          </div>
          <p className="perf-muted">
            Delivery rates, completion trends, and workload distribution will appear here once
            content items are created.
          </p>
        </div>
      ) : (
        <>
          {rangePreset === 'custom' && (
            <div className="g4-custom-range">
              <div className="g4-custom-field">
                <span className="eyebrow">START DATE (IST)</span>
                <CalendarDatePicker
                  value={customStart}
                  maxDate={todayIst}
                  ariaLabel="Analytics start date"
                  onChange={(d) => setCustomStart(d)}
                />
              </div>
              <div className="g4-custom-field">
                <span className="eyebrow">END DATE (IST)</span>
                <CalendarDatePicker
                  value={customEnd}
                  maxDate={todayIst}
                  ariaLabel="Analytics end date"
                  onChange={(d) => setCustomEnd(d)}
                />
              </div>
            </div>
          )}

          {/* Team Overview & Period Comparison KPIs */}
      <div className="g4-kpi-grid">
        <div className="perf-kpi-card">
          <span className="eyebrow">ITEMS CREATED</span>
          <MetricStateValue metric={comparison.created.current} showDetail={false} />
          <small>
            {comparison.created.supported && comparison.created.delta.status === 'ok'
              ? `${comparison.created.delta.value! > 0 ? '+' : ''}${comparison.created.delta.value} vs prior (${comparison.previousBounds?.startDate}..${comparison.previousBounds?.endDate})`
              : comparison.created.delta.reason ?? 'No prior comparison'}
          </small>
        </div>

        <div className="perf-kpi-card">
          <span className="eyebrow">ITEMS COMPLETED</span>
          <MetricStateValue metric={comparison.completed.current} showDetail={false} />
          <small>
            {comparison.completed.supported && comparison.completed.delta.status === 'ok'
              ? `${comparison.completed.delta.value! > 0 ? '+' : ''}${comparison.completed.delta.value} vs prior window`
              : comparison.completed.delta.reason ?? 'No prior comparison'}
          </small>
        </div>

        <div className="perf-kpi-card">
          <span className="eyebrow">ORIGINAL ON-TIME RATE</span>
          <MetricStateValue metric={delivery.originalDeadline.onTimeRatePct} unit="%" />
          <small>
            {comparison.originalOnTimeRatePct.supported &&
            comparison.originalOnTimeRatePct.delta.status === 'ok'
              ? `${comparison.originalOnTimeRatePct.delta.value! > 0 ? '+' : ''}${comparison.originalOnTimeRatePct.delta.value}pp vs prior`
              : comparison.originalOnTimeRatePct.delta.reason ?? 'Completed items only'}
          </small>
        </div>

        <div className="perf-kpi-card">
          <span className="eyebrow">ACTIVE OVERDUE (CURRENT)</span>
          <MetricStateValue metric={delivery.activeOverdue.overdueCount} dangerWhenPositive />
          <small>
            {delivery.activeOverdue.overdueRatePct.status === 'ok'
              ? `${delivery.activeOverdue.overdueRatePct.value}% of ${delivery.activeOverdue.eligibleActiveWithDeadlineCount} active w/ deadline`
              : delivery.activeOverdue.overdueRatePct.reason ?? 'Separate from completed rates'}
          </small>
        </div>

        <div className="perf-kpi-card">
          <span className="eyebrow">AVG DELAY (LATE COMPLETED)</span>
          <MetricStateValue metric={delivery.originalDeadline.averageDelayDays} unit="d" />
          <small>Measured against original deadline</small>
        </div>
      </div>

      {/* Completion & Delivery Trend Charts */}
      <div className="g4-charts-grid">
        <div className="g4-panel">
          <div className="g4-panel-head">
            <div>
              <span className="eyebrow">{granularity === 'iso_week' ? 'ISO WEEKLY' : 'MONTHLY'} VOLUME (IST)</span>
              <h3>CREATED VS COMPLETED</h3>
            </div>
            <div className="g4-legend">
              <span className="g4-legend-item">
                <i className="g4-swatch is-created" /> CREATED
              </span>
              <span className="g4-legend-item">
                <i className="g4-swatch is-completed" /> COMPLETED
              </span>
            </div>
          </div>

          <TrendSvgChart
            buckets={trends.buckets}
            variant="volume"
            ariaLabel="Created versus completed items trend chart"
          />

          {(trends.missingCreatedAtCount > 0 || trends.missingCompletedAtCount > 0) && (
            <p className="g4-disclosure">
              Excluded missing timestamps: {trends.missingCreatedAtCount} missing created_at ·{' '}
              {trends.missingCompletedAtCount} missing completed_at.
            </p>
          )}
        </div>

        <div className="g4-panel">
          <div className="g4-panel-head">
            <div>
              <span className="eyebrow">{granularity === 'iso_week' ? 'ISO WEEKLY' : 'MONTHLY'} DELIVERY</span>
              <h3>ORIGINAL ON-TIME DELIVERY %</h3>
            </div>
          </div>

          <TrendSvgChart
            buckets={trends.buckets}
            variant="ontime_rate"
            ariaLabel="Original deadline on-time delivery percentage trend chart"
          />

          <p className="g4-disclosure">
            <strong>Historical backlog &amp; overdue trends:</strong>{' '}
            {trends.historicalBacklog.reason}
          </p>
        </div>
      </div>

      {/* Delivery Performance Breakdown */}
      <div style={{ marginBottom: '16px' }}>
        <DeliveryBreakdownCard delivery={delivery} />
      </div>

          {/* Individual Workload & Team Bottlenecks */}
          <WorkloadBottleneckPanel
            workload={workload}
            members={members}
            carriedForwardBacklog={carriedForwardBacklog}
          />
        </>
      )}
    </section>
  );
}
