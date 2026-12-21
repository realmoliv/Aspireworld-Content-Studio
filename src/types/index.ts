export type Screen = 'calendar' | 'board' | 'references' | 'templates' | 'planner' | 'leads' | 'performance';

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

export type SchedulingMethod = 'meta_business_suite' | 'external_scheduler' | 'manual' | 'studio_api';
export type ItemTaskStatus = 'pending' | 'in_progress' | 'done' | 'skipped';

export type ItemTask = {
  id: string;
  itemId: string;
  roleLabel: string;
  assigneeId?: string | null;
  status: ItemTaskStatus;
  isRequired: boolean;
  sortOrder?: number;
  updatedBy?: string | null;
  updatedAt?: string;
};

export type ScheduleHistoryEntry = {
  id: string;
  itemId: string;
  scheduledAt: string;
  scheduledTimezone: string;
  schedulingMethod: SchedulingMethod;
  publisherId?: string | null;
  reason?: string | null;
  actorId?: string | null;
  createdAt: string;
};

export type UrlHistoryEntry = {
  id: string;
  itemId: string;
  publishedUrl: string;
  reason?: string | null;
  actorId?: string | null;
  createdAt: string;
};

export type CaseStudyStatus = 'draft' | 'published';

export type CaseStudy = {
  id: string;
  sourceItemId: string;
  challenge: string;
  execution: string;
  outcomeSummary: string;
  status: CaseStudyStatus;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MetricSnapshotSource = 'manual' | 'meta_graph_api';
export type MetricsSyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'not_configured';

export type ItemMetricSnapshot = {
  id: string;
  itemId: string;
  source: MetricSnapshotSource;
  capturedAt: string;
  capturedBy?: string | null;
  notes?: string | null;
  views: number | null;
  reach: number | null;
  likes: number | null;
  commentsCount: number | null;
  shares: number | null;
  saves: number | null;
  profileVisits: number | null;
  follows: number | null;
  linkClicks: number | null;
  avgWatchTimeSec: number | null;
};

export type Copywriting = {
  onScreen: string;
  caption: string;
  hashtags: string;
  cta: string;
  script: string;
};

export type ReferenceItem = {
  id?: string;
  libraryRefId?: string | null;
  url: string;
  label: string;
  instruction: string;
  type: string;
  pillar?: Pillar;
};

export type ShotItem = {
  id?: string;
  order: string;
  visual: string;
  text: string;
};

export type AssetItem = {
  id?: string;
  name: string;
  version: string;
  asset_type?: 'upload' | 'external_link';
  external_url?: string | null;
  provider?: string | null;
  storage_path?: string | null;
  file_size?: number | null;
  mime_type?: string | null;
  uploaded_at?: string;
};

export type ChecklistItem = {
  id?: string;
  label: string;
  done: boolean;
};

export type CommentMention = {
  mentionedId: string;
  fullName?: string | null;
};

export type CommentItem = {
  id?: string;
  itemId?: string | null;
  leadId?: string | null;
  authorId?: string | null;
  author: string;
  text: string;
  time: string;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
  deletedBy?: string | null;
  mentions?: CommentMention[];
};

export type TeamMember = {
  id: string;
  full_name: string;
  role: string;
  avatar_initials: string;
  avatar_url?: string | null;
  is_active?: boolean | null;
};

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
  copy: Copywriting;
  references: ReferenceItem[];
  shots: ShotItem[];
  specs: string[];
  assets: AssetItem[];
  checklist: ChecklistItem[];
  comments: CommentItem[];
  verifyDate?: boolean;
  dueDate?: string | null;
  originalDueDate?: string | null;
  isOverdue?: boolean;
  isExcused?: boolean;
  delayEventCount?: number;
  revisionCount?: number;
  needsDelayExplanation?: boolean;
  latestDelayReason?: string | null;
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

export type InstagramLeadSuggestionStatus = 'pending' | 'added' | 'dismissed';

export type InstagramLeadSuggestion = {
  id: string;
  sourceItemId: string | null;
  igCommentId: string;
  igUsername: string;
  commentText: string;
  postUrl: string | null;
  matchedKeyword: string;
  status: InstagramLeadSuggestionStatus;
  convertedLeadId: string | null;
  createdAt: string;
};

export type LeadStatus =
  | 'New'
  | 'Qualified'
  | 'Call booked'
  | 'On hold'
  | 'Closed'
  | 'No response'
  | 'Cancelled'
  | 'Lost'
  | 'Wrong data';

export type LeadActivity = {
  id: string;
  timestamp: string;
  author: string;
  action: string;
  type?: 'status' | 'date_change' | 'note' | 'owner';
};

export type Lead = {
  id: string;
  date: string;
  createdAt?: string;
  source: string;
  name: string;
  contact: string;
  service: string;
  budget: string;
  status: string;
  followUp: string;
  owner?: string;
  ownerId?: string | null;
  holdReason?: string;
  holdNotes?: string;
  previousStatus?: string;
  resumeDate?: string;
  activityLog?: LeadActivity[];
};

export type FilterState = {
  type: string;
  pillar: string;
  status: string;
  assignee: string;
};
