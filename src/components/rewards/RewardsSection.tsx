import { useMemo, useState } from 'react';
import { Button, Pill } from '@/components/ui';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { toKolkataDate, type PerformanceViewerAuth } from '@/lib/performance';
import {
  buildMemberAccountSummaries,
  classifyRewardLedgerEntry,
  extractRewardHistory,
  formatRecentWeeklyStreaks,
  getLatestMemberWeeklyStreak,
  summarizeRewardBreakdown,
  type RewardRuleLikeRow,
} from '@/lib/rewards';
import type { UsePerformanceDataResult } from '@/hooks/usePerformanceData';

interface RewardsSectionProps {
  data: UsePerformanceDataResult;
  viewerAuth: PerformanceViewerAuth;
  selectedMemberId: string;
  setToast?: (msg: string) => void;
}

export function RewardsSection({ data, viewerAuth, selectedMemberId, setToast }: RewardsSectionProps) {
  const [savingRuleId, setSavingRuleId] = useState<string | null>(null);
  const [localDemoRules, setLocalDemoRules] = useState<Record<string, Partial<RewardRuleLikeRow>>>({});

  const effectiveRules = useMemo(
    () =>
      data.rewardRules.map((r) =>
        localDemoRules[r.id] ? { ...r, ...localDemoRules[r.id] } : r
      ),
    [data.rewardRules, localDemoRules]
  );

  const memberSummaries = useMemo(
    () => buildMemberAccountSummaries(data.members, data.ledgerEntries, viewerAuth),
    [data.members, data.ledgerEntries, viewerAuth]
  );

  const visibleSummaries = useMemo(
    () =>
      selectedMemberId === 'ALL'
        ? memberSummaries
        : memberSummaries.filter((m) => m.memberId === selectedMemberId),
    [memberSummaries, selectedMemberId]
  );

  const rewardHistory = useMemo(() => {
    const allRewards = extractRewardHistory(data.ledgerEntries);
    if (selectedMemberId === 'ALL') return allRewards.slice(0, 10);
    return allRewards.filter((r) => r.member_id === selectedMemberId).slice(0, 10);
  }, [data.ledgerEntries, selectedMemberId]);

  // Reviewers see no personal scores, reward totals, or reward history.
  if (viewerAuth.isReviewer) {
    return null;
  }

  const canManageRules = viewerAuth.isAdmin || viewerAuth.isDemoMode;
  const memberNameById = new Map(data.members.map((m) => [m.id, m.full_name]));
  const badgeDefById = new Map(data.badgeDefinitions.map((b) => [b.id, b]));

  const toggleRule = async (rule: RewardRuleLikeRow) => {
    if (!canManageRules || savingRuleId) return;
    if (!isSupabaseConfigured || data.isDemoData) {
      setLocalDemoRules((prev) => ({
        ...prev,
        [rule.id]: { is_active: !rule.is_active },
      }));
      if (setToast) setToast(`DEMO — ${rule.title} ${!rule.is_active ? 'activated' : 'paused'} locally`);
      return;
    }

    setSavingRuleId(rule.id);
    try {
      const { error } = await supabase
        .from('reward_rules')
        .update({ is_active: !rule.is_active })
        .eq('id', rule.id);
      if (error) {
        if (setToast) setToast(error.message || 'Unable to update reward rule.');
        return;
      }
      if (setToast) setToast(`${rule.title} ${!rule.is_active ? 'activated' : 'paused'}.`);
      await data.refresh();
    } finally {
      setSavingRuleId(null);
    }
  };

  return (
    <section className="perf-section g5-rewards" aria-label="G5 Rewards and Accountability">
      <div className="perf-section-head">
        <div>
          <span className="eyebrow">G5 REWARDS &amp; APPROVAL LEDGER</span>
          <h2>REWARDS VS PENALTIES</h2>
          <small className="g4-metric-detail">
            On-time reward bonuses (+2 pts) are judged at review submission time in Asia/Kolkata (IST), separate from G4 delivery metrics. Weekly consistency streaks run Monday–Sunday (IST).
          </small>
        </div>
        <Pill>{effectiveRules.filter((r) => r.is_active).length} ACTIVE RULES</Pill>
      </div>

      <div className="g5-grid">
        {visibleSummaries.map((m) => (
          <div key={m.memberId} className="g4-panel g5-member-card">
            <div className="g4-panel-head">
              <div>
                <span className="eyebrow">
                  {m.visibility === 'visible' ? 'SEPARATE REWARD & PENALTY TOTALS' : 'PRIVATE'}
                </span>
                <h3>{m.fullName}</h3>
              </div>
              {m.visibility === 'visible' && <Pill>{m.netPoints} NET PTS</Pill>}
            </div>

            {m.visibility === 'visible' ? (() => {
              const streak = getLatestMemberWeeklyStreak(data.weeklyStreaks, m.memberId);
              const recentStreaks = formatRecentWeeklyStreaks(data.weeklyStreaks, m.memberId, 4);
              const breakdown = summarizeRewardBreakdown(data.ledgerEntries, m.memberId);
              const activeBadges = data.memberBadges.filter((b) => b.member_id === m.memberId);
              return (
                <div className="g5-rules-list">
                  <div className="g5-rule-row">
                    <span>Rewards ({m.rewardCount})</span>
                    <strong>+{m.rewardPoints} pts</strong>
                  </div>
                  <div className="g5-rule-row">
                    <span>Base Allocation (Creator / Assignee / Solo)</span>
                    <strong>
                      +{breakdown.creatorPoints} / +{breakdown.assigneePoints} / +{breakdown.soloPoints}
                    </strong>
                  </div>
                  <div className="g5-rule-row">
                    <span>On-Time Bonuses</span>
                    <strong>+{breakdown.ontimeBonusPoints} pts</strong>
                  </div>
                  <div className="g5-rule-row">
                    <span>Penalties ({m.penaltyCount})</span>
                    <strong>{m.penaltyPoints} pts</strong>
                  </div>
                  <div className="g5-rule-row">
                    <span>Reversals &amp; Adjustments</span>
                    <strong>{m.reversalPoints + m.adjustmentPoints} pts</strong>
                  </div>
                  <div className="g5-rule-row">
                    <span>Weekly IST Streak</span>
                    <strong>
                      {streak.currentStreak} wk{streak.currentStreak === 1 ? '' : 's'}
                      {streak.latestOutcome ? ` (${streak.latestOutcome})` : ''}
                    </strong>
                  </div>
                  {recentStreaks.length > 0 && (
                    <div className="g5-badges" aria-label="Recent weekly IST streak outcomes">
                      {recentStreaks.map((w) => (
                        <span
                          key={w.weekStartIst}
                          className={`g5-streak-pill g5-streak-${w.outcome}`}
                          title={`${w.weekStartIst} · ${w.outcome}${w.isFinalized ? ' (finalized)' : ' (in progress)'}`}
                        >
                          {w.weekStartIst.slice(5)} · {w.outcome.toUpperCase()} ({w.streakCount})
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="g5-badges">
                    {activeBadges.length === 0 ? (
                      <span className="perf-muted">No active badges yet.</span>
                    ) : (
                      activeBadges.map((b) => {
                        const def = badgeDefById.get(b.badge_id);
                        const awardedIst = toKolkataDate(b.awarded_at) || b.awarded_at.slice(0, 10);
                        return (
                          <span key={b.id} className="g5-badge-pill" title={def?.description || b.period_key}>
                            {def?.title || b.period_key} · {awardedIst}
                          </span>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })() : (
              <p className="perf-muted">Reward and penalty details are private to this member.</p>
            )}
          </div>
        ))}
      </div>

      <div className="g4-charts-grid" style={{ marginTop: '14px' }}>
        <div className="g4-panel">
          <div className="g4-panel-head">
            <div>
              <span className="eyebrow">LOCKED AMOUNTS · ADMIN ACTIVATION AUDITED</span>
              <h3>REWARD RULES</h3>
            </div>
          </div>
          {effectiveRules.length === 0 ? (
            <p className="perf-muted">Reward rules unavailable until G5.1 migration is applied.</p>
          ) : (
            <div className="g5-rules-list">
              {effectiveRules.map((rule) => (
                <div key={rule.id} className="g5-rule-row">
                  <div>
                    <strong>
                      {rule.title} (+{rule.point_delta} pts)
                    </strong>
                    <small className="g4-metric-detail">{rule.description}</small>
                  </div>
                  {canManageRules ? (
                    <Button
                      variant="secondary"
                      disabled={savingRuleId === rule.id}
                      onClick={() => void toggleRule(rule)}
                    >
                      {rule.is_active ? 'ACTIVE' : 'INACTIVE'}
                    </Button>
                  ) : (
                    <Pill>{rule.is_active ? 'ACTIVE' : 'INACTIVE'}</Pill>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="g4-panel">
          <div className="g4-panel-head">
            <div>
              <span className="eyebrow">RECENT LEDGER REWARDS</span>
              <h3>REWARD HISTORY</h3>
            </div>
            <Pill>{rewardHistory.length} ENTRIES</Pill>
          </div>
          {rewardHistory.length === 0 ? (
            <p className="perf-muted">No positive reward entries recorded yet.</p>
          ) : (
            <div className="g5-rules-list">
              {rewardHistory.map((entry) => {
                const classified = classifyRewardLedgerEntry(entry);
                return (
                  <div key={entry.id} className="g5-rule-row">
                    <div>
                      <strong>
                        {memberNameById.get(entry.member_id) || 'Team Member'} · +{entry.point_delta} pts
                      </strong>
                      <small className="g4-metric-detail">
                        {entry.reason} ({toKolkataDate(entry.created_at) || entry.created_at.slice(0, 10)})
                      </small>
                    </div>
                    <Pill>{classified.label.toUpperCase()}</Pill>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
