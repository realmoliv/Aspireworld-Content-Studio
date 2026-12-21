import { useMemo, useState } from 'react';
import type { Item } from '@/types';
import { Avatar, Button, Field, Input, Pill, SectionTitle, Select } from '@/components/ui';
import { PerformanceAnalyticsSection } from '@/components/analytics/PerformanceAnalyticsSection';
import { RewardsSection } from '@/components/rewards/RewardsSection';
import { getTeamMemberAvatar, getUserDesignation } from '@/constants';
import {
  aggregateInstagramInsights,
  formatClientInsightsReport,
  formatMetricValue,
} from '@/lib/publishing';
import {
  buildHistoricalPerformance,
  classifyItemWorkState,
  computeMemberScorecards,
  computeTeamOverview,
  getReversedLedgerIds,
  isDateInPeriod,
  isLedgerEntryReversible,
  isSummaryInPeriod,
  toKolkataDate,
  type LedgerEntryLikeRow,
  type PerformancePeriod,
  type PerformanceViewerAuth,
} from '@/lib/performance';
import { validateAdminReason, validateScoreAdjustmentInput } from '@/lib/accountability';
import type { UsePerformanceDataResult } from '@/hooks/usePerformanceData';
import type { AccountabilityActionResult } from '@/hooks/useAccountability';

interface PerformanceViewProps {
  data: UsePerformanceDataResult;
  viewerAuth: PerformanceViewerAuth;
  onOpenItem: (itemId: string) => void;
  setToast?: (msg: string) => void;
  items?: Item[];
  adminActions?: {
    isSubmitting: boolean;
    onScanOverdue: () => Promise<AccountabilityActionResult>;
    onAdjustScore: (input: {
      memberId: string;
      pointDelta: number;
      reason: string;
      itemId?: string | null;
      idempotencyKey: string;
    }) => Promise<AccountabilityActionResult>;
    onReverseEntry: (input: {
      ledgerId: string;
      reason: string;
    }) => Promise<AccountabilityActionResult>;
  };
}

