import { useEffect, useState, useCallback, useRef } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { uploadAssetFile, addExternalAssetLink, deleteAssetFile, getSignedAssetUrl, formatFileSize } from '@/lib/storage';
import { getChecklistForType, defaultTasksByContentType, defaultTeamMembers, getTeamMemberAvatar, savedReferences } from '@/constants';
import type { Database } from '@/lib/database.types';
import type { TeamMember, Lead, LeadActivity, CommentItem, ReferenceItem, ItemTask, ItemTaskStatus, ScheduleHistoryEntry, SchedulingMethod, UrlHistoryEntry, CaseStudy, CaseStudyStatus, ItemMetricSnapshot, MetricsSyncStatus, InstagramLeadSuggestion } from '@/types';
import { doesContentTypeRequirePublishedUrl, utcIsoToLocalDateTimeInZone, validatePublishedUrl, type MetricSnapshotInput } from '@/lib/publishing';
import { extractInstagramShortcode } from '@/lib/instagramSync';
import { getLocalTodayDate, validateNewLeadForm, type NewLeadInput } from '@/lib/leadValidation';
import {
  createLatestRequestGuard,
  createRealtimeReconnectHandler,
  removeItemById,
  routeItemActivityEvent,
  upsertSortedItem,
} from '@/lib/presence';
import {
  createComment,
  editComment as editCommentService,
  fetchActiveMentionCandidates,
  fetchComments,
  mapCommentRowToCommentItem,
  softDeleteComment,
  validateCommentBody,
  type MentionCandidate,
  type SelectedMention,
  type ServiceResult,
} from '@/lib/comments';

export type Screen = 'calendar' | 'board' | 'references' | 'templates' | 'planner' | 'leads';
export type Status =
  | 'Idea'
  | 'Briefed'
  | 'In Design/Edit'
  | 'In Review'
  | 'Approved'
  | 'Scheduled'
  | 'Posted'
  | 'Publishing Failed'
  | 'Cancelled';
export type Pillar = 'Proof' | 'Behind the Scenes' | 'Value' | 'People' | 'Offer' | 'Festive';
export type ContentType =
  | 'Reel'
  | 'Post'
  | 'Carousel'
  | 'Story'
  | 'Story series'
  | 'Festival Creative'
  | 'Feed Video'
  | 'UGC Video'
  | (string & {});

export type Item = {
  id: string;
  title: string;
  type: ContentType;
  pillar: Pillar;
  goal: string;
  date: string;
  time: string;
  status: Status;
  size?: 'small' | 'medium' | 'large' | null;
  submittedForReviewAt?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  hasBeenApprovedOnce?: boolean;
  approvalCount?: number;
  currentApprovalEventId?: string | null;
  isLegacyApproved?: boolean;
  assignee: string;
  assigneeId?: string | null;
  createdBy?: string | null;
  priority: string;
  brief: string;
  dueDate?: string | null;
  originalDueDate?: string | null;
  isOverdue?: boolean;
  isExcused?: boolean;
  delayEventCount?: number;
  revisionCount?: number;
  needsDelayExplanation?: boolean;
  latestDelayReason?: string | null;
  copy: {
    onScreen: string;
    caption: string;
    hashtags: string;
    cta: string;
    script: string;
  };
  references: {
    id?: string;
    libraryRefId?: string | null;
    url: string;
    label: string;
    instruction: string;
    type: string;
  }[];
  shots: {
    id?: string;
    order: string;
    visual: string;
    text: string;
  }[];
  specs: string[];
  assets: {
    id?: string;
    name: string;
    version: string;
    storage_path?: string | null;
    file_size?: number | null;
    mime_type?: string | null;
    asset_type?: 'upload' | 'external_link';
    external_url?: string | null;
    provider?: string | null;
    uploaded_at?: string;
  }[];
  checklist: {
    id?: string;
    label: string;
    done: boolean;
  }[];
  comments: CommentItem[];
  verifyDate?: boolean;
  scheduledAt?: string | null;
  scheduledTimezone?: string;
  schedulingMethod?: SchedulingMethod | null;
  publisherId?: string | null;
  publishingFailureReason?: string | null;
  tasks?: ItemTask[];
  scheduleHistory?: ScheduleHistoryEntry[];
  actualPublishedAt?: string | null;
  confirmedBy?: string | null;
  publishedUrl?: string | null;
  urlHistory?: UrlHistoryEntry[];
  caseStudy?: CaseStudy | null;
  metricSnapshots?: ItemMetricSnapshot[];
  igMediaId?: string | null;
  metricsSyncStatus?: MetricsSyncStatus | null;
  metricsLastSyncedAt?: string | null;
  metricsSyncError?: string | null;
  stagedMediaUrl?: string | null;
  stagedMediaPath?: string | null;
  autoPublishEnabled?: boolean;
  publishIdempotencyKey?: string | null;
};

export const specMap: Record<string, string[]> = {
  Reel: [
    '1080 × 1920',
    '9:16',
    '15–30 seconds',
    'Text clear of top 14% and bottom 20%',
    'Burned-in captions',
    'Hook in first 2 seconds',
    'Keep key content centered',
  ],
  Post: ['1080 × 1350', '4:5', 'Keep key content centered'],
  Carousel: [
    'Up to 10 slides',
    '1080 × 1350',
    'First slide is the hook',
    'Last slide is the CTA',
    'Keep key content centered',
  ],
  Story: ['1080 × 1920', '9:16', 'Keep top and bottom 250 px clear'],
  'Story series': ['1080 × 1920', '9:16', 'Keep top and bottom 250 px clear'],
  'Festival Creative': [
    '1080 × 1920 and 1080 × 1350',
    'WhatsApp-share version',
    'Keep key content centered',
  ],
  'Feed Video': ['1080 × 1350', '4:5', 'Burned-in captions', 'Hook in first 3 seconds'],
  'UGC Video': ['1080 × 1920', '9:16', 'Natural creator framing', 'Burned-in captions'],
};

export const defaultChecklist = [
  'Hook in first 2 seconds',
  'Captions burned in',
  'Text inside safe zone',
  'Logo or end card present',
  'CTA present',
  'Music licensed or original',
  'No suggestive content',
  'Caption proofread',
];

const LEAD_META_STORAGE_KEY = 'aspire-leads-metadata';

