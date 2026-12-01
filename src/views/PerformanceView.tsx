import { useMemo, useState } from 'react';
import { Avatar, Button, Pill, SectionTitle } from '@/components/ui';
import { getTeamMemberAvatar, getUserDesignation } from '@/constants';
import {
  buildHistoricalPerformance,
  classifyItemWorkState,
  computeMemberScorecards,
  computeTeamOverview,
  isDateInPeriod,
  isSummaryInPeriod,
  toKolkataDate,
  type PerformancePeriod,
  type PerformanceViewerAuth,
} from '@/lib/performance';
import type { UsePerformanceDataResult } from '@/hooks/usePerformanceData';

interface PerformanceViewProps {
  data: UsePerformanceDataResult;
  viewerAuth: PerformanceViewerAuth;
  onOpenItem: (itemId: string) => void;
}

const PERIOD_LABELS: Array<{ id: PerformancePeriod; label: string }> = [
  { id: 'all', label: 'ALL TIME' },
  { id: 'this_month', label: 'THIS MONTH' },
  { id: 'last_30_days', label: 'LAST 30 DAYS' },
];

export function PerformanceView({ data, viewerAuth, onOpenItem }: PerformanceViewProps) {
  const [period, setPeriod] = useState<PerformancePeriod>('all');
  const [selectedMemberId, setSelectedMemberId] = useState<string>('ALL');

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
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLedger.map((entry) => {
                      const itemTitle = entry.item_id ? itemTitleById.get(entry.item_id) : null;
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
    </div>
  );
}