const PERIOD_LABELS: Array<{ id: PerformancePeriod; label: string }> = [
  { id: 'all', label: 'ALL TIME' },
  { id: 'this_month', label: 'THIS MONTH' },
  { id: 'last_30_days', label: 'LAST 30 DAYS' },
];

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `adj-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function PerformanceView({ data, viewerAuth, onOpenItem, setToast, items = [], adminActions }: PerformanceViewProps) {
  const [period, setPeriod] = useState<PerformancePeriod>('all');
  const [selectedMemberId, setSelectedMemberId] = useState<string>('ALL');
  const [scanConfirmOpen, setScanConfirmOpen] = useState(false);
  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [adjustIdempotencyKey, setAdjustIdempotencyKey] = useState('');
  const [adjustMemberId, setAdjustMemberId] = useState('');
  const [adjustDelta, setAdjustDelta] = useState('5');
  const [adjustItemId, setAdjustItemId] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustConfirmStep, setAdjustConfirmStep] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const [reverseTarget, setReverseTarget] = useState<LedgerEntryLikeRow | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseError, setReverseError] = useState<string | null>(null);

  const filteredSummaries = useMemo(() => {
    if (period === 'all') return data.summaries;
    return data.summaries.filter((row) => isSummaryInPeriod(row, period));
  }, [data.summaries, period]);

  const filteredLedger = useMemo(() => {
    const byPeriod =
      period === 'all'
        ? data.ledgerEntries
        : data.ledgerEntries.filter((e) => isDateInPeriod(e.created_at, period));
    if (selectedMemberId === 'ALL') return byPeriod;
    return byPeriod.filter((e) => e.member_id === selectedMemberId);
  }, [data.ledgerEntries, period, selectedMemberId]);

  const scorecards = useMemo(
    () =>
      computeMemberScorecards(data.members, filteredSummaries, data.scoreTotals, viewerAuth, {
        accountabilityAvailable: data.accountabilityAvailable,
        leads: data.leads,
        calendarItems: data.calendarItems,
      }),
    [
      data.members,
      filteredSummaries,
      data.scoreTotals,
      viewerAuth,
      data.accountabilityAvailable,
      data.leads,
      data.calendarItems,
    ]
  );

  const overview = useMemo(
    () =>
      computeTeamOverview(scorecards, filteredSummaries, viewerAuth, {
        accountabilityAvailable: data.accountabilityAvailable,
      }),
    [scorecards, filteredSummaries, viewerAuth, data.accountabilityAvailable]
  );

  const historicalBuckets = useMemo(
    () =>
      buildHistoricalPerformance(
        filteredLedger,
        selectedMemberId === 'ALL'
          ? filteredSummaries
          : filteredSummaries.filter((s) => s.assignee_id === selectedMemberId),
        viewerAuth
      ),
    [filteredLedger, filteredSummaries, selectedMemberId, viewerAuth]
  );

  const spotlightItems = useMemo(() => {
    return filteredSummaries
      .filter((row) => {
        if (selectedMemberId !== 'ALL' && row.assignee_id !== selectedMemberId) return false;
        const st = classifyItemWorkState(row);
        return st === 'overdue' || (st === 'pending' && (row.delay_event_count ?? 0) > 0);
      })
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  }, [filteredSummaries, selectedMemberId]);

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of data.members) map.set(m.id, m.full_name);
    return map;
  }, [data.members]);

  const itemTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of data.summaries) map.set(s.item_id, s.title);
    return map;
  }, [data.summaries]);

  const canSeeLedger =
    !viewerAuth.isReviewer && (viewerAuth.isDemoMode || viewerAuth.isAdmin || viewerAuth.isEditor);
  const canUseAdminControls = Boolean(adminActions && (viewerAuth.isAdmin || viewerAuth.isDemoMode));
  const reversedLedgerIds = useMemo(
    () => getReversedLedgerIds(data.ledgerEntries),
    [data.ledgerEntries]
  );

  const insightsPeriodDays = period === 'last_30_days' || period === 'this_month' ? 30 : undefined;
  const insightsSummary = useMemo(
    () => aggregateInstagramInsights(items, insightsPeriodDays),
    [items, insightsPeriodDays]
  );

  const formatDeltaBadge = (delta: number | null) => {
    if (delta === null) return null;
    const sign = delta > 0 ? '+' : '';
    return `${sign}${delta}% vs prev`;
  };

  const handleCopyClientReport = async () => {
    const periodLabel = PERIOD_LABELS.find((p) => p.id === period)?.label || 'All Time';
    const report = formatClientInsightsReport(insightsSummary, { periodLabel });
    try {
      await navigator.clipboard?.writeText(report);
      setToast?.('Client report copied.');
    } catch {
      setToast?.('Unable to copy client report.');
    }
  };

  return (
    <div className="perf-page">
      <SectionTitle
        eyebrow="ACCOUNTABILITY & DELIVERY"
        title="PERFORMANCE DASHBOARD"
        action={
          <div className="perf-actions">
            {data.isDemoData && <Pill tone="warn">DEMO DATA</Pill>}
            {data.status === 'partial' && (
              <Pill tone="warn">Partial — accountability data unavailable</Pill>
            )}
            <div className="perf-period-group" role="group" aria-label="Time period">
              {PERIOD_LABELS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`perf-period-btn ${period === p.id ? 'active' : ''}`}
                  onClick={() => setPeriod(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <Button
              variant="secondary"
              disabled={data.isFetching}
              onClick={() => void data.refresh()}
            >
              {data.isFetching ? 'REFRESHING...' : 'REFRESH'}
            </Button>
            {canUseAdminControls && (
              <>
                <Button
                  variant="secondary"
                  disabled={adminActions?.isSubmitting}
                  onClick={() => setScanConfirmOpen(true)}
                >
                  SCAN OVERDUE ITEMS
                </Button>
                <Button
                  variant="primary"
                  disabled={adminActions?.isSubmitting}
                  onClick={() => {
                    setAdjustIdempotencyKey(createIdempotencyKey());
                    setAdjustMemberId(data.members[0]?.id || '');
                    setAdjustDelta('5');
                    setAdjustItemId('');
                    setAdjustReason('');
                    setAdjustConfirmStep(false);
                    setAdjustError(null);
                    setAdjustModalOpen(true);
                  }}
                >
                  ADJUST SCORE
                </Button>
              </>
            )}
          </div>
        }
      />

      {data.status === 'permission_denied' || data.status === 'network_error' ? (
        <div className="perf-banner perf-banner-error">
          <div>
            <strong>
              {data.status === 'permission_denied'
                ? 'Permission Denied'
                : 'Network Error Loading Performance Data'}
            </strong>
            <p>{data.errorMessage || 'Please try refreshing.'}</p>
          </div>
          <Button variant="secondary" disabled={data.isFetching} onClick={() => void data.refresh()}>
            RETRY
          </Button>
        </div>
      ) : null}

      {data.status === 'partial' && (
        <div className="perf-banner">
          <div>
            <strong>Partial — accountability data unavailable</strong>
            <p>
              Showing pending and completed counts from content items. Overdue counts, on-time
              delivery rate, and scores are unavailable until the G1a accountability schema is
              applied.
            </p>
          </div>
        </div>
      )}

      {/* Team-level Overview KPIs */}
      <section className="perf-kpi-grid" aria-label="Team performance overview">
        <div className="perf-kpi-card">
          <span className="eyebrow">PENDING WORK</span>
          <strong>{overview.pendingCount}</strong>
          <small>Open on-track items</small>
        </div>
        <div className="perf-kpi-card">
          <span className="eyebrow">COMPLETED WORK</span>
          <strong>{overview.completedCount}</strong>
          <small>Approved, scheduled or posted</small>
        </div>
        <div className="perf-kpi-card">
          <span className="eyebrow">OVERDUE WORK</span>
          <strong className={overview.overdueCount && overview.overdueCount > 0 ? 'perf-danger' : ''}>
            {overview.overdueCount === null ? 'Unavailable' : overview.overdueCount}
          </strong>
          <small>Past effective deadline</small>
        </div>
        <div className="perf-kpi-card">
          <span className="eyebrow">ON-TIME DELIVERY RATE</span>
          <strong>
            {!data.accountabilityAvailable
              ? 'Unavailable'
              : overview.teamOnTimeRatePct === null
                ? '—'
                : `${overview.teamOnTimeRatePct}%`}
          </strong>
          <small>Evaluated vs original deadline</small>
        </div>
        {overview.teamScoreVisibility === 'visible' && (
          <div className="perf-kpi-card">
            <span className="eyebrow">TEAM NET SCORE</span>
            <strong>
              {overview.teamScoreTotal === null
                ? 'Unavailable'
                : overview.teamScoreTotal > 0
                  ? `+${overview.teamScoreTotal}`
                  : overview.teamScoreTotal}
            </strong>
            <small>Sum of verified ledger entries</small>
          </div>
        )}
      </section>

      {/* Phase 6: Instagram Insights Summary */}
      <section className="perf-section" aria-label="Instagram Insights Summary">
        <div className="perf-section-head">
          <div>
            <span className="eyebrow">SOCIAL PERFORMANCE</span>
            <h2>INSTAGRAM INSIGHTS SUMMARY</h2>
          </div>
          <div className="perf-actions">
            <Pill>{insightsSummary.totals.itemCount} POSTS TRACKED</Pill>
            <Button variant="primary" onClick={() => void handleCopyClientReport()}>
              COPY CLIENT REPORT
            </Button>
          </div>
        </div>

        <div className="perf-kpi-grid" style={{ marginBottom: '14px' }}>
          {[
            ['VIEWS', formatMetricValue(insightsSummary.totals.views), formatDeltaBadge(insightsSummary.delta.views)],
            ['REACH', formatMetricValue(insightsSummary.totals.reach), formatDeltaBadge(insightsSummary.delta.reach)],
            ['LIKES', formatMetricValue(insightsSummary.totals.likes), formatDeltaBadge(insightsSummary.delta.likes)],
            ['COMMENTS', formatMetricValue(insightsSummary.totals.commentsCount), formatDeltaBadge(insightsSummary.delta.commentsCount)],
            ['SHARES', formatMetricValue(insightsSummary.totals.shares), formatDeltaBadge(insightsSummary.delta.shares)],
            ['SAVES', formatMetricValue(insightsSummary.totals.saves), formatDeltaBadge(insightsSummary.delta.saves)],
            [
              'AVG ENGAGEMENT RATE',
              formatMetricValue(insightsSummary.totals.avgEngagementRate, '%'),
              formatDeltaBadge(insightsSummary.delta.avgEngagementRate),
            ],
          ].map(([label, value, deltaText]) => (
            <div key={label as string} className="perf-kpi-card">
              <span className="eyebrow">{label}</span>
              <strong>{value}</strong>
              <small>{deltaText || (insightsPeriodDays ? 'No prior period data' : 'All tracked posts')}</small>
            </div>
          ))}
        </div>

        {insightsSummary.totals.itemCount === 0 ? (
          <p className="perf-muted">No Instagram metric snapshots recorded for this period yet.</p>
        ) : (
          <div className="g6-grid">
            <div className="g4-panel g6-card">
              <div className="g4-panel-head">
                <div>
                  <span className="eyebrow">BREAKDOWN</span>
                  <h3>BY FORMAT</h3>
                </div>
              </div>
              <div className="perf-table-wrap">
                <table className="perf-table">
                  <thead>
                    <tr>
                      <th>FORMAT</th>
                      <th>POSTS</th>
                      <th>REACH</th>
                      <th>VIEWS</th>
                      <th>ER</th>
                    </tr>
                  </thead>
                  <tbody>
                    {insightsSummary.byType.map((row) => (
                      <tr key={row.key}>
                        <td>{row.key}</td>
                        <td>{row.itemCount}</td>
                        <td>{formatMetricValue(row.reach)}</td>
                        <td>{formatMetricValue(row.views)}</td>
                        <td>{formatMetricValue(row.engagementRate, '%')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="g4-panel g6-card">
              <div className="g4-panel-head">
                <div>
                  <span className="eyebrow">BREAKDOWN</span>
                  <h3>BY PILLAR</h3>
                </div>
              </div>
              <div className="perf-table-wrap">
                <table className="perf-table">
                  <thead>
                    <tr>
                      <th>PILLAR</th>
                      <th>POSTS</th>
                      <th>REACH</th>
                      <th>VIEWS</th>
                      <th>ER</th>
                    </tr>
                  </thead>
                  <tbody>
                    {insightsSummary.byPillar.map((row) => (
                      <tr key={row.key}>
                        <td>{row.key}</td>
                        <td>{row.itemCount}</td>
                        <td>{formatMetricValue(row.reach)}</td>
                        <td>{formatMetricValue(row.views)}</td>
                        <td>{formatMetricValue(row.engagementRate, '%')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="g4-panel g6-card" style={{ gridColumn: '1 / -1' }}>
              <div className="g4-panel-head">
                <div>
                  <span className="eyebrow">TOP PERFORMING CONTENT</span>
                  <h3>HIGHEST REACH &amp; ENGAGEMENT</h3>
                </div>
              </div>
              <div className="perf-table-wrap">
                <table className="perf-table">
                  <thead>
                    <tr>
                      <th>TITLE</th>
                      <th>FORMAT</th>
                      <th>PILLAR</th>
                      <th>VIEWS</th>
                      <th>REACH</th>
                      <th>LIKES</th>
                      <th>SAVES</th>
                      <th>ER</th>
                    </tr>
                  </thead>
                  <tbody>
                    {insightsSummary.topPerformingItems.map((top) => (
                      <tr key={top.id}>
                        <td>
                          <button
                            type="button"
                            className="perf-link-btn"
                            onClick={() => onOpenItem(top.id)}
                          >
                            {top.title}
                          </button>
                        </td>
                        <td>{top.type}</td>
                        <td>{top.pillar}</td>
                        <td>{formatMetricValue(top.views)}</td>
                        <td>{formatMetricValue(top.reach)}</td>
                        <td>{formatMetricValue(top.likes)}</td>
                        <td>{formatMetricValue(top.saves)}</td>
                        <td>{formatMetricValue(top.engagementRate, '%')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Individual Team Scorecards (alphabetical order, never ranked) */}
      <section className="perf-section">
        <div className="perf-section-head">
          <div>
            <span className="eyebrow">INDIVIDUAL SCORECARDS</span>
            <h2>TEAM MEMBERS</h2>
          </div>
          {selectedMemberId !== 'ALL' && (
            <Button variant="secondary" onClick={() => setSelectedMemberId('ALL')}>
              SHOW ALL MEMBERS
            </Button>
          )}
        </div>

        {data.status === 'loading' && data.members.length === 0 ? (
          <p className="perf-muted">Loading team scorecards...</p>
        ) : (
          <div className="perf-scorecards-grid">
            {scorecards.map((card) => {
              const av = getTeamMemberAvatar(card.memberId, data.members);
              const isSelected = selectedMemberId === card.memberId;
              const rateDisplay = !data.accountabilityAvailable
                ? 'Unavailable'
                : card.onTimeRatePct === null
                  ? '—'
                  : `${card.onTimeRatePct}%`;

              let scoreDisplay = 'Unavailable';
              if (card.scoreVisibility === 'private') {
                scoreDisplay = 'Private';
              } else if (card.scoreVisibility === 'hidden') {
                scoreDisplay = 'Restricted';
              } else if (data.accountabilityAvailable && card.totalScore !== null) {
                scoreDisplay = card.totalScore > 0 ? `+${card.totalScore}` : String(card.totalScore);
              }

              return (
                <button
                  key={card.memberId}
                  type="button"
                  className={`perf-member-card ${isSelected ? 'active' : ''}`}
                  onClick={() =>
                    setSelectedMemberId((prev) => (prev === card.memberId ? 'ALL' : card.memberId))
                  }
                >
                  <div className="perf-member-head">
                    <div className="perf-member-id">
                      <Avatar
                        src={card.avatarUrl || av.avatarUrl}
                        initials={card.avatarInitials}
                        name={card.fullName}
                      />
                      <div>
                        <strong>{card.fullName}</strong>
                        <small>{getUserDesignation(card.fullName, card.role)}</small>
                      </div>
                    </div>
                    {card.scoreVisibility !== 'hidden' && (
                      <div className="perf-score-pill">
                        <span>SCORE</span>
                        <strong>{scoreDisplay}</strong>
                      </div>
                    )}
                  </div>

                  <div className="perf-member-metrics">
                    <div>
                      <span>PENDING</span>
                      <strong>{card.pendingCount}</strong>
                    </div>
                    <div>
                      <span>COMPLETED</span>
                      <strong>{card.completedCount}</strong>
                    </div>
                    <div>
                      <span>OVERDUE</span>
                      <strong className={card.overdueCount && card.overdueCount > 0 ? 'perf-danger' : ''}>
                        {card.overdueCount === null ? 'Unavailable' : card.overdueCount}
                      </strong>
                    </div>
                  </div>

                  <div className="perf-rate-row">
                    <div className="perf-rate-label">
                      <span>ON-TIME DELIVERY RATE</span>
                      <strong>{rateDisplay}</strong>
                    </div>
                    <div className="perf-rate-bar">
                      <span
                        style={{
                          width: `${card.onTimeRatePct ?? 0}%`,
                        }}
                      />
                    </div>
                  </div>

                  {data.accountabilityAvailable && card.scoreVisibility === 'visible' && (
                    <div className="perf-score-breakdown">
                      <span>
                        DELIVERY: <strong>{card.deliveryScore ?? 0}</strong>
                      </span>
                      <span>
                        LEADS: <strong>{card.leadScore ?? 0}</strong> ({card.leadsManagedCount}/{card.leadsAddedCount})
                      </span>
                      {card.strategistScore !== null && (
                        <span>
                          CALENDAR: <strong>+{card.strategistScore}</strong> ({card.calendarItemsCreated})
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Overdue & Delayed Spotlight */}
      <section className="perf-section">
        <div className="perf-section-head">
          <div>
            <span className="eyebrow">ATTENTION REQUIRED</span>
            <h2>OVERDUE & DELAYED ITEMS</h2>
          </div>
          <Pill>{spotlightItems.length} ITEMS</Pill>
        </div>

        {!data.accountabilityAvailable ? (
          <p className="perf-muted">Overdue details unavailable until G1a accountability view is applied.</p>
        ) : spotlightItems.length === 0 ? (
          <p className="perf-muted">No overdue or delayed open items in this view.</p>
        ) : (
          <div className="perf-spotlight-list">
            {spotlightItems.map((item) => {
              const assigneeName = item.assignee_id
                ? memberNameById.get(item.assignee_id) || 'Assigned member'
                : 'Unassigned';
              return (
                <button
                  key={item.item_id}
                  type="button"
                  className="perf-spotlight-row"
                  onClick={() => onOpenItem(item.item_id)}
                >
                  <div className="perf-spotlight-main">
                    <strong>{item.title}</strong>
                    <small>
                      {assigneeName} · Original due {item.original_due_date || '—'}
                      {item.due_date && item.due_date !== item.original_due_date
                        ? ` · Revised ${item.due_date}`
                        : ''}
                    </small>
                    {item.latest_delay_reason && (
                      <p className="perf-delay-reason">Reason: {item.latest_delay_reason}</p>
                    )}
                  </div>
                  <div className="perf-spotlight-badges">
                    {item.is_excused ? <Pill>EXCUSED</Pill> : <Pill tone="danger">OVERDUE</Pill>}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* G4.2 Performance Analytics (Reports, Trends, Delivery & Workload) */}
      <PerformanceAnalyticsSection
        summaries={data.summaries}
        members={data.members}
        accountabilityAvailable={data.accountabilityAvailable}
        selectedMemberId={selectedMemberId}
      />

      {/* G5 Rewards & Gamification */}
      <RewardsSection
        data={data}
        viewerAuth={viewerAuth}
        selectedMemberId={selectedMemberId}
        setToast={setToast}
      />

      {/* Historical Performance & Ledger (hidden for reviewers) */}
      <section className="perf-section">
        <div className="perf-section-head">
          <div>
            <span className="eyebrow">TREND OVER TIME (ASIA/KOLKATA)</span>
            <h2>HISTORICAL PERFORMANCE</h2>
          </div>
        </div>

        {historicalBuckets.length === 0 ? (
          <p className="perf-muted">No historical delivery or score events in this period.</p>
        ) : (
          <div className="perf-table-wrap">
            <table className="perf-table">
              <thead>
                <tr>
                  <th>PERIOD</th>
                  <th>ON-TIME</th>
                  <th>LATE / OVERDUE</th>
                  {canSeeLedger && <th>NET POINTS</th>}
                </tr>
              </thead>
              <tbody>
                {historicalBuckets.map((b) => (
                  <tr key={b.periodKey}>
                    <td>{b.label}</td>
                    <td>{b.onTimeCount}</td>
                    <td>{b.lateOrOverdueCount}</td>
                    {canSeeLedger && (
                      <td>
                        {b.netPointDelta === null
                          ? 'Unavailable'
                          : b.netPointDelta > 0
                            ? `+${b.netPointDelta}`
                            : b.netPointDelta}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {canSeeLedger && (
        <section className="perf-section">
          <div className="perf-section-head">
            <div>
              <span className="eyebrow">APPEND-ONLY AUDIT TRAIL</span>
              <h2>SCORE LEDGER</h2>
            </div>
            <Pill>{filteredLedger.length} ENTRIES</Pill>
          </div>

          {!data.accountabilityAvailable ? (
            <p className="perf-muted">Score ledger unavailable until G1a migration is applied.</p>
          ) : filteredLedger.length === 0 ? (
            <p className="perf-muted">No score ledger entries match the current filter.</p>
          ) : (
            <>
              <div className="perf-table-wrap">
                <table className="perf-table">
                  <thead>
                    <tr>
                      <th>DATE</th>
                      <th>MEMBER</th>
                      <th>TYPE</th>
                      <th>POINTS</th>
                      <th>REASON</th>
                      <th>ITEM</th>
                      {canUseAdminControls && <th>ADMIN</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLedger.map((entry) => {
                      const itemTitle = entry.item_id ? itemTitleById.get(entry.item_id) : null;
                      const isReversible = isLedgerEntryReversible(entry, reversedLedgerIds);
                      return (
                        <tr key={entry.id}>
                          <td>{toKolkataDate(entry.created_at) || entry.created_at.slice(0, 10)}</td>
                          <td>{memberNameById.get(entry.member_id) || entry.member_id.slice(0, 8)}</td>
                          <td>{entry.entry_type.toUpperCase()}</td>
                          <td className={entry.point_delta < 0 ? 'perf-danger' : ''}>
                            {entry.point_delta > 0 ? `+${entry.point_delta}` : entry.point_delta}
                          </td>
                          <td>{entry.reason}</td>
                          <td>
                            {entry.item_id ? (
                              <button
                                type="button"
                                className="perf-link-btn"
                                onClick={() => onOpenItem(entry.item_id!)}
                              >
                                {itemTitle || 'View item'}
                              </button>
                            ) : (
                              '—'
                            )}
                          </td>
                          {canUseAdminControls && (
                            <td>
                              {isReversible ? (
                                <Button
                                  variant="secondary"
                                  disabled={adminActions?.isSubmitting}
                                  onClick={() => {
                                    setReverseTarget(entry);
                                    setReverseReason('');
                                    setReverseError(null);
                                  }}
                                >
                                  REVERSE
                                </Button>
                              ) : (
                                <span className="perf-muted">—</span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {data.hasMoreLedger && (
                <div className="perf-load-more">
                  <Button
                    variant="secondary"
                    disabled={data.isLoadingMore}
                    onClick={() => void data.loadMoreLedger()}
                  >
                    {data.isLoadingMore ? 'LOADING...' : 'LOAD MORE ENTRIES'}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Admin Scan Overdue Confirmation Modal */}
      {scanConfirmOpen && canUseAdminControls && (
        <div className="modal-backdrop" onClick={() => setScanConfirmOpen(false)}>
          <div className="modal-content lead-popup-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <span className="eyebrow">ADMIN ACTION</span>
                <h3>SCAN OVERDUE ITEMS?</h3>
              </div>
            </div>
            <div className="modal-body">
              <p className="poka-yoke-text">
                This will scan active past-due items, record delay events, and may apply score penalties
                per the active penalty policy.
              </p>
            </div>
            <div className="modal-foot">
              <Button type="button" onClick={() => setScanConfirmOpen(false)}>
                CANCEL
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={adminActions?.isSubmitting}
                onClick={async () => {
                  if (!adminActions) return;
                  const res = await adminActions.onScanOverdue();
                  setScanConfirmOpen(false);
                  if (setToast) setToast(res.message);
                }}
              >
                {adminActions?.isSubmitting ? 'SCANNING...' : 'CONFIRM SCAN'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Score Adjustment Modal (with idempotency key + confirmation step) */}
      {adjustModalOpen && canUseAdminControls && (
        <div className="modal-backdrop" onClick={() => setAdjustModalOpen(false)}>
          <div className="modal-content lead-popup-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <span className="eyebrow">ADMIN SCORE CORRECTION</span>
                <h3>{adjustConfirmStep ? 'CONFIRM SCORE ADJUSTMENT' : 'ADJUST MEMBER SCORE'}</h3>
              </div>
            </div>
            <div className="modal-body">
              {!adjustConfirmStep ? (
                <>
                  <Field label="TEAM MEMBER" required>
                    <Select
                      value={adjustMemberId}
                      onChange={(e) => {
                        setAdjustMemberId(e.target.value);
                        setAdjustError(null);
                      }}
                    >
                      <option value="">Select member...</option>
                      {data.members.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.full_name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="POINT DELTA (NON-ZERO INTEGER)" required>
                    <Input
                      type="number"
                      value={adjustDelta}
                      onChange={(e) => {
                        setAdjustDelta(e.target.value);
                        setAdjustError(null);
                      }}
                    />
                  </Field>
                  <Field label="RELATED ITEM (OPTIONAL)">
                    <Select
                      value={adjustItemId}
                      onChange={(e) => setAdjustItemId(e.target.value)}
                    >
                      <option value="">None</option>
                      {data.summaries.map((s) => (
                        <option key={s.item_id} value={s.item_id}>
                          {s.title}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="REASON (MIN 3 CHARACTERS)" required>
                    <Input
                      value={adjustReason}
                      placeholder="Explain why this score adjustment is being recorded..."
                      onChange={(e) => {
                        setAdjustReason(e.target.value);
                        setAdjustError(null);
                      }}
                    />
                  </Field>
                </>
              ) : (
                <div className="admin-confirm-summary">
                  <p>
                    <strong>Member:</strong> {memberNameById.get(adjustMemberId) || adjustMemberId}
                  </p>
                  <p>
                    <strong>Item:</strong>{' '}
                    {adjustItemId ? itemTitleById.get(adjustItemId) || adjustItemId : 'None'}
                  </p>
                  <p>
                    <strong>Points:</strong>{' '}
                    {Number(adjustDelta) > 0 ? `+${Number(adjustDelta)}` : Number(adjustDelta)}
                  </p>
                  <p>
                    <strong>Reason:</strong> {adjustReason.trim()}
                  </p>
                </div>
              )}
              {adjustError && <div className="field-error-msg">{adjustError}</div>}
            </div>
            <div className="modal-foot">
              <Button
                type="button"
                onClick={() => {
                  if (adjustConfirmStep) {
                    setAdjustConfirmStep(false);
                  } else {
                    setAdjustModalOpen(false);
                  }
                }}
              >
                {adjustConfirmStep ? 'BACK' : 'CANCEL'}
              </Button>
              {!adjustConfirmStep ? (
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    const parsed = Number(adjustDelta);
                    const check = validateScoreAdjustmentInput({
                      memberId: adjustMemberId,
                      pointDelta: parsed,
                      reason: adjustReason,
                    });
                    if (!check.valid) {
                      setAdjustError(
                        check.errors.memberId || check.errors.pointDelta || check.errors.reason || 'Invalid input.'
                      );
                      return;
                    }
                    setAdjustError(null);
                    setAdjustConfirmStep(true);
                  }}
                >
                  REVIEW ADJUSTMENT
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  disabled={adminActions?.isSubmitting}
                  onClick={async () => {
                    if (!adminActions) return;
                    const res = await adminActions.onAdjustScore({
                      memberId: adjustMemberId,
                      pointDelta: Number(adjustDelta),
                      reason: adjustReason,
                      itemId: adjustItemId || null,
                      idempotencyKey: adjustIdempotencyKey,
                    });
                    if (!res.ok) {
                      setAdjustError(res.message);
                      return;
                    }
                    setAdjustModalOpen(false);
                    if (setToast) setToast(res.message);
                  }}
                >
                  {adminActions?.isSubmitting ? 'SAVING...' : 'CONFIRM ADJUSTMENT'}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Admin Ledger Reversal Confirmation Modal */}
      {reverseTarget && canUseAdminControls && (
        <div className="modal-backdrop" onClick={() => setReverseTarget(null)}>
          <div className="modal-content lead-popup-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <span className="eyebrow">ADMIN SCORE REVERSAL</span>
                <h3>REVERSE LEDGER ENTRY</h3>
              </div>
            </div>
            <div className="modal-body">
              <div className="admin-confirm-summary">
                <p>
                  <strong>Member:</strong> {memberNameById.get(reverseTarget.member_id) || reverseTarget.member_id}
                </p>
                <p>
                  <strong>Item:</strong>{' '}
                  {reverseTarget.item_id
                    ? itemTitleById.get(reverseTarget.item_id) || reverseTarget.item_id
                    : 'None'}
                </p>
                <p>
                  <strong>Reversal Points:</strong>{' '}
                  {-reverseTarget.point_delta > 0
                    ? `+${-reverseTarget.point_delta}`
                    : -reverseTarget.point_delta}
                </p>
                <p>
                  <strong>Original Reason:</strong> {reverseTarget.reason}
                </p>
              </div>
              <Field label="REVERSAL REASON (MIN 3 CHARACTERS)" required>
                <Input
                  value={reverseReason}
                  placeholder="Explain why this entry is being reversed..."
                  onChange={(e) => {
                    setReverseReason(e.target.value);
                    setReverseError(null);
                  }}
                />
              </Field>
              {reverseError && <div className="field-error-msg">{reverseError}</div>}
            </div>
            <div className="modal-foot">
              <Button type="button" onClick={() => setReverseTarget(null)}>
                CANCEL
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={
                  Boolean(validateAdminReason(reverseReason, 'Reversal reason')) ||
                  adminActions?.isSubmitting
                }
                onClick={async () => {
                  if (!adminActions) return;
                  const res = await adminActions.onReverseEntry({
                    ledgerId: reverseTarget.id,
                    reason: reverseReason,
                  });
                  if (!res.ok) {
                    setReverseError(res.message);
                    return;
                  }
                  setReverseTarget(null);
                  if (setToast) setToast(res.message);
                }}
              >
                {adminActions?.isSubmitting ? 'REVERSING...' : 'CONFIRM REVERSAL'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
