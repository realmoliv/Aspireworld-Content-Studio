import type { AnalyticsTrendBucket } from '@/lib/analytics';

interface TrendSvgChartProps {
  buckets: AnalyticsTrendBucket[];
  variant: 'volume' | 'ontime_rate';
  ariaLabel: string;
}

export function TrendSvgChart({ buckets, variant, ariaLabel }: TrendSvgChartProps) {
  if (buckets.length === 0) {
    return <p className="perf-muted">No items fall within the selected reporting range.</p>;
  }

  const slotW = 72;
  const svgW = Math.max(320, buckets.length * slotW);
  const baseLineY = 130;
  const chartH = 108;

  const maxCount =
    variant === 'volume'
      ? Math.max(1, ...buckets.map((b) => Math.max(b.createdCount, b.completedCount)))
      : 100;

  return (
    <div className="g4-svg-wrap">
      <svg
        viewBox={`0 0 ${svgW} 172`}
        className="g4-svg-chart"
        style={{ minWidth: `${Math.min(svgW, 560)}px` }}
        role="img"
        aria-label={ariaLabel}
      >
        {variant === 'volume'
          ? buckets.map((b, idx) => {
              const step = svgW / buckets.length;
              const cx = idx * step + step / 2;
              const barW = 14;
              const hCreated = b.createdCount > 0 ? Math.max(3, Math.round((b.createdCount / maxCount) * chartH)) : 0;
              const hCompleted =
                b.completedCount > 0 ? Math.max(3, Math.round((b.completedCount / maxCount) * chartH)) : 0;

              return (
                <g key={b.bucketKey}>
                  <rect
                    x={cx - barW - 2}
                    y={baseLineY - hCreated}
                    width={barW}
                    height={hCreated}
                    className="g4-bar-created"
                  >
                    <title>{`${b.label}: ${b.createdCount} created`}</title>
                  </rect>
                  <rect
                    x={cx + 2}
                    y={baseLineY - hCompleted}
                    width={barW}
                    height={hCompleted}
                    className="g4-bar-completed"
                  >
                    <title>{`${b.label}: ${b.completedCount} completed`}</title>
                  </rect>
                  <text
                    x={cx - barW / 2 - 2}
                    y={Math.max(12, baseLineY - hCreated - 5)}
                    textAnchor="middle"
                    className="g4-svg-val"
                  >
                    {b.createdCount}
                  </text>
                  <text
                    x={cx + barW / 2 + 2}
                    y={Math.max(12, baseLineY - hCompleted - 5)}
                    textAnchor="middle"
                    className="g4-svg-val"
                  >
                    {b.completedCount}
                  </text>
                  <text x={cx} y={150} textAnchor="middle" className="g4-svg-label">
                    {b.bucketKey}
                  </text>
                </g>
              );
            })
          : buckets.map((b, idx) => {
              const step = svgW / buckets.length;
              const cx = idx * step + step / 2;
              const rate = b.originalOnTimeRatePct;
              const isOk = rate.status === 'ok' && rate.value !== null;
              const pct = isOk ? rate.value! : 0;
              const barH = isOk ? Math.max(3, Math.round((pct / 100) * chartH)) : 0;

              return (
                <g key={b.bucketKey}>
                  <rect
                    x={cx - 12}
                    y={baseLineY - barH}
                    width={24}
                    height={barH}
                    className={isOk && pct < 70 ? 'g4-bar-warn' : 'g4-bar-completed'}
                  >
                    <title>
                      {isOk
                        ? `${b.label}: ${pct}% on-time (${b.onTimeCount}/${b.onTimeCount + b.lateCompletedCount})`
                        : `${b.label}: ${rate.reason ?? 'N/A'}`}
                    </title>
                  </rect>
                  <text
                    x={cx}
                    y={Math.max(12, baseLineY - barH - 5)}
                    textAnchor="middle"
                    className="g4-svg-val"
                  >
                    {isOk ? `${pct}%` : 'N/A'}
                  </text>
                  <text x={cx} y={150} textAnchor="middle" className="g4-svg-label">
                    {b.bucketKey}
                  </text>
                </g>
              );
            })}
        <line x1="0" y1={baseLineY} x2={svgW} y2={baseLineY} className="g4-svg-axis" />
      </svg>
    </div>
  );
}
