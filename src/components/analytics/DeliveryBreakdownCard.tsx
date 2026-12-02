import type { DeliveryMetrics } from '@/lib/analytics';
import { MetricStateValue } from '@/components/analytics/MetricStateValue';
import { Pill } from '@/components/ui';

interface DeliveryBreakdownCardProps {
  delivery: DeliveryMetrics;
}

export function DeliveryBreakdownCard({ delivery }: DeliveryBreakdownCardProps) {
  const { originalDeadline, revisedDeadline, activeOverdue, excused } = delivery;

  return (
    <div className="g4-panel">
      <div className="g4-panel-head">
        <div>
          <span className="eyebrow">SEPARATE COMPLETED VS ACTIVE DENOMINATORS</span>
          <h3>DELIVERY &amp; DEADLINE BREAKDOWN</h3>
        </div>
        <Pill>{delivery.cancelledCount} CANCELLED EXCLUDED</Pill>
      </div>

      <div className="g4-subgrid">
        <div className="g4-subcard">
          <span className="eyebrow">ORIGINAL DEADLINE — ON-TIME RATE</span>
          <MetricStateValue metric={originalDeadline.onTimeRatePct} unit="%" />
          <small className="g4-metric-detail">
            {originalDeadline.onTimeCount} on-time · {originalDeadline.lateCompletedCount} late (completed only)
          </small>
        </div>

        <div className="g4-subcard">
          <span className="eyebrow">ORIGINAL DEADLINE — LATE RATE</span>
          <MetricStateValue metric={originalDeadline.lateCompletionRatePct} unit="%" />
          <small className="g4-metric-detail">
            Avg delay: {originalDeadline.averageDelayDays.status === 'ok' ? `${originalDeadline.averageDelayDays.value}d` : 'N/A'}
          </small>
        </div>

        <div className="g4-subcard">
          <span className="eyebrow">REVISED DEADLINE — ON-TIME RATE</span>
          <MetricStateValue metric={revisedDeadline.onTimeVsRevisedRatePct} unit="%" />
          <small className="g4-metric-detail">
            {revisedDeadline.completedOnRevisedCount} on-time · {revisedDeadline.completedAfterRevisedCount} late ({revisedDeadline.revisedItemCount} revised)
          </small>
        </div>

        <div className="g4-subcard">
          <span className="eyebrow">ACTIVE OVERDUE RATE (CURRENT)</span>
          <MetricStateValue metric={activeOverdue.overdueRatePct} unit="%" />
          <small className="g4-metric-detail">
            {activeOverdue.overdueCount.status === 'ok' ? activeOverdue.overdueCount.value : 'Unavailable'} overdue / {activeOverdue.eligibleActiveWithDeadlineCount} active w/ deadline
          </small>
        </div>
      </div>

      <p className="g4-disclosure">
        <strong>Excused &amp; limitations:</strong> {excused.excusedItemCount} excused item(s) ({excused.excusedCompletedCount} completed, {excused.excusedActiveOverdueCount} active overdue) remain counted against original deadlines and are tracked separately.{' '}
        {originalDeadline.missingOriginalDeadlineCount > 0 &&
          `${originalDeadline.missingOriginalDeadlineCount} completed item(s) lacked original_due_date. `}
        {originalDeadline.missingCompletionTimestampCount > 0 &&
          `${originalDeadline.missingCompletionTimestampCount} completed item(s) lacked completed_at. `}
        {revisedDeadline.preOverdueLimitationDisclosed &&
          'Pre-overdue deadline edits are not historically logged.'}
      </p>
    </div>
  );
}
