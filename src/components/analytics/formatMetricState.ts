import type { MetricResult, MetricStatus } from '../../lib/analytics.ts';

export interface FormattedMetricDisplay {
  status: MetricStatus;
  display: string;
  badge: string | null;
  tone: 'ok' | 'muted' | 'warn' | 'danger';
  detail: string | null;
}

/**
 * Map a G4.1 MetricResult<T> into a strict UI display model.
 * Never coerces null / unavailable states into "0".
 */
export function formatMetricState(
  metric: MetricResult<number>,
  options: { unit?: '%' | 'd' | ''; signed?: boolean } = {}
): FormattedMetricDisplay {
  const unit = options.unit ?? '';
  const signed = options.signed ?? false;

  if (metric.status === 'ok' && metric.value !== null) {
    const prefix = signed && metric.value > 0 ? '+' : '';
    const display = `${prefix}${metric.value}${unit}`;
    const parts: string[] = [];
    if (metric.denominator !== undefined) {
      parts.push(`n=${metric.denominator}`);
    }
    if (metric.excludedCount !== undefined && metric.excludedCount > 0) {
      parts.push(`${metric.excludedCount} excluded`);
    }
    return {
      status: 'ok',
      display,
      badge: null,
      tone: 'ok',
      detail: parts.length > 0 ? parts.join(' · ') : null,
    };
  }

  if (metric.status === 'na_zero_denominator') {
    return {
      status: metric.status,
      display: 'N/A',
      badge: 'ZERO DENOM',
      tone: 'muted',
      detail: metric.reason ?? 'No eligible items in denominator.',
    };
  }

  if (metric.status === 'partial_data') {
    return {
      status: metric.status,
      display: 'Unavailable',
      badge: 'PARTIAL',
      tone: 'warn',
      detail: metric.reason ?? 'Incomplete accountability schema coverage.',
    };
  }

  if (metric.status === 'unavailable_historical') {
    return {
      status: metric.status,
      display: 'Unavailable',
      badge: 'NO HISTORY',
      tone: 'muted',
      detail: metric.reason ?? 'Historical snapshots are not retained.',
    };
  }

  return {
    status: metric.status,
    display: 'Unavailable',
    badge: 'MISSING DATA',
    tone: 'warn',
    detail: metric.reason ?? 'Required source data is missing.',
  };
}

/** Collect unique non-OK badge/reason pairs so compact tables can display explanations without hover. */
export function collectNonOkMetricNotes(
  metrics: Array<MetricResult<number>>
): Array<{ badge: string; detail: string }> {
  const seen = new Map<string, string>();
  for (const m of metrics) {
    if (m.status === 'ok') continue;
    const formatted = formatMetricState(m);
    if (formatted.badge && formatted.detail && !seen.has(formatted.badge)) {
      seen.set(formatted.badge, formatted.detail);
    }
  }
  return Array.from(seen.entries()).map(([badge, detail]) => ({ badge, detail }));
}
