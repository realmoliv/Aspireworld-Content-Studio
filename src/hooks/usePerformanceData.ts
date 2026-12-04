import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import type { TeamMember } from '@/types';
import {
  classifyFetchError,
  createRequestSequencer,
  type CalendarItemLikeRow,
  type LeadScoreLikeRow,
  type LedgerEntryLikeRow,
  type MemberLikeRow,
  type PerformanceViewerAuth,
  type ScoreTotalLikeRow,
  type SummaryLikeRow,
} from '@/lib/performance';
import type {
  BadgeDefinitionLikeRow,
  MemberBadgeLikeRow,
  MemberWeeklyStreakLikeRow,
  RewardRuleLikeRow,
} from '@/lib/rewards';

export type PerformanceDataStatus =
  | 'loading'
  | 'schema_missing'
  | 'permission_denied'
  | 'network_error'
  | 'empty'
  | 'partial'
  | 'ok';

export interface UsePerformanceDataResult {
  status: PerformanceDataStatus;
  accountabilityAvailable: boolean;
  isDemoData: boolean;
  isFetching: boolean;
  isLoadingMore: boolean;
  hasMoreLedger: boolean;
  errorMessage: string | null;
  members: MemberLikeRow[];
  summaries: SummaryLikeRow[];
  scoreTotals: ScoreTotalLikeRow[];
  ledgerEntries: LedgerEntryLikeRow[];
  leads: LeadScoreLikeRow[];
  calendarItems: CalendarItemLikeRow[];
  rewardRules: RewardRuleLikeRow[];
  badgeDefinitions: BadgeDefinitionLikeRow[];
  memberBadges: MemberBadgeLikeRow[];
  weeklyStreaks: MemberWeeklyStreakLikeRow[];
  refresh: () => Promise<void>;
  loadMoreLedger: () => Promise<void>;
}

const LEDGER_PAGE_SIZE = 25;

const DEMO_SUMMARIES: SummaryLikeRow[] = [
  {
    item_id: 'demo-1',
    title: 'Client Testimonial Reel',
    status: 'Approved',
    assignee_id: 'tm_avani',
    due_date: '2026-11-20',
    original_due_date: '2026-11-20',
    completed_at: '2026-11-19T14:00:00Z',
    is_completed: true,
    is_cancelled: false,
    is_overdue: false,
    delay_event_count: 0,
    revision_count: 0,
    is_excused: false,
    needs_delay_explanation: false,
    latest_detected_at: null,
    post_date: '2026-12-10',
    created_at: '2026-11-29T08:30:00Z',
  },
  {
    item_id: 'demo-2',
    title: 'Behind the Scenes — Studio Shoot',
    status: 'Posted',
    assignee_id: 'tm_sanchit',
    due_date: '2026-11-24',
    original_due_date: '2026-11-21',
    completed_at: '2026-11-23T12:00:00Z',
    is_completed: true,
    is_cancelled: false,
    is_overdue: false,
    delay_event_count: 1,
    revision_count: 1,
    is_excused: false,
    needs_delay_explanation: false,
    latest_delay_reason: 'Color grade feedback from client',
    latest_revised_due_date: '2026-11-24',
    post_date: '2026-11-24',
    created_at: '2026-11-15T10:00:00Z',
  },
  {
    item_id: 'demo-3',
    title: 'Diwali Offer Carousel',
    status: 'In Design/Edit',
    assignee_id: 'tm_sanchit',
    due_date: '2026-11-26',
    original_due_date: '2026-11-26',
    is_completed: false,
    is_cancelled: false,
    is_overdue: true,
    delay_event_count: 1,
    revision_count: 0,
    is_excused: false,
    needs_delay_explanation: true,
    latest_detected_at: '2026-11-27T00:05:00Z',
    post_date: '2026-11-26',
    created_at: '2026-11-18T11:00:00Z',
  },
  {
    item_id: 'demo-4',
    title: 'December Strategy Brief',
    status: 'Briefed',
    assignee_id: 'tm_akshay',
    due_date: '2026-12-10',
    original_due_date: '2026-12-10',
    is_completed: false,
    is_cancelled: false,
    is_overdue: false,
    delay_event_count: 0,
    revision_count: 0,
    is_excused: false,
    needs_delay_explanation: false,
    latest_detected_at: null,
    post_date: '2026-12-10',
    created_at: '2026-11-29T08:30:00Z',
  },
];

