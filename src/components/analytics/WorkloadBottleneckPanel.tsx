import { Avatar, Pill } from '@/components/ui';
import { MetricStateValue } from '@/components/analytics/MetricStateValue';
import { collectNonOkMetricNotes } from '@/components/analytics/formatMetricState';
import { getTeamMemberAvatar, getUserDesignation } from '@/constants';
import type { MetricResult, WorkloadAnalyticsResult } from '@/lib/analytics';
import type { MemberLikeRow } from '@/lib/performance';

interface WorkloadBottleneckPanelProps {
  workload: WorkloadAnalyticsResult;
  members: MemberLikeRow[];
  carriedForwardBacklog: MetricResult<number>;
}

export function WorkloadBottleneckPanel({
  workload,
  members,
  carriedForwardBacklog,
}: WorkloadBottleneckPanelProps) {
  const workloadNotes = collectNonOkMetricNotes([
    carriedForwardBacklog,
    ...workload.memberRows.flatMap((r) => [r.activeSharePct, r.overdueCount, r.onTimeRatePct]),
  ]);

  return (
    <div className="g4-charts-grid">
      <div className="g4-panel">
        <div className="g4-panel-head">
          <div>
            <span className="eyebrow">CURRENT SNAPSHOT ONLY (NOT FILTERED BY PERIOD)</span>
            <h3>INDIVIDUAL WORKLOAD DISTRIBUTION</h3>
          </div>
          <Pill>{workload.teamActiveTotal} ACTIVE</Pill>
        </div>

        <div className="perf-table-wrap">
          <table className="perf-table">
            <thead>
              <tr>
                <th>MEMBER</th>
                <th>ACTIVE SHARE</th>
                <th>PENDING</th>
                <th>OVERDUE</th>
                <th>ON-TIME (ALL-TIME)</th>
                <th>ALL-TIME COMPLETED (CURRENT OWNER)</th>
              </tr>
            </thead>
            <tbody>
              {workload.memberRows.map((row) => {
                const av = getTeamMemberAvatar(row.memberId, members);
                return (
                  <tr key={row.memberId}>
                    <td>
                      <div className="g4-member-cell">
                        {row.memberId !== '__unassigned__' && (
                          <Avatar
                            src={row.avatarUrl || av.avatarUrl}
                            initials={row.avatarInitials}
                            name={row.fullName}
                          />
                        )}
                        <div>
                          <strong>{row.fullName}</strong>
                          <small className="g4-sub">
                            {row.memberId === '__unassigned__'
                              ? 'Needs owner'
                              : getUserDesignation(row.fullName, row.role)}
                          </small>
                        </div>
                      </div>
                    </td>
                    <td>
                      {row.activeSharePct.status === 'ok' ? (
                        <div className="g4-share-cell">
                          <div className="perf-rate-bar">
                            <span style={{ width: `${row.activeSharePct.value ?? 0}%` }} />
                          </div>
                          <span>{row.activeSharePct.value}%</span>
                        </div>
                      ) : (
                        <MetricStateValue metric={row.activeSharePct} unit="%" showDetail={false} />
                      )}
                    </td>
                    <td>{row.pendingCount}</td>
                    <td>
                      <MetricStateValue metric={row.overdueCount} dangerWhenPositive showDetail={false} />
                    </td>
                    <td>
                      <MetricStateValue metric={row.onTimeRatePct} unit="%" showDetail={false} />
                    </td>
                    <td>{row.completedCount}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {workloadNotes.length > 0 && (
          <div className="g4-disclosure" role="note" aria-label="Workload metric state explanations">
            {workloadNotes.map((n) => (
              <div key={n.badge}>
                <strong>{n.badge}:</strong> {n.detail}
              </div>
            ))}
          </div>
        )}

        <p className="g4-disclosure">
          <strong>Historical workload:</strong>{' '}
          {workload.historicalWorkload.reason ?? 'Unavailable without assignment history.'}
        </p>
      </div>

      <div className="g4-panel">
        <div className="g4-panel-head">
          <div>
            <span className="eyebrow">CURRENT SNAPSHOT ONLY</span>
            <h3>TEAM BOTTLENECKS BY STAGE</h3>
          </div>
          <div className="g4-subcard" style={{ padding: '4px 8px' }}>
            <span className="eyebrow">CARRIED FORWARD</span>
            <MetricStateValue metric={carriedForwardBacklog} showDetail={false} />
          </div>
        </div>

        {workload.bottlenecksByStatus.length === 0 ? (
          <p className="perf-muted">No active open items across pipeline stages.</p>
        ) : (
          <div className="g4-bottlenecks">
            {workload.bottlenecksByStatus.map((b) => (
              <div key={b.status} className="g4-bottleneck-row">
                <div className="g4-bottleneck-meta">
                  <strong>{b.status}</strong>
                  <span>
                    {b.activeCount} active (
                    {b.sharePct.status === 'ok' ? `${b.sharePct.value}%` : 'N/A'})
                    {b.overdueCount.status === 'ok' && (b.overdueCount.value ?? 0) > 0
                      ? ` · ${b.overdueCount.value} overdue`
                      : b.overdueCount.status === 'partial_data'
                        ? ' · overdue partial'
                        : ''}
                  </span>
                </div>
                <div className="perf-rate-bar">
                  <span style={{ width: `${b.sharePct.status === 'ok' ? b.sharePct.value ?? 0 : 0}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
