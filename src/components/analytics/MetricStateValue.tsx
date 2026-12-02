import type { MetricResult } from '@/lib/analytics';
import { formatMetricState } from '@/components/analytics/formatMetricState';

interface MetricStateValueProps {
  metric: MetricResult<number>;
  unit?: '%' | 'd' | '';
  signed?: boolean;
  dangerWhenPositive?: boolean;
  showDetail?: boolean;
}

export function MetricStateValue({
  metric,
  unit = '',
  signed = false,
  dangerWhenPositive = false,
  showDetail = true,
}: MetricStateValueProps) {
  const formatted = formatMetricState(metric, { unit, signed });
  const isDanger =
    dangerWhenPositive && metric.status === 'ok' && metric.value !== null && metric.value > 0;

  return (
    <div
      className="g4-metric-wrap"
      title={formatted.detail || undefined}
      aria-label={formatted.detail ? `${formatted.display} — ${formatted.detail}` : formatted.display}
    >
      <div className="g4-metric-top">
        <strong
          className={[
            'g4-metric-val',
            formatted.status !== 'ok' ? 'is-unavailable' : '',
            isDanger ? 'perf-danger' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {formatted.display}
        </strong>
        {formatted.badge && (
          <span className={`g4-state-badge tone-${formatted.tone}`}>{formatted.badge}</span>
        )}
      </div>
      {showDetail && formatted.detail && <small className="g4-metric-detail">{formatted.detail}</small>}
    </div>
  );
}