const DEMO_TOTALS: ScoreTotalLikeRow[] = [
  { member_id: 'tm_akshay', total_score: 0, ledger_entry_count: 0, last_scored_at: null },
  { member_id: 'tm_avani', total_score: 15, ledger_entry_count: 1, last_scored_at: '2026-11-20T10:00:00Z' },
  { member_id: 'tm_sanchit', total_score: -10, ledger_entry_count: 1, last_scored_at: '2026-11-27T00:05:00Z' },
];

const DEMO_LEDGER: LedgerEntryLikeRow[] = [
  {
    id: 'demo-l1',
    event_id: 'delay:demo-3',
    member_id: 'tm_sanchit',
    item_id: 'demo-3',
    delay_event_id: 'demo-d1',
    entry_type: 'penalty',
    point_delta: -10,
    reason: 'Missed due date (2026-11-26) for "Diwali Offer Carousel"',
    source_event_type: 'overdue_task',
    created_at: '2026-11-27T00:05:00Z',
  },
  {
    id: 'demo-l2',
    event_id: 'manual:demo-bonus',
    member_id: 'tm_avani',
    item_id: 'demo-1',
    delay_event_id: null,
    entry_type: 'reward',
    point_delta: 15,
    reason: 'Ahead-of-schedule client approval',
    source_event_type: 'admin_adjustment',
    created_at: '2026-11-20T10:00:00Z',
  },
];

const DEMO_LEADS: LeadScoreLikeRow[] = [
  {
    id: 'demo-lead-1',
    owner_id: 'tm_akshay',
    status: 'Closed',
    follow_up: '2026-11-25',
    lead_date: '2026-11-12',
    activity_log: [
      { author: 'Akshay Kumar', action: 'Lead created', type: 'note' },
      { author: 'Akshay Kumar', action: 'Akshay Kumar changed lead status from Qualified to Closed.', type: 'status' },
    ],
  },
  {
    id: 'demo-lead-2',
    owner_id: 'tm_sanchit',
    status: 'Qualified',
    follow_up: '2026-12-05',
    lead_date: '2026-11-28',
    activity_log: [
      { author: 'Akshay Kumar', action: 'Lead created and assigned to Sanchit', type: 'note' },
      { author: 'Sanchit', action: 'Sanchit changed lead status from New to Qualified.', type: 'status' },
    ],
  },
  {
    id: 'demo-lead-3',
    owner_id: 'tm_avani',
    status: 'Call booked',
    follow_up: '2026-12-03',
    lead_date: '2026-11-29',
    activity_log: [
      { author: 'Avani', action: 'Lead created', type: 'note' },
      { author: 'Avani', action: 'Avani changed lead status from New to Call booked.', type: 'status' },
    ],
  },
  {
    id: 'demo-lead-4',
    owner_id: 'tm_sanchit',
    status: 'New',
    follow_up: '2026-11-20',
    lead_date: '2026-11-15',
    activity_log: [
      { author: 'Akshay Kumar', action: 'Lead created and assigned to Sanchit', type: 'note' },
    ],
  },
];

const DEMO_CALENDAR_ITEMS: CalendarItemLikeRow[] = [
  { id: 'demo-1', created_by: 'tm_akshay', assignee_id: 'tm_avani', status: 'Approved', post_date: '2026-11-20' },
  { id: 'demo-2', created_by: 'tm_akshay', assignee_id: 'tm_sanchit', status: 'Posted', post_date: '2026-11-24' },
  { id: 'demo-3', created_by: 'tm_akshay', assignee_id: 'tm_sanchit', status: 'In Design/Edit', post_date: '2026-11-26' },
  { id: 'demo-4', created_by: 'tm_akshay', assignee_id: 'tm_akshay', status: 'Briefed', post_date: '2026-12-10' },
];

