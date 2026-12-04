import type {
  LedgerEntryLikeRow,
  MemberLikeRow,
  PerformanceViewerAuth,
} from './performance.ts';
import { getReversedLedgerIds, toKolkataDate } from './performance.ts';
import { isStrictCalendarIso } from './analytics.ts';

export type ItemSize = 'small' | 'medium' | 'large';

export const ITEM_SIZE_OPTIONS: ReadonlyArray<{ value: ItemSize; label: string; pool: number }> = [
  { value: 'small', label: 'Small (3 pts pool)', pool: 3 },
  { value: 'medium', label: 'Medium (5 pts pool)', pool: 5 },
  { value: 'large', label: 'Large (8 pts pool)', pool: 8 },
] as const;

export const BASE_REWARD_POOLS: Record<ItemSize, number> = {
  small: 3,
  medium: 5,
  large: 8,
};

export const ONTIME_BONUS_POOL = 2;

export interface RewardRuleLikeRow {
  id: string;
  rule_key: 'base_small' | 'base_medium' | 'base_large' | 'ontime_bonus' | string;
  title: string;
  point_delta: number;
  description: string;
  is_active: boolean;
}

export interface BadgeDefinitionLikeRow {
  id: string;
  badge_key: 'first_on_time' | 'streak_5' | string;
  title: string;
  description: string;
  is_repeatable: boolean;
  is_active: boolean;
}

export interface MemberBadgeLikeRow {
  id: string;
  member_id: string;
  badge_id: string;
  period_key: string;
  item_id: string | null;
  awarded_at: string;
}

export interface MemberWeeklyStreakLikeRow {
  member_id: string;
  week_start_ist: string;
  outcome: 'qualify' | 'pause' | 'break' | 'pending' | string;
  streak_count: number;
  is_finalized: boolean;
  evaluation_version: number;
  evaluated_at: string;
}

export interface WeeklyStreakSummary {
  currentStreak: number;
  latestWeekIst: string | null;
  latestOutcome: string | null;
  isFinalized: boolean;
}

export interface RewardSplitResult {
  pool: number;
  isSolo: boolean;
  creatorPoints: number;
  assigneePoints: number;
  soloPoints: number;
}

export interface ApprovalRewardPreview {
  base: RewardSplitResult;
  ontime: RewardSplitResult;
  totalPool: number;
}

export interface MemberAccountSummary {
  memberId: string;
  fullName: string;
  visibility: 'visible' | 'private' | 'hidden';
  rewardPoints: number;
  penaltyPoints: number;
  reversalPoints: number;
  adjustmentPoints: number;
  netPoints: number;
  rewardCount: number;
  penaltyCount: number;
}

/**
 * Splits a reward pool 50/50 between creator (floor) and assignee (remainder).
 * When creator and assignee are identical, pays the full pool once as solo.
 */
export function splitRewardPool(
  pool: number,
  createdBy: string,
  assigneeId: string
): RewardSplitResult {
  const safePool = Math.max(0, Math.floor(pool));
  if (createdBy === assigneeId) {
    return {
      pool: safePool,
      isSolo: true,
      creatorPoints: 0,
      assigneePoints: 0,
      soloPoints: safePool,
    };
  }
  const creatorPoints = Math.floor(safePool * 0.5);
  const assigneePoints = safePool - creatorPoints;
  return {
    pool: safePool,
    isSolo: false,
    creatorPoints,
    assigneePoints,
    soloPoints: 0,
  };
}

/**
 * Computes G5.2 reward breakdown for a first-time item approval.
 * Late items still earn the full base pool; on-time bonus (+2) is separate.
 */
export function computeApprovalRewardAllocation(
  size: ItemSize,
  isOnTime: boolean,
  createdBy: string,
  assigneeId: string
): ApprovalRewardPreview {
  const basePool = BASE_REWARD_POOLS[size];
  const ontimePool = isOnTime ? ONTIME_BONUS_POOL : 0;
  return {
    base: splitRewardPool(basePool, createdBy, assigneeId),
    ontime: splitRewardPool(ontimePool, createdBy, assigneeId),
    totalPool: basePool + ontimePool,
  };
}

/**
 * Judges G5 on-time reward eligibility at submission time in Asia/Kolkata (IST),
 * independent of G4 delivery analytics (which compare completed_at vs original_due_date UTC).
 */
export function isSubmissionOnTimeIst(
  submittedForReviewAt?: string | null,
  dueDate?: string | null
): boolean {
  if (!submittedForReviewAt || !isStrictCalendarIso(dueDate)) return false;
  const submittedIst = toKolkataDate(submittedForReviewAt);
  if (!submittedIst) return false;
  return submittedIst <= dueDate!.trim();
}

export interface ClassifiedRewardEntry {
  rewardKind: 'base' | 'ontime' | 'other';
  recipientRole: 'creator' | 'assignee' | 'solo' | 'other';
  label: string;
}

export interface MemberRewardBreakdown {
  creatorPoints: number;
  assigneePoints: number;
  soloPoints: number;
  ontimeBonusPoints: number;
}

export interface FormattedWeeklyStreakItem {
  weekStartIst: string;
  outcome: 'qualify' | 'pause' | 'break' | 'pending' | string;
  streakCount: number;
  isFinalized: boolean;
}

