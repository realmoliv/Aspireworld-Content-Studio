import { useEffect, useMemo, useState } from 'react';
import { Button, Pill, SectionTitle, Select } from '@/components/ui';
import type { Item, TeamMember } from '@/types';
import { getItemDelayBadge } from '@/lib/accountability';
import { isAwaitingPublicationConfirmation } from '@/lib/publishing';
import { toKolkataDate } from '@/lib/performance';
import {
  resolveEffectiveTeammateId,
  selectMyWorkBuckets,
  selectTeamOverdueOverview,
  selectTeammateWorkload,
  sliceBucketItems,
  type ActivityEventRecord,
} from '@/lib/collaboration';
import type { UseActivityFeedResult } from '@/hooks/useActivityFeed';
import {
  formatChangeFieldLabel,
  type ChangeAcknowledgementRecord,
  type ChangeEventRecord,
  type ChangeServiceResult,
} from '@/lib/changeTracking';

interface MyWorkViewProps {
  items: Item[];
  teamMembers: TeamMember[];
  currentUserId: string | null;
  canApprove: boolean;
  isAdmin?: boolean;
  isReviewer: boolean;
  activityFeed: UseActivityFeedResult;
  onOpenItem: (id: string) => void;
  changeTracking?: {
    unacknowledgedEvents: ChangeEventRecord[];
    acknowledgingId: string | null;
    error?: string | null;
    onAcknowledge: (changeEventId: string) => Promise<ChangeServiceResult<ChangeAcknowledgementRecord>>;
  };
  onToast?: (msg: string) => void;
}

export const EVENT_TYPE_OPTIONS = [
  ['ALL', 'All activity types'],
  ['item_created', 'Item created'],
  ['status_changed', 'Status changed'],
  ['assignee_changed', 'Assigned / reassigned'],
  ['task_overdue', 'Overdue detected'],
  ['comment_added', 'Comment added'],
  ['score_adjusted', 'Score adjusted'],
  ['item_scheduled', 'Item scheduled'],
  ['item_published', 'Item published'],
  ['publishing_failed', 'Publishing failed'],
] as const;