const DEMO_REWARD_RULES: RewardRuleLikeRow[] = [
  { id: 'rr-1', rule_key: 'base_small', title: 'Small Item Base Reward', point_delta: 3, description: 'Base completion pool (3 pts) shared 50/50 on first approval.', is_active: false },
  { id: 'rr-2', rule_key: 'base_medium', title: 'Medium Item Base Reward', point_delta: 5, description: 'Base completion pool (5 pts) shared 50/50 (creator floor, assignee remainder) on first approval.', is_active: false },
  { id: 'rr-3', rule_key: 'base_large', title: 'Large Item Base Reward', point_delta: 8, description: 'Base completion pool (8 pts) shared 50/50 on first approval.', is_active: false },
  { id: 'rr-4', rule_key: 'ontime_bonus', title: 'On-Time Submission Bonus', point_delta: 2, description: 'Additional +2 pts shared 50/50 when submitted on or before due date (IST).', is_active: false },
];

const DEMO_BADGE_DEFINITIONS: BadgeDefinitionLikeRow[] = [
  { id: 'bd-1', badge_key: 'first_on_time', title: 'First On-Time Delivery', description: 'Dormant until badge awarding phase.', is_repeatable: false, is_active: false },
  { id: 'bd-2', badge_key: 'streak_5', title: '5-Week Consistency Streak', description: 'Dormant until weekly consistency phase.', is_repeatable: true, is_active: false },
];

const DEMO_MEMBER_BADGES: MemberBadgeLikeRow[] = [];