export function getLeadMetaCache(): Record<string, Partial<Lead>> {
  try {
    const raw = localStorage.getItem(LEAD_META_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveLeadMetaCache(leadId: string, meta: Partial<Lead>) {
  try {
    const current = getLeadMetaCache();
    current[leadId] = {
      ...(current[leadId] || {}),
      ...meta,
    };
    localStorage.setItem(LEAD_META_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Ignored
  }
}

export interface UseContentStudioOptions {
  enabled?: boolean;
  canAccessLeads?: boolean;
  canWrite?: boolean;
  canComment?: boolean;
  canDelete?: boolean;
}

export function useContentStudio(userId?: string, options: UseContentStudioOptions = {}) {
  const {
    enabled = false,
    canAccessLeads = false,
    canWrite = false,
    canComment = false,
    canDelete = false,
  } = options;

  const [items, setItems] = useState<Item[]>([]);
  const itemsRef = useRef<Item[]>(items);
  itemsRef.current = items;
  const itemsFetchGuardRef = useRef(createLatestRequestGuard());
  const commentFetchGuardRef = useRef(createLatestRequestGuard());
  const fullFetchEpochRef = useRef(0);
  const itemFetchSeqRef = useRef(0);
  const itemFetchTokensRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);
  const activeUserIdRef = useRef<string | undefined>(userId);
  activeUserIdRef.current = userId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [leadSuggestions, setLeadSuggestions] = useState<InstagramLeadSuggestion[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>(defaultTeamMembers);
  const [mentionCandidates, setMentionCandidates] = useState<MentionCandidate[]>([]);
  const [mentionCandidatesError, setMentionCandidatesError] = useState<string | null>(null);
  const [referenceLibrary, setReferenceLibrary] = useState<ReferenceItem[]>(savedReferences);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dbTablesMissing, setDbTablesMissing] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  // Fetch all registered team members from Supabase profiles
  const fetchTeamMembers = useCallback(async (): Promise<TeamMember[]> => {
    if (!isSupabaseConfigured || !enabled) return defaultTeamMembers;
    try {
      const { data, error: profErr } = await supabase
        .from('profiles')
        .select('id, full_name, role, avatar_initials, avatar_url, is_active')
        .order('full_name', { ascending: true });

      if (profErr) {
        if (profErr.code === 'PGRST205' || profErr.message?.includes('schema cache')) {
          setDbTablesMissing(true);
        }
        console.error('Error fetching team members from Supabase:', profErr);
        return defaultTeamMembers;
      }

      const dbMembers: TeamMember[] = (data || []).map((p: any) => ({
        id: p.id,
        full_name: p.full_name,
        role: p.role || 'editor',
        avatar_initials: p.avatar_initials || '',
        avatar_url: p.avatar_url || getTeamMemberAvatar(p.full_name, defaultTeamMembers).avatarUrl,
        is_active: p.is_active === true,
      }));

      // Combine with default team members so core members (Akshay, Avani, Sanchit) are always present
      const combined = [...dbMembers];
      for (const def of defaultTeamMembers) {
        if (!combined.some((m) => m.full_name.toLowerCase().includes(def.full_name.toLowerCase().split(' ')[0]))) {
          combined.push(def);
        }
      }

      setTeamMembers(combined);
      return combined;
    } catch (e) {
      console.error('Failed to fetch team members:', e);
      return defaultTeamMembers;
    }
  }, [enabled]);

  const fetchReferenceLibrary = useCallback(async () => {
    if (!isSupabaseConfigured || !enabled) {
      setReferenceLibrary(savedReferences);
      return;
    }
    try {
      const { data, error: refErr } = await (supabase.from('reference_library') as any)
        .select('id, label, url, ref_type, pillar, instruction')
        .order('created_at', { ascending: false });
      if (refErr || !Array.isArray(data)) {
        return;
      }
      setReferenceLibrary(
        data.map((r: any) => ({
          id: r.id,
          libraryRefId: r.id,
          label: r.label,
          url: r.url,
          type: r.ref_type || 'Inspiration',
          pillar: r.pillar || undefined,
          instruction: r.instruction || '',
        }))
      );
    } catch {
      // Preserve fallback references if reference_library is not yet migrated
    }
  }, [enabled]);

  const addLibraryReference = async (ref: ReferenceItem): Promise<ReferenceItem> => {
    if (!enabled || !canWrite) {
      throw new Error('Unauthorized: write permission required.');
    }
    const cleanUrl = (ref.url || '').trim();
    const existing = referenceLibrary.find((r) => r.url.trim() === cleanUrl);
    if (existing) return existing;

    if (!isSupabaseConfigured || !userId) {
      const localRef: ReferenceItem = {
        ...ref,
        id: ref.id || `lib-${Date.now()}`,
        libraryRefId: ref.id || `lib-${Date.now()}`,
      };
      setReferenceLibrary((prev) => [localRef, ...prev]);
      return localRef;
    }

    const { data, error: insertErr } = await (supabase.from('reference_library') as any)
      .insert({
        label: ref.label.trim(),
        url: cleanUrl,
        ref_type: ref.type || 'Inspiration',
        pillar: ref.pillar || null,
        instruction: (ref.instruction || '').trim(),
        created_by: userId,
      })
      .select('id, label, url, ref_type, pillar, instruction')
      .single();

    if (insertErr || !data) {
      throw new Error(insertErr?.message || 'Unable to save reference to library.');
    }

    const created: ReferenceItem = {
      id: data.id,
      libraryRefId: data.id,
      label: data.label,
      url: data.url,
      type: data.ref_type || 'Inspiration',
      pillar: data.pillar || undefined,
      instruction: data.instruction || '',
    };
    setReferenceLibrary((prev) => [created, ...prev]);
    return created;
  };

  const refreshMentionCandidates = useCallback(async (): Promise<MentionCandidate[]> => {
    if (!isSupabaseConfigured || !enabled) {
      setMentionCandidates([]);
      setMentionCandidatesError(null);
      return [];
    }
    const res = await fetchActiveMentionCandidates(supabase, 'item');
    if (!res.ok) {
      setMentionCandidates([]);
      setMentionCandidatesError(res.error);
      return [];
    }
    setMentionCandidates(res.data);
    setMentionCandidatesError(null);
    return res.data;
  }, [enabled]);

  const BASE_ITEMS_SELECT = `
    *,
    assignee:profiles!items_assignee_id_fkey(full_name),
    item_references(*),
    item_shots(*),
    item_assets(*),
    item_checklist(*),
    item_comments(
      id,
      item_id,
      lead_id,
      author_id,
      author_name,
      body,
      created_at,
      updated_at,
      deleted_at,
      deleted_by,
      author:profiles!item_comments_author_id_fkey(full_name),
      comment_mentions(mentioned_id)
    )
  `;
  const ITEMS_SELECT = `
    *,
    assignee:profiles!items_assignee_id_fkey(full_name),
    item_references(*),
    item_shots(*),
    item_assets(*),
    item_checklist(*),
    item_tasks(*),
    item_schedule_history(*),
    item_url_history(*),
    case_studies(*),
    item_metric_snapshots(*),
    item_comments(
      id,
      item_id,
      lead_id,
      author_id,
      author_name,
      body,
      created_at,
      updated_at,
      deleted_at,
      deleted_by,
      author:profiles!item_comments_author_id_fkey(full_name),
      comment_mentions(mentioned_id)
    )
  `;
  const isMissingOptionalRelationError = (err: any): boolean => {
    if (!err) return false;
    const code = String(err.code || '');
    const msg = String(err.message || '').toLowerCase();
    return (
      code === 'PGRST200' ||
      code === '42P01' ||
      msg.includes('relationship') ||
      msg.includes('item_tasks') ||
      msg.includes('item_schedule_history') ||
      msg.includes('item_url_history') ||
      msg.includes('case_studies') ||
      msg.includes('item_metric_snapshots') ||
      msg.includes('instagram_lead_suggestions')
    );
  };
  const ACCOUNTABILITY_SUMMARY_SELECT =
    'item_id, is_overdue, is_excused, delay_event_count, revision_count, needs_delay_explanation, latest_delay_reason';

  const normalizeDbItemRow = useCallback((row: any, acc: any): Item => {
    return {
      id: row.id,
      title: row.title,
      type: row.content_type as ContentType,
      pillar: row.pillar as Pillar,
      goal: row.goal,
      date: row.post_date,
      time: (row.post_time || '18:30').slice(0, 5),
      status: row.status as Status,
      size: (row.size as 'small' | 'medium' | 'large' | null) ?? null,
      submittedForReviewAt: row.submitted_for_review_at ?? null,
      approvedBy: row.approved_by ?? null,
      approvedAt: row.approved_at ?? null,
      hasBeenApprovedOnce: Boolean(row.has_been_approved_once),
      approvalCount: Number(row.approval_count || 0),
      currentApprovalEventId: row.current_approval_event_id ?? null,
      isLegacyApproved: Boolean(row.is_legacy_approved),
      assignee: row.assignee?.full_name || '',
      assigneeId: row.assignee_id,
      createdBy: row.created_by ?? null,
      priority: row.priority,
      brief: row.brief || '',
      dueDate: row.due_date ?? null,
      originalDueDate: row.original_due_date ?? null,
      isOverdue: acc ? Boolean(acc.is_overdue) : undefined,
      isExcused: acc ? Boolean(acc.is_excused) : undefined,
      delayEventCount: acc ? Number(acc.delay_event_count || 0) : undefined,
      revisionCount: acc ? Number(acc.revision_count || 0) : undefined,
      needsDelayExplanation: acc ? Boolean(acc.needs_delay_explanation) : undefined,
      latestDelayReason: acc ? (acc.latest_delay_reason ?? null) : undefined,
      copy: {
        onScreen: row.copy_on_screen || '',
        caption: row.copy_caption || '',
        hashtags: row.copy_hashtags || '',
        cta: row.copy_cta || '',
        script: row.copy_script || '',
      },
      references: (row.item_references || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((r: any) => ({
          id: r.id,
          libraryRefId: r.library_ref_id ?? null,
          url: r.url || '',
          label: r.label,
          instruction: r.instruction || '',
          type: r.ref_type,
        })),
      shots: (row.item_shots || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((s: any) => ({
          id: s.id,
          order: s.shot_order,
          visual: s.visual || '',
          text: s.text_on_screen || '',
        })),
      specs: specMap[row.content_type] || [],
      assets: (row.item_assets || []).map((a: any) => ({
        id: a.id,
        name: a.file_name,
        version: a.version_label,
        asset_type: a.asset_type || 'upload',
        external_url: a.external_url ?? null,
        provider: a.provider ?? null,
        storage_path: a.storage_path,
        file_size: a.file_size,
        mime_type: a.mime_type,
        uploaded_at: a.uploaded_at,
      })),
      checklist: (row.item_checklist || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((c: any) => ({
          id: c.id,
          label: c.label,
          done: c.done,
        })),
      comments: (row.item_comments || [])
        .sort((a: any, b: any) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
        .map((c: any) => mapCommentRowToCommentItem(c)),
      verifyDate: row.verify_date,
      scheduledAt: row.scheduled_at ?? null,
      scheduledTimezone: row.scheduled_timezone || 'Asia/Kolkata',
      schedulingMethod: (row.scheduling_method as SchedulingMethod | null) ?? null,
      publisherId: row.publisher_id ?? null,
      publishingFailureReason: row.publishing_failure_reason ?? null,
      tasks: (row.item_tasks || [])
        .sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((t: any) => ({
          id: t.id,
          itemId: t.item_id,
          roleLabel: t.role_label,
          assigneeId: t.assignee_id ?? null,
          status: (t.status || 'pending') as ItemTaskStatus,
          isRequired: Boolean(t.is_required),
          sortOrder: Number(t.sort_order ?? 0),
          updatedBy: t.updated_by ?? null,
          updatedAt: t.updated_at,
        })),
      scheduleHistory: (row.item_schedule_history || [])
        .sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map((h: any) => ({
          id: h.id,
          itemId: h.item_id,
          scheduledAt: h.scheduled_at,
          scheduledTimezone: h.scheduled_timezone,
          schedulingMethod: h.scheduling_method as SchedulingMethod,
          publisherId: h.publisher_id ?? null,
          reason: h.reason ?? null,
          actorId: h.actor_id ?? null,
          createdAt: h.created_at,
        })),
      actualPublishedAt: row.actual_published_at ?? null,
      confirmedBy: row.confirmed_by ?? null,
      publishedUrl: row.published_url ?? null,
      urlHistory: (row.item_url_history || [])
        .sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map((u: any) => ({
          id: u.id,
          itemId: u.item_id,
          publishedUrl: u.published_url,
          reason: u.reason ?? null,
          actorId: u.actor_id ?? null,
          createdAt: u.created_at,
        })),
      caseStudy: (() => {
        const cs = Array.isArray(row.case_studies) ? row.case_studies[0] : row.case_studies;
        if (!cs) return null;
        return {
          id: cs.id,
          sourceItemId: cs.source_item_id,
          challenge: cs.challenge || '',
          execution: cs.execution || '',
          outcomeSummary: cs.outcome_summary || '',
          status: (cs.status || 'draft') as CaseStudyStatus,
          createdBy: cs.created_by ?? null,
          updatedBy: cs.updated_by ?? null,
          createdAt: cs.created_at,
          updatedAt: cs.updated_at,
        };
      })(),
      metricSnapshots: (row.item_metric_snapshots || [])
        .sort((a: any, b: any) => new Date(b.captured_at).getTime() - new Date(a.captured_at).getTime())
        .map((m: any) => ({
          id: m.id,
          itemId: m.item_id,
          source: (m.source || 'manual') as 'manual' | 'meta_graph_api',
          capturedAt: m.captured_at,
          capturedBy: m.captured_by ?? null,
          notes: m.notes ?? null,
          views: m.views ?? null,
          reach: m.reach ?? null,
          likes: m.likes ?? null,
          commentsCount: m.comments_count ?? null,
          shares: m.shares ?? null,
          saves: m.saves ?? null,
          profileVisits: m.profile_visits ?? null,
          follows: m.follows ?? null,
          linkClicks: m.link_clicks ?? null,
          avgWatchTimeSec: m.avg_watch_time_sec !== null && m.avg_watch_time_sec !== undefined ? Number(m.avg_watch_time_sec) : null,
        })),
      igMediaId: row.ig_media_id ?? null,
      metricsSyncStatus: (row.metrics_sync_status as MetricsSyncStatus | null) ?? null,
      metricsLastSyncedAt: row.metrics_last_synced_at ?? null,
      metricsSyncError: row.metrics_sync_error ?? null,
      stagedMediaUrl: row.staged_media_url ?? null,
      stagedMediaPath: row.staged_media_path ?? null,
      autoPublishEnabled: Boolean(row.auto_publish_enabled),
      publishIdempotencyKey: row.publish_idempotency_key ?? null,
    };
  }, []);

  // Fetch all items with relations from Supabase (sequenced to prevent stale overwrites)
  const fetchItems = useCallback(async () => {
    if (!isSupabaseConfigured || !enabled) {
      return;
    }
    fullFetchEpochRef.current += 1;
    const reqToken = itemsFetchGuardRef.current.next();
    try {
      const [itemsRes, summaryRes] = await Promise.all([
        supabase
          .from('items')
          .select(ITEMS_SELECT)
          .order('post_date', { ascending: true }),
        supabase
          .from('item_accountability_summary')
          .select(ACCOUNTABILITY_SUMMARY_SELECT),
      ]);

      let rawItems: any[] | null = itemsRes.data as any[] | null;
      let itemsErr: any = itemsRes.error;
      if (itemsErr && isMissingOptionalRelationError(itemsErr)) {
        const fallbackRes = await supabase
          .from('items')
          .select(BASE_ITEMS_SELECT)
          .order('post_date', { ascending: true });
        rawItems = fallbackRes.data as any[] | null;
        itemsErr = fallbackRes.error;
      }
      if (itemsErr) {
        if (itemsErr.code === 'PGRST205' || itemsErr.message?.includes('schema cache')) {
          setDbTablesMissing(true);
        }
        throw itemsErr;
      }

      const summaryMap = new Map<string, any>();
      if (!summaryRes.error && Array.isArray(summaryRes.data)) {
        for (const s of summaryRes.data) {
          summaryMap.set(s.item_id, s);
        }
      }

      const mapped: Item[] = (rawItems || []).map((row: any) =>
        normalizeDbItemRow(row, summaryMap.get(row.id))
      );

      if (!mountedRef.current || !itemsFetchGuardRef.current.isLatest(reqToken)) {
        return;
      }
      setError(null);
      setItems(mapped);
    } catch (e: any) {
      if (!mountedRef.current || !itemsFetchGuardRef.current.isLatest(reqToken)) {
        return;
      }
      console.error('Failed to fetch items:', e);
      setError(e.message);
    }
  }, [enabled, normalizeDbItemRow]);

  // Targeted single-item fetch for Realtime item events (falls back to fetchItems on error)
  const fetchItemById = useCallback(
    async (itemId: string) => {
      if (!isSupabaseConfigured || !enabled || !itemId) {
        return;
      }
      const startEpoch = fullFetchEpochRef.current;
      const startUserId = activeUserIdRef.current;
      const token = (itemFetchSeqRef.current += 1);
      itemFetchTokensRef.current.set(itemId, token);

      const isCurrent = () =>
        mountedRef.current &&
        activeUserIdRef.current === startUserId &&
        fullFetchEpochRef.current === startEpoch &&
        itemFetchTokensRef.current.get(itemId) === token;

      try {
        const [itemRes, summaryRes] = await Promise.all([
          supabase.from('items').select(ITEMS_SELECT).eq('id', itemId),
          supabase
            .from('item_accountability_summary')
            .select(ACCOUNTABILITY_SUMMARY_SELECT)
            .eq('item_id', itemId),
        ]);

        if (!isCurrent()) return;

        let resolvedItemRes: any = itemRes;
        if (resolvedItemRes.error && isMissingOptionalRelationError(resolvedItemRes.error)) {
          resolvedItemRes = await supabase.from('items').select(BASE_ITEMS_SELECT).eq('id', itemId);
        }

        if (!isCurrent()) return;

        if (resolvedItemRes.error) {
          void fetchItems();
          return;
        }

        const rows = Array.isArray(resolvedItemRes.data) ? resolvedItemRes.data : [];
        if (rows.length === 0) {
          // Item deleted or no longer visible under RLS: do not retain stale inaccessible state
          setItems((curr) => removeItemById(curr, itemId));
          return;
        }

        const summaryRow =
          !summaryRes.error && Array.isArray(summaryRes.data) ? summaryRes.data[0] : undefined;
        const mapped = normalizeDbItemRow(rows[0], summaryRow);
        setItems((curr) => upsertSortedItem(curr, mapped));
      } catch {
        if (isCurrent()) {
          void fetchItems();
        }
      }
    },
    [enabled, fetchItems, normalizeDbItemRow]
  );

  // Fetch leads
  const fetchLeads = useCallback(async (membersOverride?: TeamMember[]) => {
    if (!isSupabaseConfigured || !enabled || !canAccessLeads) {
      setLeads([]);
      return;
    }
    try {
      const { data, error: err } = await supabase
        .from('leads')
        .select('*')
        .order('lead_date', { ascending: false });

      if (err) {
        if (err.code === 'PGRST205' || err.message?.includes('schema cache')) {
          setDbTablesMissing(true);
        }
        throw err;
      }

      const metaCache = getLeadMetaCache();
      const memberList = membersOverride || teamMembers;

      setLeads(
        (data || []).map((l: any) => {
          const cached = metaCache[l.id] || {};
          const matchedProfile = l.owner_id ? memberList.find((m) => m.id === l.owner_id) : null;
          const resolvedOwner =
            l.owner_name ||
            cached.owner ||
            matchedProfile?.full_name ||
            '';

          // Authoritative status: if cached metadata has an explicit transition (e.g. On hold), prefer cached
          const resolvedStatus = cached.status || l.status || 'New';

          return {
            id: l.id,
            date: l.lead_date,
            createdAt: l.created_at || undefined,
            source: l.source,
            name: l.name,
            contact: l.contact || '',
            service: l.service || '',
            budget: l.budget || '',
            status: resolvedStatus,
            followUp: l.follow_up || cached.followUp || '',
            owner: resolvedOwner,
            ownerId: l.owner_id || cached.ownerId || matchedProfile?.id || null,
            holdReason: l.hold_reason || cached.holdReason || '',
            holdNotes: l.hold_notes || cached.holdNotes || '',
            previousStatus: l.previous_status || cached.previousStatus || '',
            resumeDate: l.resume_date || cached.resumeDate || '',
            activityLog: Array.isArray(l.activity_log) && l.activity_log.length > 0
              ? l.activity_log
              : (cached.activityLog || []),
          };
        })
      );
    } catch (e: any) {
      console.error('Failed to fetch leads:', e);
    }
  }, [enabled, canAccessLeads, teamMembers]);

  const fetchLeadSuggestions = useCallback(async () => {
    if (!isSupabaseConfigured || !enabled || !canAccessLeads) {
      setLeadSuggestions([]);
      return;
    }
    try {
      const { data, error: sugErr } = await (supabase.from('instagram_lead_suggestions') as any)
        .select('*')
        .eq('status', 'pending')
        .order('created_at', { ascending: false });

      if (sugErr) {
        if (
          isMissingOptionalRelationError(sugErr) ||
          sugErr.code === 'PGRST205' ||
          String(sugErr.message || '').toLowerCase().includes('schema cache')
        ) {
          setLeadSuggestions([]);
          return;
        }
        console.error('Error fetching Instagram lead suggestions:', sugErr);
        return;
      }

      const mapped: InstagramLeadSuggestion[] = (data || []).map((row: any) => ({
        id: row.id,
        sourceItemId: row.source_item_id ?? null,
        igCommentId: row.ig_comment_id,
        igUsername: row.ig_username,
        commentText: row.comment_text,
        postUrl: row.post_url ?? null,
        matchedKeyword: row.matched_keyword,
        status: (row.status || 'pending') as InstagramLeadSuggestion['status'],
        convertedLeadId: row.converted_lead_id ?? null,
        createdAt: row.created_at,
      }));
      setLeadSuggestions(mapped);
    } catch (e) {
      console.error('Failed to fetch Instagram lead suggestions:', e);
    }
  }, [enabled, canAccessLeads]);

  // Initial load gated strictly on authorized session and permissions
  useEffect(() => {
    if (!enabled || (isSupabaseConfigured && !userId)) {
      setItems([]);
      setLeads([]);
      setLeadSuggestions([]);
      setTeamMembers(defaultTeamMembers);
      setError(null);
      setDbTablesMissing(false);
      setIsLoaded(false);
      setLoading(false);
      return;
    }

    if (!isSupabaseConfigured) {
      setIsLoaded(true);
      setLoading(false);
      return;
    }

    let cancelled = false;

    async function loadAll() {
      setLoading(true);
      setIsLoaded(false);
      setError(null);
      try {
        const members = await fetchTeamMembers();
        if (cancelled) return;
        await Promise.all([
          fetchItems(),
          refreshMentionCandidates(),
          fetchReferenceLibrary(),
          canAccessLeads ? fetchLeads(members) : Promise.resolve(setLeads([])),
          canAccessLeads ? fetchLeadSuggestions() : Promise.resolve(setLeadSuggestions([])),
        ]);
      } catch {
        // Handled
      } finally {
        if (!cancelled) {
          setIsLoaded(true);
          setLoading(false);
        }
      }
    }
    loadAll();

    return () => {
      cancelled = true;
    };
  }, [userId, enabled, canAccessLeads, fetchItems, fetchTeamMembers, refreshMentionCandidates, fetchLeadSuggestions]);

  // Single deduplicated Realtime sync channel for item updates and live comment threads.
  // Note: `supabase_realtime` publishes `activity_events` and `item_comments` (not `items` or child tables).
  const activeSyncCommentItemRef = useRef<string | null>(null);
  const clearPendingCommentTimerRef = useRef<(() => void) | null>(null);
  const loadItemCommentsRef = useRef<(itemId: string) => Promise<ServiceResult<CommentItem[]>>>(
    async () => ({ ok: false, error: 'Not initialized.' })
  );

  const setActiveCommentItemId = useCallback((itemId: string | null) => {
    if (activeSyncCommentItemRef.current === itemId) return;
    activeSyncCommentItemRef.current = itemId;
    clearPendingCommentTimerRef.current?.();
    commentFetchGuardRef.current.invalidate();
  }, []);

  useEffect(() => {
    if (!enabled || !isSupabaseConfigured || !userId) return;

    let itemsTimer: ReturnType<typeof setTimeout> | null = null;
    const perItemTimers = new Map<string, ReturnType<typeof setTimeout>>();
    let commentTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingCommentItemId: string | null = null;

    const clearAllPerItemTimers = () => {
      for (const timer of perItemTimers.values()) {
        clearTimeout(timer);
      }
      perItemTimers.clear();
    };

    clearPendingCommentTimerRef.current = () => {
      pendingCommentItemId = null;
      if (commentTimer) {
        clearTimeout(commentTimer);
        commentTimer = null;
      }
    };

    const scheduleItemsRefresh = () => {
      if (itemsTimer) clearTimeout(itemsTimer);
      itemsTimer = setTimeout(() => {
        itemsTimer = null;
        void fetchItems();
      }, 500);
    };

    const scheduleTargetedItemRefresh = (itemId: string) => {
      const existingTimer = perItemTimers.get(itemId);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(() => {
        perItemTimers.delete(itemId);
        void fetchItemById(itemId);
      }, 500);
      perItemTimers.set(itemId, timer);
    };

    const scheduleCommentRefresh = (itemId: string) => {
      pendingCommentItemId = itemId;
      if (commentTimer) clearTimeout(commentTimer);
      commentTimer = setTimeout(() => {
        const target = pendingCommentItemId;
        pendingCommentItemId = null;
        commentTimer = null;
        if (target && activeSyncCommentItemRef.current === target) {
          void loadItemCommentsRef.current(target);
        }
      }, 250);
    };

    const reconnect = createRealtimeReconnectHandler(() => {
      if (itemsTimer) {
        clearTimeout(itemsTimer);
        itemsTimer = null;
      }
      clearAllPerItemTimers();
      void fetchItems();
      const openItemId = activeSyncCommentItemRef.current;
      if (openItemId) {
        if (commentTimer) {
          clearTimeout(commentTimer);
          commentTimer = null;
        }
        pendingCommentItemId = null;
        void loadItemCommentsRef.current(openItemId);
      }
    });

    const channel = supabase
      .channel(`studio:sync:${userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'activity_events' },
        (payload) => {
          const ev = payload.new as
            | { entity_type?: string | null; entity_id?: string | null; actor_id?: string | null }
            | undefined;
          const route = routeItemActivityEvent(ev, userId);
          if (route.action === 'targeted') {
            scheduleTargetedItemRefresh(route.itemId);
          } else if (route.action === 'full') {
            scheduleItemsRefresh();
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'item_comments' },
        (payload) => {
          const row = (payload.new || payload.old) as { item_id?: string | null } | undefined;
          const targetItemId = row?.item_id;
          if (!targetItemId) return;
          if (activeSyncCommentItemRef.current === targetItemId) {
            scheduleCommentRefresh(targetItemId);
          }
        }
      )
      .subscribe((status) => {
        reconnect.handleStatus(status);
      });

    return () => {
      reconnect.dispose();
      clearPendingCommentTimerRef.current = null;
      if (itemsTimer) clearTimeout(itemsTimer);
      clearAllPerItemTimers();
      if (commentTimer) clearTimeout(commentTimer);
      void supabase.removeChannel(channel);
    };
  }, [enabled, fetchItemById, fetchItems, userId]);

  // Mutations
  const updateItem = async (id: string, patch: Partial<Item>): Promise<{ ok: boolean; error?: string }> => {
    if (!enabled || !canWrite) {
      return { ok: false, error: 'You do not have permission to edit items.' };
    }

    if (patch.status === 'Approved') {
      return { ok: false, error: 'Items must be approved using the Approve action (approve_item RPC).' };
    }

    const previousItems = items;
    // Optimistic UI update
    setItems((curr) => curr.map((item) => (item.id === id ? { ...item, ...patch } : item)));

    if (!isSupabaseConfigured) return { ok: true };

    try {
      const dbPatch: any = {};
      if (patch.title !== undefined) dbPatch.title = patch.title;
      if (patch.type !== undefined) {
        dbPatch.content_type = patch.type;
      }
      if (patch.pillar !== undefined) dbPatch.pillar = patch.pillar;
      if (patch.goal !== undefined) dbPatch.goal = patch.goal;
      if (patch.date !== undefined) dbPatch.post_date = patch.date;
      if (patch.time !== undefined) dbPatch.post_time = patch.time;
      if (patch.status !== undefined) dbPatch.status = patch.status;
      if (patch.size !== undefined) dbPatch.size = patch.size;
      if (patch.priority !== undefined) dbPatch.priority = patch.priority;
      if (patch.brief !== undefined) dbPatch.brief = patch.brief;
      if (patch.verifyDate !== undefined) dbPatch.verify_date = patch.verifyDate;
      if (patch.dueDate !== undefined) dbPatch.due_date = patch.dueDate || null;
      if ('assigneeId' in patch) dbPatch.assignee_id = patch.assigneeId || null;

      if (Object.keys(dbPatch).length > 0) {
        const { error: updateErr } = await supabase.from('items').update(dbPatch).eq('id', id);
        if (updateErr) {
          console.error('Error updating item in Supabase:', updateErr);
          setItems(previousItems);
          return { ok: false, error: updateErr.message || 'Unable to update item.' };
        }
      }

      // Handle checklist updates if present
      if (patch.checklist) {
        const keepCheckIds = patch.checklist.map((c) => c.id).filter(Boolean) as string[];
        if (keepCheckIds.length > 0) {
          await supabase
            .from('item_checklist')
            .delete()
            .eq('item_id', id)
            .not('id', 'in', `(${keepCheckIds.join(',')})`);
        } else {
          await supabase
            .from('item_checklist')
            .delete()
            .eq('item_id', id);
        }

        for (let i = 0; i < patch.checklist.length; i++) {
          const c = patch.checklist[i];
          if (c.id) {
            await supabase
              .from('item_checklist')
              .update({ done: c.done, label: c.label, sort_order: i })
              .eq('id', c.id);
          } else {
            const { data } = await supabase
              .from('item_checklist')
              .insert({
                item_id: id,
                label: c.label,
                done: c.done,
                sort_order: i,
              })
              .select('id')
              .single();
            if (data) c.id = data.id;
          }
        }
      }

      // Handle references updates if present
      if (patch.references) {
        // Clean up references deleted in UI
        const keepIds = patch.references.map((r) => r.id).filter(Boolean) as string[];
        if (keepIds.length > 0) {
          await supabase
            .from('item_references')
            .delete()
            .eq('item_id', id)
            .not('id', 'in', `(${keepIds.join(',')})`);
        } else {
          await supabase
            .from('item_references')
            .delete()
            .eq('item_id', id);
        }

        // Upsert references
        for (let i = 0; i < patch.references.length; i++) {
          const r = patch.references[i];
          if (r.id) {
            await (supabase.from('item_references') as any)
              .update({
                label: r.label,
                url: r.url,
                instruction: r.instruction,
                ref_type: r.type,
                library_ref_id: r.libraryRefId ?? null,
                sort_order: i,
              })
              .eq('id', r.id);
          } else {
            const { data } = await (supabase.from('item_references') as any)
              .insert({
                item_id: id,
                label: r.label,
                url: r.url,
                instruction: r.instruction,
                ref_type: r.type,
                library_ref_id: r.libraryRefId ?? null,
                sort_order: i,
              })
              .select('id')
              .single();
            if (data) r.id = data.id;
          }
        }
      }

      // Handle shots updates if present
      if (patch.shots) {
        // Clean up shots deleted in UI
        const keepShotIds = patch.shots.map((s) => s.id).filter(Boolean) as string[];
        if (keepShotIds.length > 0) {
          await supabase
            .from('item_shots')
            .delete()
            .eq('item_id', id)
            .not('id', 'in', `(${keepShotIds.join(',')})`);
        } else {
          await supabase
            .from('item_shots')
            .delete()
            .eq('item_id', id);
        }

        for (let i = 0; i < patch.shots.length; i++) {
          const s = patch.shots[i];
          if (s.id) {
            await supabase
              .from('item_shots')
              .update({
                shot_order: s.order,
                visual: s.visual,
                text_on_screen: s.text,
                sort_order: i,
              })
              .eq('id', s.id);
          } else {
            const { data } = await supabase
              .from('item_shots')
              .insert({
                item_id: id,
                shot_order: s.order,
                visual: s.visual,
                text_on_screen: s.text,
                sort_order: i,
              })
              .select('id')
              .single();
            if (data) s.id = data.id;
          }
        }
      }
      return { ok: true };
    } catch (err: any) {
      console.error('Error updating item in Supabase:', err);
      setItems(previousItems);
      return { ok: false, error: err?.message || 'Unable to update item.' };
    }
  };

  const updateCopy = async (id: string, key: keyof Item['copy'], value: string) => {
    if (!enabled || !canWrite) return;

    setItems((curr) =>
      curr.map((item) =>
        item.id === id ? { ...item, copy: { ...item.copy, [key]: value } } : item
      )
    );

    if (!isSupabaseConfigured) return;

    const patch: Database['public']['Tables']['items']['Update'] = {};
    if (key === 'onScreen') patch.copy_on_screen = value;
    else if (key === 'caption') patch.copy_caption = value;
    else if (key === 'hashtags') patch.copy_hashtags = value;
    else if (key === 'cta') patch.copy_cta = value;
    else if (key === 'script') patch.copy_script = value;

    try {
      const { error: copyErr } = await supabase
        .from('items')
        .update(patch)
        .eq('id', id);
      if (copyErr) {
        console.error('Error updating copy in Supabase:', copyErr);
      }
    } catch (err) {
      console.error('Error updating copy in Supabase:', err);
    }
  };

  const createItem = async (preset?: Partial<Item>): Promise<Item | null> => {
    if (!enabled || !canWrite) return null;

    const defaultItem: Item = {
      id: `i${Date.now()}`,
      title: preset?.title || 'Untitled item',
      type: preset?.type || 'Reel',
      pillar: preset?.pillar || 'Proof',
      goal: preset?.goal || 'Build Trust',
      date: preset?.date || new Date().toISOString().slice(0, 10),
      time: '18:30',
      status: 'Idea',
      assignee: '',
      priority: preset?.priority || 'Normal',
      brief: preset?.brief || '',
      copy: { onScreen: '', caption: '', hashtags: '', cta: '', script: '' },
      references: [],
      shots: [{ order: '01', visual: '', text: '' }],
      specs: specMap[preset?.type || 'Reel'],
      assets: [],
      checklist: getChecklistForType(preset?.type || 'Reel').map((label) => ({ label, done: false })),
      comments: [],
    };

    const next = { ...defaultItem, ...preset };
    const taskTemplates = defaultTasksByContentType[next.type] || [];
    if (!next.tasks || next.tasks.length === 0) {
      next.tasks = taskTemplates.map((tpl, idx) => ({
        id: `task-${Date.now()}-${idx}`,
        itemId: next.id,
        roleLabel: tpl.roleLabel,
        assigneeId: null,
        status: 'pending' as ItemTaskStatus,
        isRequired: tpl.isRequired,
        sortOrder: idx,
        updatedBy: null,
        updatedAt: new Date().toISOString(),
      }));
    }

    if (!isSupabaseConfigured) {
      setItems((v) => [...v, next]);
      return next;
    }

    if (!userId) return null;

    try {
      const { data: created, error: createErr } = await supabase
        .from('items')
        .insert({
          title: next.title,
          content_type: next.type,
          pillar: next.pillar,
          goal: next.goal,
          post_date: next.date,
          post_time: next.time,
          due_date: next.dueDate || null,
          size: next.size ?? null,
          status: next.status,
          priority: next.priority,
          brief: next.brief,
          copy_on_screen: next.copy.onScreen,
          copy_caption: next.copy.caption,
          copy_hashtags: next.copy.hashtags,
          copy_cta: next.copy.cta,
          copy_script: next.copy.script,
          verify_date: next.verifyDate || false,
          created_by: userId,
          assignee_id: next.assigneeId || null,
        })
        .select()
        .single();

      if (createErr || !created) throw createErr || new Error('Item creation failed.');

      // Seed initial checklist specific to this content type
      const checksToInsert = getChecklistForType(created.content_type as ContentType).map((label, i) => ({
        item_id: created.id,
        label,
        done: false,
        sort_order: i,
      }));
      await supabase.from('item_checklist').insert(checksToInsert);

      // Seed initial shot
      await supabase.from('item_shots').insert({
        item_id: created.id,
        shot_order: '01',
        visual: '',
        text_on_screen: '',
        sort_order: 0,
      });

      // Seed default tasks for this content type
      const dbTaskTemplates = defaultTasksByContentType[created.content_type] || [];
      if (dbTaskTemplates.length > 0) {
        const tasksToInsert = dbTaskTemplates.map((tpl, idx) => ({
          item_id: created.id,
          role_label: tpl.roleLabel,
          status: 'pending',
          is_required: tpl.isRequired,
          sort_order: idx,
          updated_by: userId,
        }));
        const { data: insertedTasks, error: tasksErr } = await (supabase.from('item_tasks') as any)
          .insert(tasksToInsert)
          .select('*');
        if (!tasksErr && Array.isArray(insertedTasks)) {
          next.tasks = insertedTasks.map((t: any) => ({
            id: t.id,
            itemId: t.item_id,
            roleLabel: t.role_label,
            assigneeId: t.assignee_id ?? null,
            status: (t.status || 'pending') as ItemTaskStatus,
            isRequired: Boolean(t.is_required),
            sortOrder: Number(t.sort_order ?? 0),
            updatedBy: t.updated_by ?? null,
            updatedAt: t.updated_at,
          }));
        }
      }

      // Persist any references selected during item creation
      if (next.references.length > 0) {
        const refsToInsert = next.references.map((r, i) => ({
          item_id: created.id,
          label: r.label,
          url: r.url,
          instruction: r.instruction || '',
          ref_type: r.type || 'Inspiration',
          library_ref_id: r.libraryRefId ?? null,
          sort_order: i,
        }));
        const { data: insertedRefs } = await (supabase.from('item_references') as any)
          .insert(refsToInsert)
          .select('id');
        if (Array.isArray(insertedRefs)) {
          next.references = next.references.map((r, idx) => ({
            ...r,
            id: insertedRefs[idx]?.id ?? r.id,
          }));
        }
      }

      next.id = created.id;
      next.dueDate = (created as any).due_date ?? null;
      next.originalDueDate = (created as any).original_due_date ?? null;
      setItems((v) => [...v, next]);
      return next;
    } catch (e) {
      console.error('Error creating item in Supabase:', e);
      throw e;
    }
  };

  const deleteItem = async (itemId: string) => {
    if (!enabled || !canDelete) {
      throw new Error('Unauthorized: delete permission required.');
    }
    if (!isSupabaseConfigured || !userId) {
      setItems((curr) => curr.filter((i) => i.id !== itemId));
      return;
    }
    try {
      const { error } = await supabase.from('items').delete().eq('id', itemId);
      if (error) {
        console.error('Error deleting item from Supabase:', error);
        throw error;
      }
      setItems((curr) => curr.filter((i) => i.id !== itemId));
    } catch (e) {
      console.error('Error deleting item from Supabase:', e);
      throw e;
    }
  };

  const loadItemComments = useCallback(
    async (itemId: string): Promise<ServiceResult<CommentItem[]>> => {
      activeSyncCommentItemRef.current = itemId;
      if (!enabled) {
        return { ok: false, error: 'Studio access is disabled.' };
      }
      if (!isSupabaseConfigured || !userId) {
        const existing = itemsRef.current.find((i) => i.id === itemId)?.comments ?? [];
        return { ok: true, data: existing };
      }
      const reqToken = commentFetchGuardRef.current.next();
      const res = await fetchComments(supabase, { itemId });
      if (
        !commentFetchGuardRef.current.isLatest(reqToken) ||
        activeSyncCommentItemRef.current !== itemId
      ) {
        return { ok: false, error: 'Comment refresh superseded.' };
      }
      if (res.ok) {
        setItems((curr) =>
          curr.map((i) => (i.id === itemId ? { ...i, comments: res.data } : i))
        );
      }
      return res;
    },
    [enabled, userId]
  );

  loadItemCommentsRef.current = loadItemComments;

  const addComment = async (
    itemId: string,
    text: string,
    authorName = 'Team member',
    mentionedIds?: string[],
    selectedMentions?: SelectedMention[]
  ): Promise<ServiceResult<CommentItem>> => {
    if (!enabled || !canComment) {
      return { ok: false, error: 'Not authorized to comment.' };
    }

    const bodyCheck = validateCommentBody(text);
    if (!bodyCheck.ok) {
      return { ok: false, error: bodyCheck.error };
    }

    if (!isSupabaseConfigured || !userId) {
      const demoComment: CommentItem = {
        id: `demo-comment-${Date.now()}`,
        itemId,
        authorId: userId ?? null,
        author: authorName,
        text: bodyCheck.trimmed,
        time: 'Just now',
        createdAt: new Date().toISOString(),
        deletedAt: null,
        mentions: (selectedMentions || []).map((m) => ({
          mentionedId: m.id,
          fullName: m.fullName,
        })),
      };
      setItems((curr) =>
        curr.map((i) => (i.id === itemId ? { ...i, comments: [...i.comments, demoComment] } : i))
      );
      return { ok: true, data: demoComment };
    }

    const res = await createComment(supabase, {
      itemId,
      body: bodyCheck.trimmed,
      mentionedIds,
      selectedMentions,
      activeCandidates: mentionCandidates,
      candidatesError: mentionCandidatesError,
    });
    if (!res.ok) {
      return res;
    }

    setItems((curr) =>
      curr.map((i) => (i.id === itemId ? { ...i, comments: [...i.comments, res.data] } : i))
    );
    return res;
  };

  const editComment = async (
    itemId: string,
    commentId: string,
    text: string,
    mentionedIds?: string[],
    selectedMentions?: SelectedMention[]
  ): Promise<ServiceResult<CommentItem>> => {
    if (!enabled || !canComment) {
      return { ok: false, error: 'Not authorized to edit comments.' };
    }

    const existing = items
      .find((i) => i.id === itemId)
      ?.comments.find((c) => c.id === commentId);
    if (existing?.deletedAt) {
      return { ok: false, error: 'Deleted comments cannot be edited.' };
    }

    if (!isSupabaseConfigured || !userId) {
      const bodyCheck = validateCommentBody(text);
      if (!bodyCheck.ok) return { ok: false, error: bodyCheck.error };
      const updated: CommentItem = {
        ...(existing || { author: 'Team member', time: 'Now' }),
        id: commentId,
        text: bodyCheck.trimmed,
        updatedAt: new Date().toISOString(),
        mentions: (selectedMentions || []).map((m) => ({
          mentionedId: m.id,
          fullName: m.fullName,
        })),
      };
      setItems((curr) =>
        curr.map((i) =>
          i.id === itemId
            ? { ...i, comments: i.comments.map((c) => (c.id === commentId ? updated : c)) }
            : i
        )
      );
      return { ok: true, data: updated };
    }

    const res = await editCommentService(supabase, {
      commentId,
      body: text,
      deletedAt: existing?.deletedAt ?? null,
      mentionedIds,
      selectedMentions,
      activeCandidates: mentionCandidates,
      candidatesError: mentionCandidatesError,
    });
    if (!res.ok) return res;

    setItems((curr) =>
      curr.map((i) =>
        i.id === itemId
          ? { ...i, comments: i.comments.map((c) => (c.id === commentId ? res.data : c)) }
          : i
      )
    );
    return res;
  };

  const deleteComment = async (
    itemId: string,
    commentId: string
  ): Promise<ServiceResult<CommentItem>> => {
    if (!enabled || !canComment) {
      return { ok: false, error: 'Not authorized to delete comments.' };
    }

    const existing = items
      .find((i) => i.id === itemId)
      ?.comments.find((c) => c.id === commentId);
    if (existing?.deletedAt) {
      return { ok: false, error: 'Comment has already been deleted.' };
    }

    if (!isSupabaseConfigured || !userId) {
      const deleted: CommentItem = {
        ...(existing || { author: 'Team member', time: 'Now' }),
        id: commentId,
        text: '[Comment deleted]',
        deletedAt: new Date().toISOString(),
        deletedBy: userId ?? null,
        mentions: [],
      };
      setItems((curr) =>
        curr.map((i) =>
          i.id === itemId
            ? { ...i, comments: i.comments.map((c) => (c.id === commentId ? deleted : c)) }
            : i
        )
      );
      return { ok: true, data: deleted };
    }

    const res = await softDeleteComment(supabase, {
      commentId,
      deletedAt: existing?.deletedAt ?? null,
    });
    if (!res.ok) return res;

    setItems((curr) =>
      curr.map((i) =>
        i.id === itemId
          ? { ...i, comments: i.comments.map((c) => (c.id === commentId ? res.data : c)) }
          : i
      )
    );
    return res;
  };

  const updateLead = async (leadId: string, patch: Partial<Lead>) => {
    if (!enabled || !canAccessLeads || !canWrite) {
      throw new Error('Unauthorized: lead update permission required.');
    }

    const cachePayload: Partial<Lead> = {
      ...(patch.status !== undefined && { status: patch.status }),
      ...(patch.previousStatus !== undefined && { previousStatus: patch.previousStatus }),
      ...(patch.owner !== undefined && { owner: patch.owner }),
      ...(patch.ownerId !== undefined && { ownerId: patch.ownerId }),
      ...(patch.holdReason !== undefined && { holdReason: patch.holdReason }),
      ...(patch.holdNotes !== undefined && { holdNotes: patch.holdNotes }),
      ...(patch.resumeDate !== undefined && { resumeDate: patch.resumeDate }),
      ...(patch.followUp !== undefined && { followUp: patch.followUp }),
      ...(patch.activityLog !== undefined && { activityLog: patch.activityLog }),
    };

    if (!isSupabaseConfigured) {
      saveLeadMetaCache(leadId, cachePayload);
      setLeads((curr) => curr.map((l) => (l.id === leadId ? { ...l, ...patch } : l)));
      return;
    }

    const isUUID = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    // Non-UUID local lead record: only allowed when tables are missing
    if (!isUUID(leadId)) {
      if (!dbTablesMissing) {
        throw new Error('Invalid lead identifier.');
      }
      saveLeadMetaCache(leadId, cachePayload);
      setLeads((curr) => curr.map((l) => (l.id === leadId ? { ...l, ...patch } : l)));
      return;
    }

    const dbPatch: any = {};
    if (patch.date !== undefined) dbPatch.lead_date = patch.date;
    if (patch.source !== undefined) dbPatch.source = patch.source;
    if (patch.name !== undefined) dbPatch.name = patch.name;
    if (patch.contact !== undefined) dbPatch.contact = patch.contact;
    if (patch.service !== undefined) dbPatch.service = patch.service;
    if (patch.budget !== undefined) dbPatch.budget = patch.budget;
    if (patch.status !== undefined) dbPatch.status = patch.status;
    if (patch.followUp !== undefined) dbPatch.follow_up = patch.followUp || null;
    if (patch.owner !== undefined) dbPatch.owner_name = patch.owner;
    if (isUUID(patch.ownerId)) dbPatch.owner_id = patch.ownerId;
    if (patch.holdReason !== undefined) dbPatch.hold_reason = patch.holdReason || null;
    if (patch.holdNotes !== undefined) dbPatch.hold_notes = patch.holdNotes || null;
    if (patch.previousStatus !== undefined) dbPatch.previous_status = patch.previousStatus || null;
    if (patch.resumeDate !== undefined) dbPatch.resume_date = patch.resumeDate || null;
    if (patch.activityLog !== undefined) dbPatch.activity_log = patch.activityLog;

    try {
      const { error } = await supabase.from('leads').update(dbPatch).eq('id', leadId);
      if (error) {
        // Fallback if extended columns are not yet applied via migration
        if (error.code === '42703' || error.message?.includes('column')) {
          const basicPatch: any = {};
          if (patch.date !== undefined) basicPatch.lead_date = patch.date;
          if (patch.source !== undefined) basicPatch.source = patch.source;
          if (patch.name !== undefined) basicPatch.name = patch.name;
          if (patch.contact !== undefined) basicPatch.contact = patch.contact;
          if (patch.service !== undefined) basicPatch.service = patch.service;
          if (patch.budget !== undefined) basicPatch.budget = patch.budget;
          if (patch.status !== undefined) basicPatch.status = patch.status;
          if (patch.followUp !== undefined) basicPatch.follow_up = patch.followUp || null;
          if (isUUID(patch.ownerId)) basicPatch.owner_id = patch.ownerId;
          const retry = await supabase.from('leads').update(basicPatch).eq('id', leadId);
          if (retry.error) {
            console.error('Database update failed on fallback:', retry.error);
            throw retry.error;
          }
        } else {
          console.error('Error updating lead in Supabase:', error);
          throw error;
        }
      }

      saveLeadMetaCache(leadId, cachePayload);
      setLeads((curr) => curr.map((l) => (l.id === leadId ? { ...l, ...patch } : l)));
    } catch (e: any) {
      console.error('Error updating lead in Supabase:', e);
      throw e;
    }
  };

  const addLead = async (input: NewLeadInput) => {
    if (!enabled || !canAccessLeads || !canWrite) return null;

    const validation = validateNewLeadForm(input);
    if (!validation.valid || !validation.sanitized) {
      const firstError =
        validation.errors.name || validation.errors.contact || validation.errors.source || 'Invalid lead input.';
      throw new Error(firstError);
    }

    const sanitized = validation.sanitized;
    const isUUID = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    const actionBase = sanitized.owner
      ? `Lead created and assigned to ${sanitized.owner}`
      : 'Lead created';
    const activityLog: LeadActivity[] = [
      {
        id: `act_${Date.now()}`,
        timestamp: new Date().toISOString(),
        author: sanitized.createdBy || 'System',
        action: sanitized.notes ? `${actionBase} — ${sanitized.notes}` : actionBase,
        type: 'note',
      },
    ];

    const newLead: Lead = {
      id: `l${Date.now()}`,
      date: getLocalTodayDate(),
      createdAt: new Date().toISOString(),
      source: sanitized.source,
      name: sanitized.name,
      contact: sanitized.contact,
      service: sanitized.service || '',
      budget: sanitized.budget || '',
      status: 'New',
      followUp: '',
      owner: sanitized.owner || '',
      ownerId: isUUID(sanitized.ownerId) ? sanitized.ownerId : isUUID(userId) ? userId : null,
      holdReason: '',
      resumeDate: '',
      activityLog,
    };

    if (!isSupabaseConfigured) {
      saveLeadMetaCache(newLead.id, {
        owner: newLead.owner,
        ownerId: newLead.ownerId,
        holdReason: newLead.holdReason,
        resumeDate: newLead.resumeDate,
        activityLog: newLead.activityLog,
      });
      setLeads((curr) => [...curr, newLead]);
      return newLead;
    }

    if (!userId) return null;

    try {
      const insertPayload: any = {
        lead_date: newLead.date,
        source: newLead.source,
        name: newLead.name,
        contact: newLead.contact,
        service: newLead.service,
        budget: newLead.budget,
        status: 'New',
        owner_id: newLead.ownerId || userId,
        activity_log: newLead.activityLog,
      };

      let { data, error: insertErr } = await supabase
        .from('leads')
        .insert(insertPayload)
        .select('id, created_at, lead_date')
        .single();

      if (insertErr && (insertErr.code === '42703' || insertErr.message?.includes('column'))) {
        delete insertPayload.activity_log;
        const retry = await supabase
          .from('leads')
          .insert(insertPayload)
          .select('id, created_at, lead_date')
          .single();
        data = retry.data;
        insertErr = retry.error;
      }

      if (insertErr) {
        console.error('Error adding lead in Supabase:', insertErr);
        if (insertErr.code === 'PGRST205' || insertErr.message?.includes('schema cache')) {
          setDbTablesMissing(true);
        }
        throw insertErr;
      }

      const persistedLead = data
        ? {
            ...newLead,
            id: data.id,
            date: (data as any).lead_date || newLead.date,
            createdAt: (data as any).created_at || newLead.createdAt,
          }
        : newLead;
      saveLeadMetaCache(persistedLead.id, {
        owner: persistedLead.owner,
        ownerId: persistedLead.ownerId,
        holdReason: persistedLead.holdReason,
        resumeDate: persistedLead.resumeDate,
        activityLog: persistedLead.activityLog,
      });
      setLeads((curr) => [persistedLead, ...curr]);
      return persistedLead;
    } catch (e) {
      console.error('Error adding lead in Supabase:', e);
      throw e;
    }
  };

  const deleteLead = async (leadId: string) => {
    if (!enabled || !canAccessLeads || !canDelete) {
      throw new Error('Unauthorized: lead delete permission required.');
    }

    if (!isSupabaseConfigured) {
      setLeads((curr) => curr.filter((l) => l.id !== leadId));
      return;
    }

    try {
      const { error } = await supabase.from('leads').delete().eq('id', leadId);
      if (error) {
        console.error('Error deleting lead from Supabase:', error);
        throw error;
      }
      setLeads((curr) => curr.filter((l) => l.id !== leadId));
    } catch (e) {
      console.error('Error deleting lead from Supabase:', e);
      throw e;
    }
  };

  const scanLeadComments = async (): Promise<{
    ok: boolean;
    status?: string;
    inserted?: number;
    scanned?: number;
    error?: string;
  }> => {
    if (!enabled || !canAccessLeads || !canWrite) {
      return { ok: false, error: 'Unauthorized: lead write permission required.' };
    }
    if (!isSupabaseConfigured) {
      return {
        ok: false,
        status: 'not_configured',
        error: 'Demo mode: Meta Graph API comment scanning is not connected.',
      };
    }
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) {
      return { ok: false, error: 'Sign in required to scan Instagram comments.' };
    }
    const response = await fetch('/api/instagram/sync-lead-comments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const result = await response.json().catch(() => ({
      ok: false,
      status: 'error',
      error: `Lead comment sync endpoint returned HTTP ${response.status}.`,
    }));
    await fetchLeadSuggestions();
    return result;
  };

  const addSuggestionToLeads = async (suggestionId: string): Promise<Lead | null> => {
    if (!enabled || !canAccessLeads || !canWrite) {
      throw new Error('Unauthorized: lead write permission required.');
    }
    const suggestion = leadSuggestions.find((s) => s.id === suggestionId);
    if (!suggestion) {
      throw new Error('Lead suggestion not found.');
    }
    const createdLead = await addLead({
      name: `@${suggestion.igUsername}`,
      contact: `instagram.com/${suggestion.igUsername}`,
      source: 'Organic',
      notes: `IG comment (${suggestion.matchedKeyword}): "${suggestion.commentText}"${suggestion.postUrl ? ` — ${suggestion.postUrl}` : ''}`,
    });
    if (!createdLead) return null;

    if (isSupabaseConfigured) {
      const { error: updErr } = await (supabase.from('instagram_lead_suggestions') as any)
        .update({ status: 'added', converted_lead_id: createdLead.id })
        .eq('id', suggestionId);
      if (updErr && !isMissingOptionalRelationError(updErr)) {
        console.error('Error marking lead suggestion as added:', updErr);
      }
    }
    setLeadSuggestions((prev) => prev.filter((s) => s.id !== suggestionId));
    return createdLead;
  };

  const dismissLeadSuggestion = async (suggestionId: string): Promise<void> => {
    if (!enabled || !canAccessLeads || !canWrite) {
      throw new Error('Unauthorized: lead write permission required.');
    }
    if (isSupabaseConfigured) {
      const { error: updErr } = await (supabase.from('instagram_lead_suggestions') as any)
        .update({ status: 'dismissed' })
        .eq('id', suggestionId);
      if (updErr && !isMissingOptionalRelationError(updErr)) {
        console.error('Error dismissing lead suggestion:', updErr);
        throw updErr;
      }
    }
    setLeadSuggestions((prev) => prev.filter((s) => s.id !== suggestionId));
  };

  const uploadAsset = async (itemId: string, file: File, versionLabel: string) => {
    if (!enabled || !canWrite) {
      throw new Error('Unauthorized: write permission required.');
    }
    try {
      const result = await uploadAssetFile(itemId, file, versionLabel, userId);
      const newAsset = {
        id: result.id,
        name: result.name,
        version: result.version,
        asset_type: 'upload' as const,
        external_url: null,
        provider: null,
        storage_path: result.storage_path,
        file_size: result.file_size,
        mime_type: result.mime_type,
        uploaded_at: result.uploaded_at,
      };

      setItems((curr) =>
        curr.map((i) => (i.id === itemId ? { ...i, assets: [...i.assets, newAsset] } : i))
      );
      return newAsset;
    } catch (err) {
      console.error('Upload failed:', err);
      throw err;
    }
  };

  const addExternalAsset = async (
    itemId: string,
    input: { url: string; label?: string; version: string }
  ) => {
    if (!enabled || !canWrite) {
      throw new Error('Unauthorized: write permission required.');
    }
    const result = await addExternalAssetLink(itemId, {
      url: input.url,
      label: input.label,
      versionLabel: input.version,
      userId,
    });
    const newAsset = {
      id: result.id,
      name: result.name,
      version: result.version,
      asset_type: 'external_link' as const,
      external_url: result.external_url ?? input.url,
      provider: result.provider ?? 'google_drive',
      storage_path: null,
      file_size: null,
      mime_type: null,
      uploaded_at: result.uploaded_at,
    };
    setItems((curr) =>
      curr.map((i) => (i.id === itemId ? { ...i, assets: [...i.assets, newAsset] } : i))
    );
    return newAsset;
  };

  const removeAsset = async (itemId: string, assetId: string, storagePath?: string | null) => {
    if (!enabled || !canDelete) {
      throw new Error('Unauthorized: delete permission required.');
    }
    try {
      if (assetId) {
        await deleteAssetFile(assetId, storagePath);
      }
      setItems((curr) =>
        curr.map((i) =>
          i.id === itemId
            ? { ...i, assets: i.assets.filter((a) => a.id !== assetId) }
            : i
        )
      );
    } catch (err) {
      console.error('Delete asset failed:', err);
      throw err;
    }
  };

  return {
    items,
    setItems,
    leads,
    setLeads,
    loading,
    error,
    dbTablesMissing,
    isLoaded,
    updateItem,
    approveItem: async (
      id: string
    ): Promise<{ ok: boolean; error?: string; rewardIssued?: boolean; basePoints?: number; ontimePoints?: number }> => {
      if (!enabled) return { ok: false, error: 'Authentication required to approve items.' };
      if (!isSupabaseConfigured) {
        setItems((curr) =>
          curr.map((item) =>
            item.id === id
              ? {
                  ...item,
                  status: 'Approved',
                  hasBeenApprovedOnce: true,
                  approvalCount: (item.approvalCount || 0) + 1,
                }
              : item
          )
        );
        return { ok: true, rewardIssued: true, basePoints: 0, ontimePoints: 0 };
      }
      const { data, error: rpcErr } = await supabase.rpc('approve_item', { p_item_id: id });
      if (rpcErr) {
        return { ok: false, error: rpcErr.message || 'Unable to approve item.' };
      }
      const row = Array.isArray(data) ? data[0] : data;
      await fetchItems();
      return {
        ok: true,
        rewardIssued: Boolean(row?.reward_issued),
        basePoints: Number(row?.base_points || 0),
        ontimePoints: Number(row?.ontime_points || 0),
      };
    },
    addItemTask: async (
      itemId: string,
      input: { roleLabel: string; assigneeId?: string | null; isRequired?: boolean }
    ) => {
      const roleLabel = input.roleLabel.trim();
      if (!roleLabel) throw new Error('Role / task label is required.');
      const nextSort = (items.find((i) => i.id === itemId)?.tasks?.length || 0) + 1;
      if (!isSupabaseConfigured) {
        const mockTask: ItemTask = {
          id: `task-${Date.now()}`,
          itemId,
          roleLabel,
          assigneeId: input.assigneeId || null,
          status: 'pending',
          isRequired: input.isRequired !== false,
          sortOrder: nextSort,
          updatedAt: new Date().toISOString(),
        };
        setItems((prev) =>
          prev.map((it) => (it.id === itemId ? { ...it, tasks: [...(it.tasks || []), mockTask] } : it))
        );
        return mockTask;
      }
      const { data: userRes } = await supabase.auth.getUser();
      const { data, error: insErr } = await supabase
        .from('item_tasks')
        .insert({
          item_id: itemId,
          role_label: roleLabel,
          assignee_id: input.assigneeId || null,
          status: 'pending',
          is_required: input.isRequired !== false,
          sort_order: nextSort,
          updated_by: userRes.user?.id ?? null,
        })
        .select('*')
        .single();
      if (insErr) throw insErr;
      await fetchItems();
      return {
        id: data.id,
        itemId: data.item_id,
        roleLabel: data.role_label,
        assigneeId: data.assignee_id,
        status: data.status as ItemTaskStatus,
        isRequired: Boolean(data.is_required),
        sortOrder: Number(data.sort_order ?? 0),
        updatedBy: data.updated_by,
        updatedAt: data.updated_at,
      } satisfies ItemTask;
    },
    updateItemTask: async (
      itemId: string,
      taskId: string,
      patch: { status?: ItemTaskStatus; assigneeId?: string | null; roleLabel?: string; isRequired?: boolean }
    ) => {
      if (!isSupabaseConfigured) {
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  tasks: (it.tasks || []).map((t) =>
                    t.id === taskId ? { ...t, ...patch, updatedAt: new Date().toISOString() } : t
                  ),
                }
              : it
          )
        );
        return;
      }
      const { data: userRes } = await supabase.auth.getUser();
      const dbPatch: Database['public']['Tables']['item_tasks']['Update'] = {
        updated_by: userRes.user?.id ?? null,
        updated_at: new Date().toISOString(),
      };
      if (patch.status !== undefined) dbPatch.status = patch.status;
      if (patch.assigneeId !== undefined) dbPatch.assignee_id = patch.assigneeId;
      if (patch.roleLabel !== undefined) dbPatch.role_label = patch.roleLabel.trim();
      if (patch.isRequired !== undefined) dbPatch.is_required = patch.isRequired;
      const { error: updErr } = await supabase.from('item_tasks').update(dbPatch).eq('id', taskId);
      if (updErr) throw updErr;
      await fetchItems();
    },
    deleteItemTask: async (itemId: string, taskId: string) => {
      if (!isSupabaseConfigured) {
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? { ...it, tasks: (it.tasks || []).filter((t) => t.id !== taskId) }
              : it
          )
        );
        return;
      }
      const { error: delErr } = await supabase.from('item_tasks').delete().eq('id', taskId);
      if (delErr) throw delErr;
      await fetchItems();
    },
    scheduleItem: async (
      itemId: string,
      input: {
        scheduledAt: string;
        scheduledTimezone: string;
        schedulingMethod: SchedulingMethod;
        publisherId?: string | null;
        reason?: string;
      }
    ) => {
      const localParts = utcIsoToLocalDateTimeInZone(input.scheduledAt, input.scheduledTimezone);
      if (!isSupabaseConfigured) {
        const histEntry: ScheduleHistoryEntry = {
          id: `sched-${Date.now()}`,
          itemId,
          scheduledAt: input.scheduledAt,
          scheduledTimezone: input.scheduledTimezone,
          schedulingMethod: input.schedulingMethod,
          publisherId: input.publisherId || null,
          reason: input.reason?.trim() || null,
          actorId: null,
          createdAt: new Date().toISOString(),
        };
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  status: 'Scheduled',
                  date: localParts.date || it.date,
                  time: localParts.time || it.time,
                  scheduledAt: input.scheduledAt,
                  scheduledTimezone: input.scheduledTimezone,
                  schedulingMethod: input.schedulingMethod,
                  publisherId: input.publisherId || null,
                  publishingFailureReason: null,
                  scheduleHistory: [histEntry, ...(it.scheduleHistory || [])],
                }
              : it
          )
        );
        return;
      }
      const { data: userRes } = await supabase.auth.getUser();
      const { error: itemErr } = await supabase
        .from('items')
        .update({
          status: 'Scheduled',
          post_date: localParts.date || undefined,
          post_time: localParts.time || undefined,
          scheduled_at: input.scheduledAt,
          scheduled_timezone: input.scheduledTimezone,
          scheduling_method: input.schedulingMethod,
          publisher_id: input.publisherId || null,
          publishing_failure_reason: null,
        })
        .eq('id', itemId);
      if (itemErr) throw itemErr;

      const { error: histErr } = await supabase.from('item_schedule_history').insert({
        item_id: itemId,
        scheduled_at: input.scheduledAt,
        scheduled_timezone: input.scheduledTimezone,
        scheduling_method: input.schedulingMethod,
        publisher_id: input.publisherId || null,
        reason: input.reason?.trim() || null,
        actor_id: userRes.user?.id ?? null,
      });
      if (histErr) throw histErr;
      await fetchItems();
    },
    reportPublishingFailure: async (itemId: string, reason: string) => {
      const cleanReason = reason.trim();
      if (!cleanReason) throw new Error('Failure reason is required.');
      if (!isSupabaseConfigured) {
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? { ...it, status: 'Publishing Failed', publishingFailureReason: cleanReason }
              : it
          )
        );
        return;
      }
      const { error: updErr } = await supabase
        .from('items')
        .update({
          status: 'Publishing Failed',
          publishing_failure_reason: cleanReason,
        })
        .eq('id', itemId);
      if (updErr) throw updErr;
      await fetchItems();
    },
    confirmPublication: async (
      itemId: string,
      input: { actualPublishedAt: string; publishedUrl?: string; reason?: string }
    ) => {
      const target = items.find((i) => i.id === itemId);
      const urlRequired = doesContentTypeRequirePublishedUrl(target?.type);
      const urlCheck = validatePublishedUrl(input.publishedUrl || '', { required: urlRequired });
      if (!urlCheck.ok) {
        throw new Error(urlCheck.error);
      }
      if (!isSupabaseConfigured) {
        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== itemId) return it;
            const nextHistory = urlCheck.url
              ? [
                  {
                    id: `url-${Date.now()}`,
                    itemId,
                    publishedUrl: urlCheck.url,
                    reason: input.reason?.trim() || 'Initial publication confirmation',
                    actorId: null,
                    createdAt: new Date().toISOString(),
                  },
                  ...(it.urlHistory || []),
                ]
              : it.urlHistory || [];
            return {
              ...it,
              status: 'Posted',
              actualPublishedAt: input.actualPublishedAt,
              publishedUrl: urlCheck.url,
              publishingFailureReason: null,
              urlHistory: nextHistory,
            };
          })
        );
        return;
      }
      const { data: userRes } = await supabase.auth.getUser();
      const { error: itemErr } = await supabase
        .from('items')
        .update({
          status: 'Posted',
          actual_published_at: input.actualPublishedAt,
          confirmed_by: userRes.user?.id ?? null,
          published_url: urlCheck.url,
          publishing_failure_reason: null,
        })
        .eq('id', itemId);
      if (itemErr) throw itemErr;

      if (urlCheck.url) {
        const { error: urlErr } = await supabase.from('item_url_history').insert({
          item_id: itemId,
          published_url: urlCheck.url,
          reason: input.reason?.trim() || 'Initial publication confirmation',
          actor_id: userRes.user?.id ?? null,
        });
        if (urlErr) throw urlErr;

        if (extractInstagramShortcode(urlCheck.url)) {
          try {
            const { data: sessionData } = await supabase.auth.getSession();
            const token = sessionData.session?.access_token;
            if (token) {
              await fetch('/api/instagram/sync', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ itemId, publishedUrl: urlCheck.url }),
              });
            }
          } catch {
            // Non-blocking: publication confirmation succeeds even if Meta Graph API sync is not yet configured
          }
        }
      }
      await fetchItems();
    },
    updatePublishedUrl: async (
      itemId: string,
      input: { publishedUrl: string; reason: string }
    ) => {
      const cleanReason = input.reason.trim();
      if (cleanReason.length < 3) {
        throw new Error('Please provide a reason for updating the published URL (min 3 chars).');
      }
      const urlCheck = validatePublishedUrl(input.publishedUrl, { required: true });
      if (!urlCheck.ok || !urlCheck.url) {
        throw new Error(urlCheck.ok ? 'Published URL is required.' : urlCheck.error);
      }
      if (!isSupabaseConfigured) {
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  publishedUrl: urlCheck.url,
                  urlHistory: [
                    {
                      id: `url-${Date.now()}`,
                      itemId,
                      publishedUrl: urlCheck.url!,
                      reason: cleanReason,
                      actorId: null,
                      createdAt: new Date().toISOString(),
                    },
                    ...(it.urlHistory || []),
                  ],
                }
              : it
          )
        );
        return;
      }
      const { data: userRes } = await supabase.auth.getUser();
      const { error: itemErr } = await supabase
        .from('items')
        .update({ published_url: urlCheck.url })
        .eq('id', itemId);
      if (itemErr) throw itemErr;

      const { error: urlErr } = await supabase.from('item_url_history').insert({
        item_id: itemId,
        published_url: urlCheck.url,
        reason: cleanReason,
        actor_id: userRes.user?.id ?? null,
      });
      if (urlErr) throw urlErr;
      if (extractInstagramShortcode(urlCheck.url)) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const token = sessionData.session?.access_token;
          if (token) {
            await fetch('/api/instagram/sync', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ itemId, publishedUrl: urlCheck.url }),
            });
          }
        } catch {
          // Non-blocking: URL update succeeds even if Meta Graph API sync is not yet configured
        }
      }
      await fetchItems();
    },
    syncInstagramMetrics: async (itemId: string, overrideUrl?: string) => {
      if (!isSupabaseConfigured) {
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  metricsSyncStatus: 'not_configured',
                  metricsSyncError: 'Connect Supabase & Meta Graph API credentials for automatic sync.',
                }
              : it
          )
        );
        return { ok: false, status: 'not_configured', error: 'Demo mode: Meta Graph API not connected.' };
      }
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) {
        return { ok: false, status: 'error', error: 'Sign in required to sync Instagram metrics.' };
      }
      const response = await fetch('/api/instagram/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ itemId, publishedUrl: overrideUrl }),
      });
      const result = await response.json().catch(() => ({
        ok: false,
        status: 'error',
        error: `Sync endpoint returned HTTP ${response.status} (non-JSON response).`,
      }));
      await fetchItems();
      return result as { ok: boolean; status?: string; error?: string };
    },
    stageMediaForPublish: async (
      itemId: string,
      input: { driveUrl?: string; file?: File }
    ): Promise<{ ok: boolean; stagedMediaUrl?: string; stagedMediaPath?: string; error?: string }> => {
      if (!enabled || !canWrite) {
        return { ok: false, error: 'Unauthorized: write permission required.' };
      }
      if (!isSupabaseConfigured) {
        if (input.file) {
          const mockPath = `${itemId}/${Date.now()}-${input.file.name}`;
          const mockUrl = `https://demo.local/publish-staging/${mockPath}`;
          setItems((prev) =>
            prev.map((it) =>
              it.id === itemId ? { ...it, stagedMediaUrl: mockUrl, stagedMediaPath: mockPath } : it
            )
          );
          return { ok: true, stagedMediaUrl: mockUrl, stagedMediaPath: mockPath };
        }
        if (input.driveUrl?.trim()) {
          const driveUrl = input.driveUrl.trim();
          setItems((prev) =>
            prev.map((it) =>
              it.id === itemId
                ? { ...it, stagedMediaUrl: driveUrl, stagedMediaPath: 'demo-drive-staged' }
                : it
            )
          );
          return { ok: true, stagedMediaUrl: driveUrl, stagedMediaPath: 'demo-drive-staged' };
        }
        return { ok: false, error: 'Provide either a file or a Google Drive URL.' };
      }

      if (input.file) {
        const storagePath = `${itemId}/${Date.now()}-${input.file.name}`;
        const { error: uploadErr } = await supabase.storage
          .from('publish-staging')
          .upload(storagePath, input.file, {
            contentType: input.file.type || undefined,
            upsert: true,
          });
        if (uploadErr) {
          return { ok: false, error: uploadErr.message || 'Failed to upload media to publish-staging.' };
        }
        const { data: urlData } = supabase.storage.from('publish-staging').getPublicUrl(storagePath);
        const publicUrl = urlData?.publicUrl;
        if (!publicUrl) {
          return { ok: false, error: 'Failed to resolve public URL for staged media.' };
        }
        const { error: updErr } = await supabase
          .from('items')
          .update({ staged_media_url: publicUrl, staged_media_path: storagePath } as any)
          .eq('id', itemId);
        if (updErr) {
          return { ok: false, error: updErr.message || 'Failed to save staged media URL on item.' };
        }
        await fetchItems();
        return { ok: true, stagedMediaUrl: publicUrl, stagedMediaPath: storagePath };
      }

      if (input.driveUrl?.trim()) {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) {
          return { ok: false, error: 'Sign in required to stage media.' };
        }
        const response = await fetch('/api/instagram/stage-media', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ itemId, driveUrl: input.driveUrl.trim() }),
        });
        const result = await response.json().catch(() => ({
          ok: false,
          error: `Stage endpoint returned HTTP ${response.status}.`,
        }));
        if (!response.ok || !result?.ok) {
          return { ok: false, error: result?.error || `Failed to stage Drive media (${response.status}).` };
        }
        await fetchItems();
        return {
          ok: true,
          stagedMediaUrl: result.stagedMediaUrl,
          stagedMediaPath: result.stagedMediaPath,
        };
      }

      return { ok: false, error: 'Provide either a file or a Google Drive URL.' };
    },
    toggleAutoPublish: async (
      itemId: string,
      nextEnabled: boolean
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!enabled || !canWrite) {
        return { ok: false, error: 'Unauthorized: write permission required.' };
      }
      const targetItem = itemsRef.current.find((it) => it.id === itemId);
      const needsKey = nextEnabled && !targetItem?.publishIdempotencyKey;
      const generatedKey = needsKey
        ? typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `pub-${itemId}-${Date.now()}`
        : undefined;

      if (!isSupabaseConfigured) {
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  autoPublishEnabled: nextEnabled,
                  publishIdempotencyKey: generatedKey ?? it.publishIdempotencyKey ?? null,
                }
              : it
          )
        );
        return { ok: true };
      }

      const patch: {
        auto_publish_enabled: boolean;
        publish_idempotency_key?: string;
      } = {
        auto_publish_enabled: nextEnabled,
      };
      if (generatedKey) {
        patch.publish_idempotency_key = generatedKey;
      }
      const { error: updErr } = await supabase.from('items').update(patch).eq('id', itemId);
      if (updErr) {
        return { ok: false, error: updErr.message || 'Failed to update auto-publish setting.' };
      }
      await fetchItems();
      return { ok: true };
    },
    triggerPublishScheduled: async (): Promise<{
      ok: boolean;
      status?: string;
      published?: number;
      failed?: number;
      error?: string;
    }> => {
      if (!enabled || !canWrite) {
        return { ok: false, error: 'Unauthorized: write permission required.' };
      }
      if (!isSupabaseConfigured) {
        return { ok: false, status: 'not_configured', error: 'Demo mode: Meta Graph API not connected.' };
      }
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) {
        return { ok: false, error: 'Sign in required to trigger scheduled publishing.' };
      }
      const response = await fetch('/api/instagram/publish-scheduled', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      const result = await response.json().catch(() => ({
        ok: false,
        status: 'error',
        error: `Publish endpoint returned HTTP ${response.status}.`,
      }));
      await fetchItems();
      return result;
    },
    upsertCaseStudy: async (
      itemId: string,
      input: { challenge: string; execution: string; outcomeSummary: string; status: CaseStudyStatus }
    ) => {
      if (!isSupabaseConfigured) {
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  caseStudy: {
                    id: it.caseStudy?.id || `cs-${Date.now()}`,
                    sourceItemId: itemId,
                    challenge: input.challenge,
                    execution: input.execution,
                    outcomeSummary: input.outcomeSummary,
                    status: input.status,
                    createdAt: it.caseStudy?.createdAt || new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                  },
                }
              : it
          )
        );
        return;
      }
      const { data: userRes } = await supabase.auth.getUser();
      const { error: csErr } = await supabase
        .from('case_studies')
        .upsert(
          {
            source_item_id: itemId,
            challenge: input.challenge,
            execution: input.execution,
            outcome_summary: input.outcomeSummary,
            status: input.status,
            created_by: userRes.user?.id ?? null,
            updated_by: userRes.user?.id ?? null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'source_item_id' }
        );
      if (csErr) throw csErr;
      await fetchItems();
    },
    addMetricSnapshot: async (itemId: string, input: MetricSnapshotInput) => {
      if (!isSupabaseConfigured) {
        const snap: ItemMetricSnapshot = {
          id: `snap-${Date.now()}`,
          itemId,
          source: 'manual',
          capturedAt: new Date().toISOString(),
          capturedBy: null,
          notes: input.notes ?? null,
          views: input.views,
          reach: input.reach,
          likes: input.likes,
          commentsCount: input.commentsCount,
          shares: input.shares,
          saves: input.saves,
          profileVisits: input.profileVisits,
          follows: input.follows,
          linkClicks: input.linkClicks,
          avgWatchTimeSec: input.avgWatchTimeSec,
        };
        setItems((prev) =>
          prev.map((it) =>
            it.id === itemId
              ? { ...it, metricSnapshots: [snap, ...(it.metricSnapshots || [])] }
              : it
          )
        );
        return snap;
      }
      const { data: userRes } = await supabase.auth.getUser();
      const { data, error: snapErr } = await supabase
        .from('item_metric_snapshots')
        .insert({
          item_id: itemId,
          source: 'manual',
          captured_by: userRes.user?.id ?? null,
          notes: input.notes ?? null,
          views: input.views,
          reach: input.reach,
          likes: input.likes,
          comments_count: input.commentsCount,
          shares: input.shares,
          saves: input.saves,
          profile_visits: input.profileVisits,
          follows: input.follows,
          link_clicks: input.linkClicks,
          avg_watch_time_sec: input.avgWatchTimeSec,
        })
        .select('*')
        .single();
      if (snapErr) throw snapErr;
      await fetchItems();
      return {
        id: data.id,
        itemId: data.item_id,
        source: data.source as 'manual' | 'meta_graph_api',
        capturedAt: data.captured_at,
        capturedBy: data.captured_by ?? null,
        notes: data.notes ?? null,
        views: data.views ?? null,
        reach: data.reach ?? null,
        likes: data.likes ?? null,
        commentsCount: data.comments_count ?? null,
        shares: data.shares ?? null,
        saves: data.saves ?? null,
        profileVisits: data.profile_visits ?? null,
        follows: data.follows ?? null,
        linkClicks: data.link_clicks ?? null,
        avgWatchTimeSec:
          data.avg_watch_time_sec !== null && data.avg_watch_time_sec !== undefined
            ? Number(data.avg_watch_time_sec)
            : null,
      } satisfies ItemMetricSnapshot;
    },
    updateCopy,
    createItem,
    loadItemComments,
    setActiveCommentItemId,
    addComment,
    editComment,
    deleteComment,
    updateLead,
    addLead,
    deleteLead,
    uploadAsset,
    addExternalAsset,
    removeAsset,
    deleteItem,
    teamMembers,
    referenceLibrary,
    addLibraryReference,
    mentionCandidates,
    mentionCandidatesError,
    refreshMentionCandidates,
    refreshTeamMembers: fetchTeamMembers,
    refreshItems: fetchItems,
    refreshLeads: fetchLeads,
    leadSuggestions,
    fetchLeadSuggestions,
    scanLeadComments,
    addSuggestionToLeads,
    dismissLeadSuggestion,
  };
}