export function MyWorkView({
  items,
  teamMembers,
  currentUserId,
  canApprove,
  isAdmin = false,
  isReviewer,
  activityFeed,
  onOpenItem,
  changeTracking,
  onToast,
}: MyWorkViewProps) {
  const [selectedTeammateId, setSelectedTeammateId] = useState<string>('');

  useEffect(() => {
    setSelectedTeammateId('');
  }, [currentUserId]);

  const effectiveTeammateId = useMemo(
    () => resolveEffectiveTeammateId(selectedTeammateId, teamMembers, currentUserId),
    [selectedTeammateId, teamMembers, currentUserId]
  );

  const buckets = useMemo(
    () => selectMyWorkBuckets(items, { userId: currentUserId, canApprove }),
    [items, currentUserId, canApprove]
  );

  const teammateWorkload = useMemo(
    () => selectTeammateWorkload(items, effectiveTeammateId),
    [items, effectiveTeammateId]
  );

  const teamOverdueOverview = useMemo(
    () => selectTeamOverdueOverview(items, teamMembers, Boolean(isAdmin)),
    [items, teamMembers, isAdmin]
  );

  const entityOptions = useMemo(() => {
    const base = [
      ['ALL', 'All entities'],
      ['item', 'Items'],
      ['comment', 'Comments'],
      ['asset', 'Assets'],
    ];
    if (!isReviewer) {
      base.push(['lead', 'Leads'], ['score', 'Scores'], ['system', 'System']);
    }
    return base;
  }, [isReviewer]);

  const renderItemList = (list: Item[], emptyText: string) => {
    if (list.length === 0) {
      return <p className="perf-muted">{emptyText}</p>;
    }
    const { visible, overflowCount } = sliceBucketItems(list, 12);
    return (
      <div className="g6-list">
        {visible.map((item) => {
          const delayBadge = getItemDelayBadge(item);
          return (
            <button
              key={item.id}
              type="button"
              className="g6-item-row"
              onClick={() => onOpenItem(item.id)}
            >
              <div className="g6-item-main">
                <strong>{item.title}</strong>
                <small className="g4-metric-detail">
                  {item.status} · Post {item.date}
                  {item.dueDate ? ` · Due ${item.dueDate}` : ''}
                </small>
              </div>
              <div className="g6-item-tags">
                <Pill>{item.status.toUpperCase()}</Pill>
                {isAwaitingPublicationConfirmation(item) && <Pill>AWAIT CONFIRM</Pill>}
                {delayBadge && (
                  <span className={`delay-indicator-badge delay-indicator-${delayBadge.toLowerCase()}`}>
                    {delayBadge}
                  </span>
                )}
              </div>
            </button>
          );
        })}
        {overflowCount > 0 && (
          <p className="perf-muted" style={{ marginTop: '4px' }}>
            +{overflowCount} more
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="perf-page">
      <SectionTitle
        eyebrow="COLLABORATION WORKSPACE"
        title="MY WORK & TEAM ACTIVITY"
        action={<Pill>{items.length} TOTAL ITEMS</Pill>}
      />

      {/* G6.5 Unacknowledged Changes */}
      {changeTracking && (changeTracking.unacknowledgedEvents.length > 0 || changeTracking.error) && (
        <section className="perf-section" aria-label="Unacknowledged changes">
          <div className="g4-panel g6-card">
            <div className="g4-panel-head">
              <div>
                <span className="eyebrow">CHANGE TRACKING</span>
                <h3>UNACKNOWLEDGED CHANGES</h3>
              </div>
              <Pill>{changeTracking.unacknowledgedEvents.length}</Pill>
            </div>
            {changeTracking.error && (
              <p className="comment-error-banner" role="alert">
                {changeTracking.error}
              </p>
            )}
            <div className="change-unack-list">
              {changeTracking.unacknowledgedEvents.slice(0, 8).map((ev) => (
                <div key={ev.id} className="change-unack-row">
                  <div className="change-unack-meta">
                    <strong>{formatChangeFieldLabel(ev.field_name)}</strong>
                    <span>{ev.summary}</span>
                  </div>
                  <div className="change-unack-actions">
                    {ev.entity_type === 'item' && (
                      <Button variant="secondary" onClick={() => onOpenItem(ev.entity_id)}>
                        OPEN
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      disabled={changeTracking.acknowledgingId === ev.id}
                      onClick={async () => {
                        const res = await changeTracking.onAcknowledge(ev.id);
                        if (!res.ok) onToast?.(res.error);
                        else onToast?.('Change acknowledged.');
                      }}
                    >
                      {changeTracking.acknowledgingId === ev.id ? 'SAVING...' : 'ACKNOWLEDGE'}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* G6.1 My Work Buckets */}
      <section className="perf-section" aria-label="My Work">
        <div className="g6-grid">
          <div className="g4-panel g6-card">
            <div className="g4-panel-head">
              <div>
                <span className="eyebrow">OPEN ASSIGNMENTS</span>
                <h3>ASSIGNED TO ME</h3>
              </div>
              <Pill>{buckets.assignedToMe.length}</Pill>
            </div>
            {renderItemList(buckets.assignedToMe, 'No open items assigned to you.')}
          </div>

          <div className="g4-panel g6-card">
            <div className="g4-panel-head">
              <div>
                <span className="eyebrow">AUTHORED ITEMS</span>
                <h3>CREATED BY ME</h3>
              </div>
              <Pill>{buckets.createdByMe.length}</Pill>
            </div>
            {renderItemList(buckets.createdByMe, 'No items created by you.')}
          </div>

          <div className="g4-panel g6-card">
            <div className="g4-panel-head">
              <div>
                <span className="eyebrow">G1A / G3 OVERDUE TRACKING</span>
                <h3>OVERDUE</h3>
              </div>
              <Pill>{buckets.overdue.length}</Pill>
            </div>
            {renderItemList(buckets.overdue, 'No overdue items right now.')}
          </div>

          {canApprove && (
            <div className="g4-panel g6-card">
              <div className="g4-panel-head">
                <div>
                  <span className="eyebrow">NON-SELF REVIEW QUEUE</span>
                  <h3>AWAITING MY APPROVAL</h3>
                </div>
                <Pill>{buckets.awaitingApproval.length}</Pill>
              </div>
              {renderItemList(buckets.awaitingApproval, 'No items awaiting your approval.')}
            </div>
          )}
        </div>
      </section>

      {/* G6.1 Admin-Only Team Overdue Overview (separate from personal Overdue bucket) */}
      {isAdmin && teamOverdueOverview && (
        <section className="perf-section" aria-label="Team Overdue Overview">
          <div className="perf-section-head">
            <div>
              <span className="eyebrow">ADMIN STUDIO-WIDE TRACKING</span>
              <h2>TEAM OVERDUE OVERVIEW</h2>
            </div>
            <Pill>{teamOverdueOverview.totalOverdue} TEAM OVERDUE</Pill>
          </div>
          <div className="g4-panel">
            {teamOverdueOverview.byAssignee.length === 0 ? (
              <p className="perf-muted">No overdue items across the team right now.</p>
            ) : (
              <div className="g6-list">
                {teamOverdueOverview.byAssignee.map((group) => (
                  <div key={group.memberId || 'unassigned'} className="g6-feed-row">
                    <strong>{group.name}</strong>
                    <Pill>{group.count} OVERDUE</Pill>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* G6.1 Read-Only Team View (zero scores or ledger data) */}
      <section className="perf-section" aria-label="Team View">
        <div className="perf-section-head">
          <div>
            <span className="eyebrow">READ-ONLY WORKLOAD VIEW</span>
            <h2>TEAM VIEW</h2>
          </div>
          <div className="g6-team-picker">
            <Select
              aria-label="Select teammate"
              value={effectiveTeammateId}
              onChange={(e) => setSelectedTeammateId(e.target.value)}
            >
              {teamMembers.length === 0 ? (
                <option value="">No team members</option>
              ) : (
                teamMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.full_name}
                  </option>
                ))
              )}
            </Select>
          </div>
        </div>

        <div className="g4-panel">
          <div className="g4-panel-head">
            <div>
              <span className="eyebrow">ASSIGNED OPEN WORK</span>
              <h3>{teamMembers.find((m) => m.id === effectiveTeammateId)?.full_name || 'Teammate'}</h3>
            </div>
            <div className="g6-item-tags">
              <Pill>{teammateWorkload.openItems.length} OPEN</Pill>
              <Pill>{teammateWorkload.overdueCount} OVERDUE</Pill>
            </div>
          </div>
          {renderItemList(teammateWorkload.openItems, 'No open items assigned to this teammate.')}
        </div>
      </section>

      {/* G6.1 Team Activity Feed */}
      <section className="perf-section" aria-label="Team Activity Feed">
        <div className="perf-section-head">
          <div>
            <span className="eyebrow">LIVE AUDIT STREAM</span>
            <h2>TEAM ACTIVITY FEED</h2>
          </div>
          <Button variant="secondary" onClick={() => void activityFeed.refresh()}>
            REFRESH
          </Button>
        </div>

        <div className="g4-panel">
          <div className="g6-feed-filters">
            <Select
              aria-label="Filter by member"
              value={activityFeed.filters.actorId}
              onChange={(e) =>
                activityFeed.setFilters((prev) => ({ ...prev, actorId: e.target.value }))
              }
            >
              <option value="ALL">All members</option>
              {teamMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name}
                </option>
              ))}
            </Select>

            <Select
              aria-label="Filter by activity type"
              value={activityFeed.filters.eventType}
              onChange={(e) =>
                activityFeed.setFilters((prev) => ({ ...prev, eventType: e.target.value }))
              }
            >
              {EVENT_TYPE_OPTIONS.map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </Select>

            <Select
              aria-label="Filter by entity type"
              value={activityFeed.filters.entityType}
              onChange={(e) =>
                activityFeed.setFilters((prev) => ({ ...prev, entityType: e.target.value }))
              }
            >
              {entityOptions.map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </Select>
          </div>

          {activityFeed.status === 'loading' ? (
            <p className="perf-muted">Loading team activity...</p>
          ) : activityFeed.status === 'schema_missing' ||
            activityFeed.status === 'permission_denied' ||
            activityFeed.status === 'network' ? (
            <p className="perf-muted">{activityFeed.errorMessage || 'Activity feed unavailable.'}</p>
          ) : activityFeed.events.length === 0 ? (
            <p className="perf-muted">No matching activity events found.</p>
          ) : (
            <div className="g6-list">
              {activityFeed.events.map((ev: ActivityEventRecord) => (
                <div key={ev.id} className="g6-feed-row">
                  <div>
                    <strong>{ev.summary}</strong>
                    <small className="g4-metric-detail">
                      {ev.actor_name} · {toKolkataDate(ev.created_at) || ev.created_at.slice(0, 10)}
                    </small>
                  </div>
                  <Pill>{ev.entity_type.toUpperCase()}</Pill>
                </div>
              ))}
            </div>
          )}

          {activityFeed.status === 'ok' && activityFeed.errorMessage && (
            <p className="perf-muted" role="status" style={{ marginTop: '10px' }}>
              {activityFeed.errorMessage}
            </p>
          )}

          {activityFeed.hasMore && (
            <div style={{ marginTop: '12px' }}>
              <Button
                variant="secondary"
                disabled={activityFeed.isLoadingMore}
                onClick={() => void activityFeed.loadMore()}
              >
                {activityFeed.isLoadingMore ? 'Loading...' : 'Load more'}
              </Button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