export function usePerformanceData(
  viewerAuth: PerformanceViewerAuth,
  fallbackMembers: TeamMember[],
  enabled: boolean
): UsePerformanceDataResult {
  const [status, setStatus] = useState<PerformanceDataStatus>('loading');
  const [accountabilityAvailable, setAccountabilityAvailable] = useState(true);
  const [isFetching, setIsFetching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMoreLedger, setHasMoreLedger] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [members, setMembers] = useState<MemberLikeRow[]>([]);
  const [summaries, setSummaries] = useState<SummaryLikeRow[]>([]);
  const [scoreTotals, setScoreTotals] = useState<ScoreTotalLikeRow[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<LedgerEntryLikeRow[]>([]);
  const [leads, setLeads] = useState<LeadScoreLikeRow[]>([]);
  const [calendarItems, setCalendarItems] = useState<CalendarItemLikeRow[]>([]);
  const [rewardRules, setRewardRules] = useState<RewardRuleLikeRow[]>([]);
  const [badgeDefinitions, setBadgeDefinitions] = useState<BadgeDefinitionLikeRow[]>([]);
  const [memberBadges, setMemberBadges] = useState<MemberBadgeLikeRow[]>([]);
  const [weeklyStreaks, setWeeklyStreaks] = useState<MemberWeeklyStreakLikeRow[]>([]);

  const mountedRef = useRef(true);
  const refreshSequencerRef = useRef(createRequestSequencer());
  const paginationSequencerRef = useRef(createRequestSequencer());
  const ledgerOffsetRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshSequencerRef.current.invalidate();
      paginationSequencerRef.current.invalidate();
    };
  }, []);

  const clearLoadedData = useCallback(() => {
    setSummaries([]);
    setScoreTotals([]);
    setLedgerEntries([]);
    setLeads([]);
    setCalendarItems([]);
    setRewardRules([]);
    setBadgeDefinitions([]);
    setMemberBadges([]);
    setWeeklyStreaks([]);
    setAccountabilityAvailable(false);
    setHasMoreLedger(false);
    ledgerOffsetRef.current = 0;
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return;

    const seqId = refreshSequencerRef.current.next();
    paginationSequencerRef.current.invalidate();
    setIsFetching(true);
    setErrorMessage(null);

    if (!isSupabaseConfigured) {
      if (!mountedRef.current || !refreshSequencerRef.current.isLatest(seqId)) return;
      setMembers(
        fallbackMembers.map((m) => ({
          id: m.id,
          full_name: m.full_name,
          role: m.role,
          avatar_initials: m.avatar_initials,
          avatar_url: m.avatar_url ?? null,
          is_active: true,
        }))
      );
      setSummaries(DEMO_SUMMARIES);
      setScoreTotals(DEMO_TOTALS);
      setLedgerEntries(DEMO_LEDGER);
      setLeads(DEMO_LEADS);
      setCalendarItems(DEMO_CALENDAR_ITEMS);
      setRewardRules(DEMO_REWARD_RULES);
      setBadgeDefinitions(DEMO_BADGE_DEFINITIONS);
      setMemberBadges(DEMO_MEMBER_BADGES);
      setWeeklyStreaks([]);
      setAccountabilityAvailable(true);
      setHasMoreLedger(false);
      setStatus('ok');
      setIsFetching(false);
      return;
    }

    try {
      const canQueryScores = !viewerAuth.isReviewer && (viewerAuth.isAdmin || (viewerAuth.isEditor && Boolean(viewerAuth.userId)));

      // 1. Fetch summary view + team members in parallel
      const summaryPromise = supabase
        .from('item_accountability_summary')
        .select(
          'item_id, title, status, assignee_id, due_date, original_due_date, completed_at, cancelled_at, is_completed, is_cancelled, is_overdue, delay_event_count, revision_count, is_excused, needs_delay_explanation, latest_detected_at, latest_delay_reason, latest_revised_due_date'
        );

      const totalsPromise = canQueryScores
        ? (() => {
            const q = supabase
              .from('member_score_totals')
              .select('member_id, full_name, role, is_active, total_score, ledger_entry_count, last_scored_at');
            return viewerAuth.isEditor && viewerAuth.userId ? q.eq('member_id', viewerAuth.userId) : q;
          })()
        : Promise.resolve({ data: [] as ScoreTotalLikeRow[], error: null });

      const ledgerPromise = canQueryScores
        ? (() => {
            const q = supabase
              .from('score_ledger')
              .select('id, event_id, member_id, item_id, delay_event_id, entry_type, point_delta, reason, source_event_type, reversal_of_id, created_at')
              .order('created_at', { ascending: false })
              .range(0, LEDGER_PAGE_SIZE);
            return viewerAuth.isEditor && viewerAuth.userId ? q.eq('member_id', viewerAuth.userId) : q;
          })()
        : Promise.resolve({ data: [] as LedgerEntryLikeRow[], error: null });

      const leadsPromise = canQueryScores
        ? supabase
            .from('leads')
            .select('id, owner_id, status, follow_up, lead_date, created_at, activity_log')
        : Promise.resolve({ data: [] as LeadScoreLikeRow[], error: null });

      const calendarItemsPromise = supabase
        .from('items')
        .select('id, created_by, assignee_id, status, post_date, created_at');

      const rewardRulesPromise = supabase
        .from('reward_rules')
        .select('id, rule_key, title, point_delta, description, is_active')
        .order('point_delta', { ascending: true });

      const badgeDefsPromise = supabase
        .from('badge_definitions')
        .select('id, badge_key, title, description, is_repeatable, is_active');

      const memberBadgesPromise = canQueryScores
        ? (() => {
            const q = supabase
              .from('active_member_badges')
              .select('id, member_id, badge_id, period_key, item_id, awarded_at')
              .order('awarded_at', { ascending: false });
            return viewerAuth.isEditor && viewerAuth.userId ? q.eq('member_id', viewerAuth.userId) : q;
          })()
        : Promise.resolve({ data: [] as MemberBadgeLikeRow[], error: null });

      const weeklyStreaksPromise = canQueryScores
        ? (async () => {
            await supabase.rpc('finalize_completed_weeks', {
              p_member_id: viewerAuth.isEditor && viewerAuth.userId ? viewerAuth.userId : null,
            });
            const q = supabase
              .from('member_weekly_streaks')
              .select('member_id, week_start_ist, outcome, streak_count, is_finalized, evaluation_version, evaluated_at')
              .order('week_start_ist', { ascending: false });
            return viewerAuth.isEditor && viewerAuth.userId ? q.eq('member_id', viewerAuth.userId) : q;
          })()
        : Promise.resolve({ data: [] as MemberWeeklyStreakLikeRow[], error: null });

      const [
        summaryRes,
        totalsRes,
        ledgerRes,
        leadsRes,
        calendarItemsRes,
        rewardRulesRes,
        badgeDefsRes,
        memberBadgesRes,
        weeklyStreaksRes,
      ] = await Promise.all([
        summaryPromise,
        totalsPromise,
        ledgerPromise,
        leadsPromise,
        calendarItemsPromise,
        rewardRulesPromise,
        badgeDefsPromise,
        memberBadgesPromise,
        weeklyStreaksPromise,
      ]);

      if (!mountedRef.current || !refreshSequencerRef.current.isLatest(seqId)) return;

      const mappedMembers: MemberLikeRow[] = fallbackMembers.map((m) => ({
        id: m.id,
        full_name: m.full_name,
        role: m.role,
        avatar_initials: m.avatar_initials,
        avatar_url: m.avatar_url ?? null,
        is_active: true,
      }));

      // If G1a summary view is missing, fall back to plain status counts from public.items
      if (summaryRes.error) {
        const errKind = classifyFetchError(summaryRes.error);
        if (errKind === 'schema_missing') {
          const itemsRes = await supabase
            .from('items')
            .select('id, title, status, assignee_id, post_date, created_at');
          if (!mountedRef.current || !refreshSequencerRef.current.isLatest(seqId)) return;

          if (itemsRes.error) {
            const itemsErrKind = classifyFetchError(itemsRes.error);
            clearLoadedData();
            setStatus(itemsErrKind === 'network' ? 'network_error' : itemsErrKind);
            setErrorMessage(itemsRes.error.message || 'Unable to load work items.');
            setIsFetching(false);
            return;
          }

          const partialRows: SummaryLikeRow[] = (itemsRes.data || []).map((i: any) => ({
            item_id: i.id,
            title: i.title,
            status: i.status,
            assignee_id: i.assignee_id,
            post_date: i.post_date,
            created_at: i.created_at ?? null,
          }));
          setMembers(mappedMembers);
          setSummaries(partialRows);
          setScoreTotals([]);
          setLedgerEntries([]);
          setAccountabilityAvailable(false);
          setHasMoreLedger(false);
          setStatus('partial');
          setIsFetching(false);
          return;
        }

        clearLoadedData();
        setStatus(errKind === 'network' ? 'network_error' : errKind);
        setErrorMessage(summaryRes.error.message || 'Unable to load accountability summary.');
        setIsFetching(false);
        return;
      }

      if (totalsRes.error || ledgerRes.error) {
        const err = totalsRes.error || ledgerRes.error;
        const errKind = classifyFetchError(err);
        if (errKind === 'schema_missing') {
          setMembers(mappedMembers);
          setSummaries((summaryRes.data as SummaryLikeRow[]) || []);
          setScoreTotals([]);
          setLedgerEntries([]);
          setAccountabilityAvailable(false);
          setHasMoreLedger(false);
          setStatus('partial');
          setIsFetching(false);
          return;
        }
        clearLoadedData();
        setStatus(errKind === 'network' ? 'network_error' : errKind);
        setErrorMessage(err?.message || 'Unable to load score ledger.');
        setIsFetching(false);
        return;
      }

      const calendarItemRows = !calendarItemsRes.error
        ? ((calendarItemsRes.data as CalendarItemLikeRow[]) || [])
        : [];
      const itemMetaById = new Map(calendarItemRows.map((it) => [it.id, it]));
      const rawSummaries = ((summaryRes.data as SummaryLikeRow[]) || []).map((row) => {
        const meta = itemMetaById.get(row.item_id);
        return meta
          ? {
              ...row,
              created_at: row.created_at ?? meta.created_at ?? null,
              post_date: row.post_date ?? meta.post_date ?? null,
            }
          : row;
      });
      const rawLedger = (ledgerRes.data as LedgerEntryLikeRow[]) || [];
      const hasMore = rawLedger.length > LEDGER_PAGE_SIZE;
      const pageRows = hasMore ? rawLedger.slice(0, LEDGER_PAGE_SIZE) : rawLedger;
      ledgerOffsetRef.current = pageRows.length;

      setMembers(mappedMembers);
      setSummaries(rawSummaries);
      setScoreTotals((totalsRes.data as ScoreTotalLikeRow[]) || []);
      setLedgerEntries(pageRows);
      setLeads(!leadsRes.error ? ((leadsRes.data as LeadScoreLikeRow[]) || []) : []);
      setCalendarItems(canQueryScores ? calendarItemRows : []);
      setRewardRules(!rewardRulesRes.error ? ((rewardRulesRes.data as RewardRuleLikeRow[]) || []) : []);
      setBadgeDefinitions(!badgeDefsRes.error ? ((badgeDefsRes.data as BadgeDefinitionLikeRow[]) || []) : []);
      setMemberBadges(!memberBadgesRes.error ? ((memberBadgesRes.data as MemberBadgeLikeRow[]) || []) : []);
      setWeeklyStreaks(!weeklyStreaksRes.error ? ((weeklyStreaksRes.data as MemberWeeklyStreakLikeRow[]) || []) : []);
      setAccountabilityAvailable(true);
      setHasMoreLedger(hasMore);
      setStatus(rawSummaries.length === 0 && pageRows.length === 0 ? 'empty' : 'ok');
    } catch (err: any) {
      if (!mountedRef.current || !refreshSequencerRef.current.isLatest(seqId)) return;
      const errKind = classifyFetchError(err);
      clearLoadedData();
      setStatus(errKind === 'network' ? 'network_error' : errKind);
      setErrorMessage(err?.message || 'Unexpected error loading performance data.');
    } finally {
      if (mountedRef.current && refreshSequencerRef.current.isLatest(seqId)) {
        setIsFetching(false);
      }
    }
  }, [
    clearLoadedData,
    enabled,
    fallbackMembers,
    viewerAuth.isAdmin,
    viewerAuth.isEditor,
    viewerAuth.isReviewer,
    viewerAuth.userId,
  ]);

  const loadMoreLedger = useCallback(async () => {
    if (!enabled || !isSupabaseConfigured || isLoadingMore || !hasMoreLedger) return;
    if (viewerAuth.isReviewer || (!viewerAuth.isAdmin && !viewerAuth.isEditor)) return;

    const seqId = paginationSequencerRef.current.next();
    setIsLoadingMore(true);
    try {
      const offset = ledgerOffsetRef.current;
      let query = supabase
        .from('score_ledger')
        .select('id, event_id, member_id, item_id, delay_event_id, entry_type, point_delta, reason, source_event_type, reversal_of_id, created_at')
        .order('created_at', { ascending: false })
        .range(offset, offset + LEDGER_PAGE_SIZE);

      if (viewerAuth.isEditor && viewerAuth.userId) {
        query = query.eq('member_id', viewerAuth.userId);
      }

      const { data, error } = await query;
      if (!mountedRef.current || !paginationSequencerRef.current.isLatest(seqId)) return;

      if (error) {
        setErrorMessage(error.message || 'Failed to load more ledger entries.');
        return;
      }

      const rows = (data as LedgerEntryLikeRow[]) || [];
      const more = rows.length > LEDGER_PAGE_SIZE;
      const pageRows = more ? rows.slice(0, LEDGER_PAGE_SIZE) : rows;
      ledgerOffsetRef.current = offset + pageRows.length;
      setLedgerEntries((prev) => [...prev, ...pageRows]);
      setHasMoreLedger(more);
    } finally {
      if (mountedRef.current && paginationSequencerRef.current.isLatest(seqId)) {
        setIsLoadingMore(false);
      }
    }
  }, [
    enabled,
    hasMoreLedger,
    isLoadingMore,
    viewerAuth.isAdmin,
    viewerAuth.isEditor,
    viewerAuth.isReviewer,
    viewerAuth.userId,
  ]);

  useEffect(() => {
    if (!enabled) {
      refreshSequencerRef.current.invalidate();
      paginationSequencerRef.current.invalidate();
      setStatus('loading');
      return;
    }
    refresh();
  }, [enabled, refresh]);

  return {
    status,
    accountabilityAvailable,
    isDemoData: !isSupabaseConfigured,
    isFetching,
    isLoadingMore,
    hasMoreLedger,
    errorMessage,
    members,
    summaries,
    scoreTotals,
    ledgerEntries,
    leads,
    calendarItems,
    rewardRules,
    badgeDefinitions,
    memberBadges,
    weeklyStreaks,
    refresh,
    loadMoreLedger,
  };
}