export function classifyRewardLedgerEntry(entry: {
  entry_type?: string | null;
  event_id?: string | null;
}): ClassifiedRewardEntry {
  const id = entry.event_id || '';
  const rewardKind: ClassifiedRewardEntry['rewardKind'] = id.startsWith('reward:base:')
    ? 'base'
    : id.startsWith('reward:ontime:')
      ? 'ontime'
      : 'other';

  const recipientRole: ClassifiedRewardEntry['recipientRole'] = id.endsWith(':creator')
    ? 'creator'
    : id.endsWith(':assignee')
      ? 'assignee'
      : id.endsWith(':solo')
        ? 'solo'
        : 'other';

  const roleText =
    recipientRole === 'creator'
      ? 'Creator Share'
      : recipientRole === 'assignee'
        ? 'Assignee Share'
        : recipientRole === 'solo'
          ? 'Solo'
          : 'Reward';

  const label = rewardKind === 'ontime' ? `${roleText} · On-Time` : roleText;
  return { rewardKind, recipientRole, label };
}

export function summarizeRewardBreakdown(
  ledgerEntries: LedgerEntryLikeRow[],
  memberId: string
): MemberRewardBreakdown {
  const reversedIds = getReversedLedgerIds(ledgerEntries);
  let creatorPoints = 0;
  let assigneePoints = 0;
  let soloPoints = 0;
  let ontimeBonusPoints = 0;

  for (const entry of ledgerEntries) {
    if (entry.member_id !== memberId || entry.entry_type !== 'reward') continue;
    if (reversedIds.has(entry.id)) continue;
    const classified = classifyRewardLedgerEntry(entry);
    if (classified.rewardKind === 'base') {
      if (classified.recipientRole === 'creator') creatorPoints += entry.point_delta;
      else if (classified.recipientRole === 'assignee') assigneePoints += entry.point_delta;
      else if (classified.recipientRole === 'solo') soloPoints += entry.point_delta;
    } else if (classified.rewardKind === 'ontime') {
      ontimeBonusPoints += entry.point_delta;
    }
  }

  return { creatorPoints, assigneePoints, soloPoints, ontimeBonusPoints };
}

export function formatRecentWeeklyStreaks(
  streaks: MemberWeeklyStreakLikeRow[],
  memberId: string,
  limit = 4
): FormattedWeeklyStreakItem[] {
  return streaks
    .filter((s) => s.member_id === memberId)
    .sort((a, b) => b.week_start_ist.localeCompare(a.week_start_ist))
    .slice(0, Math.max(1, limit))
    .map((s) => ({
      weekStartIst: s.week_start_ist,
      outcome: s.outcome,
      streakCount: Number(s.streak_count || 0),
      isFinalized: Boolean(s.is_finalized),
    }));
}

export function isCompletionRewardLedgerEntry(entry: { entry_type?: string | null; event_id?: string | null }): boolean {
  if (entry.entry_type !== 'reward' || !entry.event_id) return false;
  return (
    entry.event_id.startsWith('reward:base:') &&
    (entry.event_id.endsWith(':assignee') || entry.event_id.endsWith(':solo'))
  );
}

export function getLatestMemberWeeklyStreak(
  streaks: MemberWeeklyStreakLikeRow[],
  memberId: string
): WeeklyStreakSummary {
  const rows = streaks
    .filter((s) => s.member_id === memberId)
    .sort((a, b) => b.week_start_ist.localeCompare(a.week_start_ist));

  if (rows.length === 0) {
    return {
      currentStreak: 0,
      latestWeekIst: null,
      latestOutcome: null,
      isFinalized: false,
    };
  }

  const latest = rows[0];
  return {
    currentStreak: Number(latest.streak_count || 0),
    latestWeekIst: latest.week_start_ist,
    latestOutcome: latest.outcome,
    isFinalized: Boolean(latest.is_finalized),
  };
}

export function extractRewardHistory(ledgerEntries: LedgerEntryLikeRow[]): LedgerEntryLikeRow[] {
  return ledgerEntries
    .filter((entry) => entry.entry_type === 'reward')
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
}

export function buildMemberAccountSummaries(
  members: MemberLikeRow[],
  ledgerEntries: LedgerEntryLikeRow[],
  viewerAuth: PerformanceViewerAuth
): MemberAccountSummary[] {
  if (viewerAuth.isReviewer) return [];

  return members
    .filter((m) => m.is_active !== false && m.role !== 'reviewer')
    .map((member) => {
      const canView =
        viewerAuth.isAdmin ||
        viewerAuth.isDemoMode ||
        (viewerAuth.isEditor && viewerAuth.userId === member.id);

      if (!canView) {
        return {
          memberId: member.id,
          fullName: member.full_name,
          visibility: 'private' as const,
          rewardPoints: 0,
          penaltyPoints: 0,
          reversalPoints: 0,
          adjustmentPoints: 0,
          netPoints: 0,
          rewardCount: 0,
          penaltyCount: 0,
        };
      }

      let rewardPoints = 0;
      let penaltyPoints = 0;
      let reversalPoints = 0;
      let adjustmentPoints = 0;
      let rewardCount = 0;
      let penaltyCount = 0;

      for (const entry of ledgerEntries) {
        if (entry.member_id !== member.id) continue;
        if (entry.entry_type === 'reward') {
          rewardPoints += entry.point_delta;
          rewardCount += 1;
        } else if (entry.entry_type === 'penalty') {
          penaltyPoints += entry.point_delta;
          penaltyCount += 1;
        } else if (entry.entry_type === 'reversal') {
          reversalPoints += entry.point_delta;
        } else if (entry.entry_type === 'adjustment') {
          adjustmentPoints += entry.point_delta;
        }
      }

      return {
        memberId: member.id,
        fullName: member.full_name,
        visibility: 'visible' as const,
        rewardPoints,
        penaltyPoints,
        reversalPoints,
        adjustmentPoints,
        netPoints: rewardPoints + penaltyPoints + reversalPoints + adjustmentPoints,
        rewardCount,
        penaltyCount,
      };
    });
}
