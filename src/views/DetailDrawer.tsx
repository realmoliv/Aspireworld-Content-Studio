import { useState, useEffect, useRef } from 'react';
import type { Item, ContentType, Pillar, TeamMember, CommentItem, ReferenceItem, ItemTaskStatus, SchedulingMethod, CaseStudyStatus } from '@/types';
import {
  COMMON_TIMEZONES,
  SCHEDULING_METHODS,
  buildMetricSnapshotInput,
  canTransitionItemToReviewOrApproved,
  doesContentTypeRequirePublishedUrl,
  evaluateAutoPublishReadiness,
  formatMetricValue,
  formatScheduledDateTime,
  isAwaitingPublicationConfirmation,
  localDateTimeInZoneToUtcIso,
  utcIsoToLocalDateTimeInZone,
  validatePublishedUrl,
  type MetricSnapshotInput,
} from '@/lib/publishing';
import { extractInstagramShortcode } from '@/lib/instagramSync';
import { Button, Field, Input, Textarea, Select, Pill, Avatar } from '@/components/ui';
import { AssetUploadManager } from '@/components/AssetUploadManager';
import { MentionTextarea } from '@/components/MentionTextarea';
import { ReferenceEmbedPreview } from '@/components/ReferenceEmbedPreview';
import { types, pillars, statuses, specMap, slug, getChecklistForType, getUserDesignation, getUserTitleCaseDesignation, getTeamMemberAvatar } from '@/constants';
import {
  canSubmitDelayRevisionForItem,
  getItemDelayBadge,
  getMinRevisedDueDateUtc,
  mergeChronologicalDelayHistory,
  validateAdminReason,
  validateDelayRevisionInput,
} from '@/lib/accountability';
import type { AccountabilityActionResult, ItemDelayHistoryState } from '@/hooks/useAccountability';
import {
  COMMENT_MAX_LENGTH,
  canEditComment,
  canSoftDeleteComment,
  formatCommentDisplayBody,
  formatCommentTimestamp,
  hydrateSelectedMentionsForEdit,
  isCommentDeleted,
  isCommentEdited,
  resolveCommentMentionsForSubmission,
  resolveMentionDisplayNames,
  validateCommentBody,
  type MentionCandidate,
  type SelectedMention,
  type ServiceResult,
} from '@/lib/comments';
import type { TeammatePresence } from '@/lib/presence';
import {
  canUserAcknowledgeChangeEvent,
  formatChangeFieldLabel,
  formatChangeValue,
  isChangeEventAcknowledgedByUser,
  isChangeEventUnacknowledgedForUser,
  type ChangeAcknowledgementRecord,
  type ChangeEventRecord,
  type ChangeServiceResult,
} from '@/lib/changeTracking';

function parseCarouselSlides(onScreen: string): string[] {
  if (!onScreen || !onScreen.trim()) return [''];
  const markerRegex = /(?:^|\n\s*\n|\n)Slide\s*\d+\s*[:\-]\s*/i;
  if (markerRegex.test(onScreen)) {
    const parts = onScreen
      .split(markerRegex)
      .map((s) => s.trim())
      .filter((_, idx) => idx > 0);
    if (parts.length > 0) return parts.slice(0, 5);
  }
  const blocks = onScreen.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  if (blocks.length > 1) return blocks.slice(0, 5);
  return [onScreen.trim()];
}

function serializeCarouselSlides(slides: string[]): string {
  return slides
    .map((s, idx) => 'Slide ' + (idx + 1) + ':\n' + s.trim())
    .join('\n\n');
}

const SLIDE_HINTS = ['HOOK', 'CONTEXT', 'CORE VALUE', 'INSIGHT', 'CALL TO ACTION (CTA)'];

interface DetailDrawerProps {
  item: Item;
  teamMembers?: TeamMember[];
  onClose: () => void;
  onUpdate: (patch: Partial<Item>) => void;
  onApprove?: () => Promise<{ ok?: boolean; error?: string } | void>;
  onCopy: (key: keyof Item['copy'], value: string) => void;
  onDuplicate: () => void;
  onDuplicateNext: () => void;
  setToast: (msg: string) => void;
  currentUserName?: string;
  canWrite?: boolean;
  canComment?: boolean;
  isAdmin?: boolean;
  canDelete?: boolean;
  onUploadAsset?: (file: File, version: string) => Promise<any>;
  onAddExternalAsset?: (input: { url: string; label?: string; version: string }) => Promise<any>;
  onDeleteAsset?: (assetId: string, storagePath?: string | null) => Promise<void>;
  referenceLibrary?: ReferenceItem[];
  onAddTask?: (input: { roleLabel: string; assigneeId?: string | null; isRequired?: boolean }) => Promise<any>;
  onUpdateTask?: (
    taskId: string,
    patch: { status?: ItemTaskStatus; assigneeId?: string | null; isRequired?: boolean }
  ) => Promise<void>;
  onDeleteTask?: (taskId: string) => Promise<void>;
  onScheduleItem?: (input: {
    scheduledAt: string;
    scheduledTimezone: string;
    schedulingMethod: SchedulingMethod;
    publisherId?: string | null;
    reason?: string;
  }) => Promise<void>;
  onReportPublishingFailure?: (reason: string) => Promise<void>;
  onConfirmPublication?: (input: {
    actualPublishedAt: string;
    publishedUrl?: string;
    reason?: string;
  }) => Promise<void>;
  onUpdatePublishedUrl?: (input: { publishedUrl: string; reason: string }) => Promise<void>;
  onUpsertCaseStudy?: (input: {
    challenge: string;
    execution: string;
    outcomeSummary: string;
    status: CaseStudyStatus;
  }) => Promise<void>;
  onAddMetricSnapshot?: (input: MetricSnapshotInput) => Promise<any>;
  onSyncInstagramMetrics?: () => Promise<{ ok: boolean; status?: string; error?: string } | void>;
  onStageMedia?: (input: { driveUrl?: string; file?: File }) => Promise<{ ok: boolean; stagedMediaUrl?: string; error?: string } | void>;
  onToggleAutoPublish?: (enabled: boolean) => Promise<void>;
  onTriggerPublishScheduled?: () => Promise<{ ok: boolean; published?: number; error?: string } | void>;
  onAddComment?: (
    text: string,
    selectedMentions?: SelectedMention[]
  ) => Promise<ServiceResult<CommentItem>> | void;
  onEditComment?: (
    commentId: string,
    text: string,
    selectedMentions?: SelectedMention[]
  ) => Promise<ServiceResult<CommentItem>>;
  onDeleteComment?: (commentId: string) => Promise<ServiceResult<CommentItem>>;
  onRefreshComments?: () => Promise<ServiceResult<CommentItem[]>>;
  mentionCandidates?: MentionCandidate[];
  mentionCandidatesError?: string | null;
  activeCollaborators?: TeammatePresence[];
  onDelete?: () => void;
  viewerRole?: {
    isDemoMode: boolean;
    isAdmin: boolean;
    isEditor: boolean;
    isReviewer: boolean;
    userId?: string | null;
  };
  accountability?: {
    historyState?: ItemDelayHistoryState;
    isSubmitting: boolean;
    onLoadHistory: (itemId: string) => Promise<void>;
    onSubmitRevision: (input: {
      itemId: string;
      originalDueDate?: string | null;
      currentDueDate?: string | null;
      revisedDueDate: string;
      reason: string;
      status: string;
    }) => Promise<AccountabilityActionResult>;
    onExcuseDelay: (input: {
      delayEventId: string;
      itemId: string;
      reason: string;
    }) => Promise<AccountabilityActionResult>;
  };
  changeTracking?: {
    events: ChangeEventRecord[];
    acknowledgements: ChangeAcknowledgementRecord[];
    loading: boolean;
    acknowledgingId: string | null;
    error: string | null;
    onAcknowledge: (changeEventId: string) => Promise<ChangeServiceResult<ChangeAcknowledgementRecord>>;
  };
}

export function DetailDrawer({
  item,
  teamMembers = [],
  onClose,
  onUpdate,
  onApprove,
  onCopy,
  onDuplicate,
  onDuplicateNext,
  setToast,
  currentUserName,
  canWrite = false,
  canComment = false,
  isAdmin = false,
  canDelete,
  onUploadAsset,
  onAddExternalAsset,
  onDeleteAsset,
  referenceLibrary = [],
  onAddTask,
  onUpdateTask,
  onDeleteTask,
  onScheduleItem,
  onReportPublishingFailure,
  onConfirmPublication,
  onUpdatePublishedUrl,
  onUpsertCaseStudy,
  onAddMetricSnapshot,
  onSyncInstagramMetrics,
  onStageMedia,
  onToggleAutoPublish,
  onTriggerPublishScheduled,
  onAddComment,
  onEditComment,
  onDeleteComment,
  onRefreshComments,
  mentionCandidates = [],
  mentionCandidatesError = null,
  activeCollaborators = [],
  onDelete,
  viewerRole,
  accountability,
  changeTracking,
}: DetailDrawerProps) {
  const effectiveCanDelete = canDelete ?? isAdmin;
  const [tab, setTab] = useState<'brief' | 'copy' | 'shots' | 'assets' | 'review' | 'delays' | 'changes'>('brief');
  const [comment, setComment] = useState('');
  const [createSelectedMentions, setCreateSelectedMentions] = useState<SelectedMention[]>([]);
  const [commentSubmitting, setCommentSubmitting] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsLoadError, setCommentsLoadError] = useState<string | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState('');
  const [editSelectedMentions, setEditSelectedMentions] = useState<SelectedMention[]>([]);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<string | null>(null);
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const commentSubmitLockRef = useRef(false);
  const [initialDueDateInput, setInitialDueDateInput] = useState(item.dueDate || '');
  const [revisedDateInput, setRevisedDateInput] = useState('');
  const [delayReasonInput, setDelayReasonInput] = useState('');
  const [delayFormError, setDelayFormError] = useState<string | null>(null);
  const [excusingEventId, setExcusingEventId] = useState<string | null>(null);
  const [excuseReasonInput, setExcuseReasonInput] = useState('');
  const [excuseError, setExcuseError] = useState<string | null>(null);
  const [confirmApproveOpen, setConfirmApproveOpen] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);

  const isCarousel = item.type === 'Carousel';

  const [slides, setSlides] = useState<string[]>(() => parseCarouselSlides(item.copy.onScreen));

  useEffect(() => {
    setSlides(parseCarouselSlides(item.copy.onScreen));
    setInitialDueDateInput(item.dueDate || '');
    setRevisedDateInput('');
    setDelayReasonInput('');
    setDelayFormError(null);
    setExcusingEventId(null);
    setExcuseReasonInput('');
    setExcuseError(null);
    setConfirmApproveOpen(false);
    setApproving(false);
    setApprovalError(null);
    setComment('');
    setCreateSelectedMentions([]);
    setCommentSubmitting(false);
    setCommentError(null);
    setCommentsLoading(false);
    setCommentsLoadError(null);
    setEditingCommentId(null);
    setEditingBody('');
    setEditSelectedMentions([]);
    setEditSubmitting(false);
    setEditError(null);
    setConfirmDeleteCommentId(null);
    setDeletingCommentId(null);
    setDeleteError(null);
    commentSubmitLockRef.current = false;
  }, [item.id, item.type]);

  useEffect(() => {
    if (tab === 'delays' && accountability) {
      void accountability.onLoadHistory(item.id);
    }
  }, [tab, item.id, accountability?.onLoadHistory]);

  const handleSlideChange = (index: number, val: string) => {
    if (!canWrite) return;
    const next = [...slides];
    next[index] = val;
    setSlides(next);
    onCopy('onScreen', serializeCarouselSlides(next));
  };

  const handleAddSlide = () => {
    if (!canWrite || slides.length >= 5) return;
    const next = [...slides, ''];
    setSlides(next);
    onCopy('onScreen', serializeCarouselSlides(next));
  };

  const handleRemoveSlide = (index: number) => {
    if (!canWrite) return;
    if (slides.length <= 1) {
      const next = [''];
      setSlides(next);
      onCopy('onScreen', '');
      return;
    }
    const next = slides.filter((_, idx) => idx !== index);
    setSlides(next);
    onCopy('onScreen', serializeCarouselSlides(next));
  };

  const copyBrief = () => {
    const text = `${item.title}\n${item.type} · ${item.pillar} · ${item.date} ${item.time}\n\nGOAL\n${item.goal}\n\nBRIEF\n${item.brief}\n\nON-SCREEN TEXT\n${item.copy.onScreen}\n\nCAPTION\n${item.copy.caption}\n\nCTA\n${item.copy.cta}\n\nSPECS\n${item.specs.join('\n')}`;
    navigator.clipboard?.writeText(text);
    setToast('Brief copied for sharing.');
  };

  const canApproveRole = Boolean(isAdmin || viewerRole?.isReviewer);
  const isSelfAssigned = Boolean(viewerRole?.userId && item.assigneeId === viewerRole.userId);
  const isPostApprovalStatus = ['Approved', 'Scheduled', 'Posted', 'Cancelled'].includes(item.status);
  const canShowApproveAction =
    item.status === 'In Review' && canApproveRole && Boolean(onApprove) && !isPostApprovalStatus;

  // Phase 2: Contributor Tasks & Publishing Schedule local state
  const [newTaskRole, setNewTaskRole] = useState('');
  const [newTaskAssigneeId, setNewTaskAssigneeId] = useState('');
  const [newTaskRequired, setNewTaskRequired] = useState(true);
  const [taskOverrideChecked, setTaskOverrideChecked] = useState(false);
  const [taskOverrideReason, setTaskOverrideReason] = useState('');
  const [taskActionBusy, setTaskActionBusy] = useState(false);

  const initialZone = item.scheduledTimezone || 'Asia/Kolkata';
  const initialLocalSched = item.scheduledAt
    ? utcIsoToLocalDateTimeInZone(item.scheduledAt, initialZone)
    : { date: item.date || '', time: item.time || '18:30' };
  const [schedDate, setSchedDate] = useState(initialLocalSched.date);
  const [schedTime, setSchedTime] = useState(initialLocalSched.time || '18:30');
  const [schedZone, setSchedZone] = useState(initialZone);
  const [schedMethod, setSchedMethod] = useState<SchedulingMethod>(item.schedulingMethod || 'meta_business_suite');
  const [schedPublisherId, setSchedPublisherId] = useState(item.publisherId || '');
  const [schedReason, setSchedReason] = useState('');
  const [failureReason, setFailureReason] = useState('');
  const [schedBusy, setSchedBusy] = useState(false);
  const [schedError, setSchedError] = useState<string | null>(null);
  const [stageDriveUrl, setStageDriveUrl] = useState('');
  const [stageBusy, setStageBusy] = useState(false);
  const [stageError, setStageError] = useState<string | null>(null);
  const [lastStageInput, setLastStageInput] = useState<{ driveUrl?: string; file?: File } | null>(null);
  const [autoPublishBusy, setAutoPublishBusy] = useState(false);
  const [autoPublishError, setAutoPublishError] = useState<string | null>(null);
  const [publishNowBusy, setPublishNowBusy] = useState(false);
  const [publishNowError, setPublishNowError] = useState<string | null>(null);

  // Phase 3: Publication Confirmation, URL Correction & Case Study local state
  const [showPublishConfirm, setShowPublishConfirm] = useState(false);
  const [confirmPubDate, setConfirmPubDate] = useState(initialLocalSched.date);
  const [confirmPubTime, setConfirmPubTime] = useState(initialLocalSched.time || '18:30');
  const [confirmPubUrl, setConfirmPubUrl] = useState(item.publishedUrl || '');
  const [confirmPubError, setConfirmPubError] = useState<string | null>(null);
  const [confirmPubBusy, setConfirmPubBusy] = useState(false);

  const [editUrlOpen, setEditUrlOpen] = useState(false);
  const [nextPublishedUrl, setNextPublishedUrl] = useState(item.publishedUrl || '');
  const [urlCorrectionReason, setUrlCorrectionReason] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);

  const [csChallenge, setCsChallenge] = useState(item.caseStudy?.challenge || '');
  const [csExecution, setCsExecution] = useState(item.caseStudy?.execution || '');
  const [csOutcome, setCsOutcome] = useState(item.caseStudy?.outcomeSummary || '');
  const [csStatus, setCsStatus] = useState<CaseStudyStatus>(item.caseStudy?.status || 'draft');
  const [csBusy, setCsBusy] = useState(false);

  // Phase 4: Manual Analytics Snapshot local state
  const [metricFields, setMetricFields] = useState({
    views: '',
    reach: '',
    likes: '',
    commentsCount: '',
    shares: '',
    saves: '',
    profileVisits: '',
    follows: '',
    linkClicks: '',
    avgWatchTimeSec: '',
    notes: '',
  });
  const [metricBusy, setMetricBusy] = useState(false);
  const [metricError, setMetricError] = useState<string | null>(null);
  const [showManualMetrics, setShowManualMetrics] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  useEffect(() => {
    const tz = item.scheduledTimezone || 'Asia/Kolkata';
    const local = item.scheduledAt
      ? utcIsoToLocalDateTimeInZone(item.scheduledAt, tz)
      : { date: item.date || '', time: item.time || '18:30' };
    setSchedDate(local.date);
    setSchedTime(local.time || '18:30');
    setSchedZone(tz);
    setSchedMethod(item.schedulingMethod || 'meta_business_suite');
    setSchedPublisherId(item.publisherId || '');
    setSchedReason('');
    setFailureReason('');
    setSchedError(null);
    setTaskOverrideChecked(false);
    setTaskOverrideReason('');
    setShowPublishConfirm(false);
    setConfirmPubDate(local.date);
    setConfirmPubTime(local.time || '18:30');
    setConfirmPubUrl(item.publishedUrl || '');
    setConfirmPubError(null);
    setEditUrlOpen(false);
    setNextPublishedUrl(item.publishedUrl || '');
    setUrlCorrectionReason('');
    setUrlError(null);
    setCsChallenge(item.caseStudy?.challenge || '');
    setCsExecution(item.caseStudy?.execution || '');
    setCsOutcome(item.caseStudy?.outcomeSummary || '');
    setCsStatus(item.caseStudy?.status || 'draft');
    setMetricFields({
      views: '',
      reach: '',
      likes: '',
      commentsCount: '',
      shares: '',
      saves: '',
      profileVisits: '',
      follows: '',
      linkClicks: '',
      avgWatchTimeSec: '',
      notes: '',
    });
    setMetricError(null);
    setShowManualMetrics(false);
    setSyncBusy(false);
  }, [item.id, item.scheduledAt, item.scheduledTimezone, item.schedulingMethod, item.publisherId, item.publishedUrl, item.caseStudy]);

  const taskReadiness = canTransitionItemToReviewOrApproved(item.tasks || [], {
    isAdminOverride: Boolean(isAdmin && taskOverrideChecked),
    overrideReason: taskOverrideReason,
  });
  const awaitingConfirmation = isAwaitingPublicationConfirmation(item);

  const openApproveConfirm = () => {
    if (!canShowApproveAction || isSelfAssigned || approving) return;
    setApprovalError(null);
    setConfirmApproveOpen(true);
  };

  const handleConfirmApprove = async () => {
    if (!onApprove || approving || !canShowApproveAction || isSelfAssigned) return;
    setApproving(true);
    setApprovalError(null);
    try {
      const res = await onApprove();
      if (res && res.ok === false) {
        const msg = res.error || 'Unable to approve item.';
        setApprovalError(msg);
        setToast(msg);
        return;
      }
      setConfirmApproveOpen(false);
      setToast('Item approved.');
    } catch (err: any) {
      const msg = err?.message || 'Unable to approve item.';
      setApprovalError(msg);
      setToast(msg);
    } finally {
      setApproving(false);
    }
  };

  const refreshCommentsThread = async () => {
    if (!onRefreshComments) return;
    setCommentsLoading(true);
    setCommentsLoadError(null);
    try {
      const res = await onRefreshComments();
      if (res && !res.ok) {
        setCommentsLoadError(res.error);
      }
    } catch (err: any) {
      setCommentsLoadError(err?.message || 'Unable to load comments.');
    } finally {
      setCommentsLoading(false);
    }
  };

  const addComment = async () => {
    if (!canComment || commentSubmitLockRef.current || commentSubmitting) return;
    const bodyCheck = validateCommentBody(comment);
    if (!bodyCheck.ok) {
      setCommentError(bodyCheck.error);
      return;
    }

    const mentionCheck = resolveCommentMentionsForSubmission({
      body: bodyCheck.trimmed,
      selectedMentions: createSelectedMentions,
      activeCandidates: mentionCandidates,
      candidatesError: mentionCandidatesError,
    });
    if (!mentionCheck.ok) {
      setCommentError(mentionCheck.error);
      return;
    }

    commentSubmitLockRef.current = true;
    setCommentSubmitting(true);
    setCommentError(null);

    try {
      if (onAddComment) {
        const res = await onAddComment(bodyCheck.trimmed, createSelectedMentions);
        if (res && !res.ok) {
          setCommentError(res.error);
          return;
        }
      } else {
        onUpdate({
          comments: [
            ...item.comments,
            { author: currentUserName || 'Team Member', text: bodyCheck.trimmed, time: 'Now' },
          ],
        });
      }
      setComment('');
      setCreateSelectedMentions([]);
    } catch (err: any) {
      setCommentError(err?.message || 'Unable to post comment.');
    } finally {
      commentSubmitLockRef.current = false;
      setCommentSubmitting(false);
    }
  };

  const handleSaveCommentEdit = async (commentId: string) => {
    if (!onEditComment || editSubmitting) return;
    const bodyCheck = validateCommentBody(editingBody);
    if (!bodyCheck.ok) {
      setEditError(bodyCheck.error);
      return;
    }

    const mentionCheck = resolveCommentMentionsForSubmission({
      body: bodyCheck.trimmed,
      selectedMentions: editSelectedMentions,
      activeCandidates: mentionCandidates,
      candidatesError: mentionCandidatesError,
    });
    if (!mentionCheck.ok) {
      setEditError(mentionCheck.error);
      return;
    }

    setEditSubmitting(true);
    setEditError(null);
    try {
      const res = await onEditComment(commentId, bodyCheck.trimmed, editSelectedMentions);
      if (!res.ok) {
        setEditError(res.error);
        return;
      }
      setEditingCommentId(null);
      setEditingBody('');
      setEditSelectedMentions([]);
    } catch (err: any) {
      setEditError(err?.message || 'Unable to update comment.');
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleConfirmDeleteComment = async (commentId: string) => {
    if (!onDeleteComment || deletingCommentId) return;
    setDeletingCommentId(commentId);
    setDeleteError(null);
    try {
      const res = await onDeleteComment(commentId);
      if (!res.ok) {
        setDeleteError(res.error);
        return;
      }
      setConfirmDeleteCommentId(null);
      if (editingCommentId === commentId) {
        setEditingCommentId(null);
        setEditingBody('');
      }
    } catch (err: any) {
      setDeleteError(err?.message || 'Unable to delete comment.');
    } finally {
      setDeletingCommentId(null);
    }
  };

  return (
    <div
      className="drawer-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Content item detail">
        <header>
          <div>
            <Pill tone={`pillar-${slug(item.pillar)}`}>{item.pillar}</Pill>
            {item.verifyDate && <Pill tone="verify">VERIFY DATE</Pill>}
            {(() => {
              const delayBadge = getItemDelayBadge(item);
              return delayBadge ? (
                <span className={`delay-indicator-badge delay-indicator-${delayBadge.toLowerCase()}`}>
                  {delayBadge}
                </span>
              ) : null;
            })()}
            <h2>{item.title}</h2>
            <span>
              {item.date} · {item.time}
            </span>
            {activeCollaborators.length > 0 && (
              <div className="drawer-collaborators" aria-label="Teammates viewing this item">
                <span className="drawer-collab-label">VIEWING NOW</span>
                <div className="drawer-collab-list">
                  {activeCollaborators.map((c) => (
                    <span
                      key={c.userId}
                      className="drawer-collab-chip"
                      title={`${c.name} (${c.status})`}
                    >
                      <Avatar src={c.avatarUrl} initials={c.initials} name={c.name} />
                      <span>{c.name.split(' ')[0]}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
          <button className="close" onClick={onClose} aria-label="Close detail">
            ×
          </button>
        </header>

        <div className="drawer-toolbar">
          <Button onClick={copyBrief}>COPY BRIEF</Button>
          {canWrite && <Button onClick={onDuplicate}>DUPLICATE</Button>}
          {canWrite && <Button onClick={onDuplicateNext}>NEXT MONTH</Button>}
          {onDelete && effectiveCanDelete && (
            <Button
              onClick={() => {
                if (window.confirm(`Delete "${item.title || 'Untitled item'}"?`)) {
                  onDelete();
                }
              }}
              style={{ color: '#fc0d12', borderColor: 'rgba(252, 13, 18, 0.4)', marginLeft: 'auto' }}
            >
              DELETE
            </Button>
          )}
        </div>

        <nav className="tabs">
          {(['brief', 'copy', 'shots', 'assets', 'review', 'delays', 'changes'] as const).map((x) => {
            const delayCount = item.delayEventCount ?? 0;
            const showDelayBadge = x === 'delays' && (item.isOverdue || delayCount > 0);
            const unackChangeCount =
              x === 'changes' && changeTracking
                ? changeTracking.events.filter((ev) =>
                    isChangeEventUnacknowledgedForUser(
                      ev,
                      changeTracking.acknowledgements,
                      viewerRole?.userId
                    )
                  ).length
                : 0;
            const tabLabel = x === 'review' ? 'REVIEW & COMMENTS' : x.toUpperCase();
            return (
              <button
                key={x}
                className={tab === x ? 'active' : ''}
                onClick={() => setTab(x)}
              >
                {tabLabel}
                {showDelayBadge ? ` (${delayCount || '!'})` : ''}
                {unackChangeCount > 0 ? ` (${unackChangeCount})` : ''}
              </button>
            );
          })}
        </nav>

        <div className="drawer-content">
          {tab === 'brief' && (
            <>
              <div className="form-grid">
                <Field label="TITLE" required className="span-2">
                  <Input
                    value={item.title}
                    disabled={!canWrite}
                    onChange={(e) => canWrite && onUpdate({ title: e.target.value })}
                  />
                </Field>
                <Field label="CONTENT TYPE" required>
                  <Select
                    value={item.type}
                    disabled={!canWrite}
                    onChange={(e) => {
                      if (!canWrite) return;
                      const newType = e.target.value as ContentType;
                      const prevStandards = getChecklistForType(item.type);
                      const isDefaultOrEmpty =
                        item.checklist.length === 0 ||
                        item.checklist.every(
                          (c, idx) => !c.done && c.label === prevStandards[idx]
                        );

                      onUpdate({
                        type: newType,
                        specs: specMap[newType] || [],
                        ...(isDefaultOrEmpty
                          ? {
                              checklist: getChecklistForType(newType).map((label) => ({
                                label,
                                done: false,
                              })),
                            }
                          : {}),
                      });
                    }}
                  >
                    {types.map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="PILLAR" required>
                  <Select
                    value={item.pillar}
                    disabled={!canWrite}
                    onChange={(e) => canWrite && onUpdate({ pillar: e.target.value as Pillar })}
                  >
                    {pillars.map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="POST DATE" required>
                  <Input
                    type="date"
                    value={item.date}
                    disabled={!canWrite}
                    onChange={(e) => canWrite && onUpdate({ date: e.target.value })}
                  />
                </Field>
                <Field label="TIME">
                  <Input
                    type="time"
                    value={item.time}
                    disabled={!canWrite}
                    onChange={(e) => canWrite && onUpdate({ time: e.target.value })}
                  />
                </Field>
                <Field label="ASSIGNEE" required>
                  <Select
                    value={item.assigneeId || teamMembers?.find((m) => m.full_name === item.assignee)?.id || ''}
                    disabled={!canWrite}
                    onChange={(e) => {
                      if (!canWrite) return;
                      const selectedId = e.target.value;
                      if (!selectedId) {
                        onUpdate({ assignee: '', assigneeId: null });
                      } else {
                        const member = teamMembers?.find((m) => m.id === selectedId);
                        onUpdate({
                          assignee: member?.full_name || '',
                          assigneeId: selectedId,
                        });
                      }
                    }}
                  >
                    <option value="">Unassigned</option>
                    {teamMembers && teamMembers.length > 0 ? (
                      teamMembers.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.full_name} — {getUserTitleCaseDesignation(member.full_name, member.role)}
                        </option>
                      ))
                    ) : (
                      <option value="" disabled>No users available</option>
                    )}
                  </Select>
                  {item.assignee && (() => {
                    const assigneeAvatar = getTeamMemberAvatar(item.assigneeId || item.assignee, teamMembers);
                    return (
                      <div className="assignee-role-badge">
                        <Avatar
                          src={assigneeAvatar.avatarUrl}
                          initials={assigneeAvatar.initials}
                          name={item.assignee}
                          size="sm"
                        />
                        <span className="eyebrow">ROLE:</span>
                        <strong>{getUserDesignation(item.assignee)}</strong>
                      </div>
                    );
                  })()}
                </Field>
                <Field label="ITEM SIZE" required>
                  <Select
                    value={item.size || ''}
                    disabled={!canWrite}
                    onChange={(e) =>
                      canWrite &&
                      onUpdate({
                        size: (e.target.value || null) as 'small' | 'medium' | 'large' | null,
                      })
                    }
                  >
                    <option value="">Unset (required for approval)</option>
                    <option value="small">Small (3 pts pool)</option>
                    <option value="medium">Medium (5 pts pool)</option>
                    <option value="large">Large (8 pts pool)</option>
                  </Select>
                </Field>
                <Field label="STATUS">
                  <Select
                    value={item.status}
                    disabled={!canWrite}
                    onChange={(e) => {
                      const nextStatus = e.target.value as any;
                      if (nextStatus === 'Approved') {
                        if (canShowApproveAction && !isSelfAssigned) openApproveConfirm();
                        else setToast('Use the Approve Item action while item is In Review.');
                        return;
                      }
                      if (nextStatus === 'In Review' && !taskReadiness.ok) {
                        setToast(taskReadiness.reason);
                        return;
                      }
                      if (canWrite) onUpdate({ status: nextStatus });
                    }}
                  >
                    {statuses.map((x) => (
                      <option key={x} disabled={x === 'Approved' && item.status !== 'Approved'}>
                        {x}
                      </option>
                    ))}
                  </Select>
                  {canShowApproveAction && (
                    <div style={{ marginTop: '8px' }}>
                      <Button
                        variant="primary"
                        onClick={openApproveConfirm}
                        disabled={isSelfAssigned || approving}
                      >
                        {isSelfAssigned
                          ? 'Self-Approval Prohibited'
                          : approving
                            ? 'Approving...'
                            : 'Approve Item'}
                      </Button>
                    </div>
                  )}
                </Field>
                <Field label="GOAL">
                  <Select
                    value={item.goal}
                    disabled={!canWrite}
                    onChange={(e) => canWrite && onUpdate({ goal: e.target.value })}
                  >
                    {['Get Clients', 'Build Trust', 'Festive', 'Product/Merch'].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="PRIORITY">
                  <Select
                    value={item.priority}
                    disabled={!canWrite}
                    onChange={(e) => canWrite && onUpdate({ priority: e.target.value })}
                  >
                    {['Low', 'Normal', 'High'].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="BRIEF" required className="span-2">
                  <Textarea
                    rows={5}
                    value={item.brief}
                    disabled={!canWrite}
                    placeholder="State the objective, sequence and outcome."
                    onChange={(e) => canWrite && onUpdate({ brief: e.target.value })}
                  />
                </Field>
              </div>

              <DetailReferences
                item={item}
                onUpdate={onUpdate}
                canWrite={canWrite}
                referenceLibrary={referenceLibrary}
              />

              {/* Phase 2: Contributor Tasks & Readiness */}
              <div className="spec-block" style={{ marginTop: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <div>
                    <span className="eyebrow">CONTRIBUTOR READINESS</span>
                    <h3>CONTRIBUTOR TASKS ({(item.tasks || []).length})</h3>
                  </div>
                  <Pill>{taskReadiness.ok ? 'READY' : 'TASKS PENDING'}</Pill>
                </div>

                {(item.tasks || []).length === 0 ? (
                  <p className="muted" style={{ fontSize: '0.82rem', margin: '8px 0' }}>
                    No contributor tasks assigned yet. Add optional or required tasks (e.g. Video Edit, Captions, Design).
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px' }}>
                    {(item.tasks || []).map((t) => {
                      const assigneeName =
                        teamMembers.find((m) => m.id === t.assigneeId)?.full_name || 'Unassigned';
                      return (
                        <div
                          key={t.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '6px 8px',
                            background: 'var(--surface-2)',
                            border: '1px solid var(--line)',
                            borderRadius: '4px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <div style={{ fontSize: '0.82rem' }}>
                            <strong>{t.roleLabel}</strong> · {assigneeName}{' '}
                            {t.isRequired ? <Pill>REQUIRED</Pill> : <Pill>OPTIONAL</Pill>}
                          </div>
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                            <select
                              aria-label={`Status for ${t.roleLabel}`}
                              className="input"
                              style={{ padding: '2px 6px', fontSize: '0.76rem', width: 'auto' }}
                              disabled={!canWrite || !onUpdateTask || taskActionBusy}
                              value={t.status}
                              onChange={async (e) => {
                                if (!onUpdateTask) return;
                                setTaskActionBusy(true);
                                try {
                                  await onUpdateTask(t.id, { status: e.target.value as ItemTaskStatus });
                                } catch (err: any) {
                                  setToast(err?.message || 'Unable to update task.');
                                } finally {
                                  setTaskActionBusy(false);
                                }
                              }}
                            >
                              <option value="pending">Pending</option>
                              <option value="in_progress">In Progress</option>
                              <option value="done">Done</option>
                              <option value="skipped">Skipped</option>
                            </select>
                            {canWrite && onDeleteTask && (
                              <button
                                type="button"
                                className="btn btn-secondary"
                                style={{ padding: '2px 6px', fontSize: '0.72rem' }}
                                disabled={taskActionBusy}
                                onClick={async () => {
                                  setTaskActionBusy(true);
                                  try {
                                    await onDeleteTask(t.id);
                                  } catch (err: any) {
                                    setToast(err?.message || 'Unable to delete task.');
                                  } finally {
                                    setTaskActionBusy(false);
                                  }
                                }}
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {!taskReadiness.ok && (
                  <div style={{ marginTop: '8px', fontSize: '0.78rem', color: 'var(--amber, #f59e0b)' }}>
                    <strong>Readiness gate:</strong> {taskReadiness.reason}
                    {isAdmin && (
                      <div style={{ marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--white)' }}>
                          <input
                            type="checkbox"
                            checked={taskOverrideChecked}
                            onChange={(e) => setTaskOverrideChecked(e.target.checked)}
                          />
                          <span>Admin override readiness gate</span>
                        </label>
                        {taskOverrideChecked && (
                          <Input
                            placeholder="Override reason (min 5 chars)..."
                            value={taskOverrideReason}
                            onChange={(e) => setTaskOverrideReason(e.target.value)}
                          />
                        )}
                      </div>
                    )}
                  </div>
                )}

                {canWrite && onAddTask && (
                  <div style={{ display: 'flex', gap: '6px', marginTop: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <Input
                      placeholder="Contributor role (e.g. Video Edit)"
                      value={newTaskRole}
                      disabled={taskActionBusy}
                      onChange={(e) => setNewTaskRole(e.target.value)}
                      style={{ flex: '1 1 140px' }}
                    />
                    <Select
                      aria-label="Task assignee"
                      value={newTaskAssigneeId}
                      disabled={taskActionBusy}
                      onChange={(e) => setNewTaskAssigneeId(e.target.value)}
                      style={{ flex: '1 1 130px' }}
                    >
                      <option value="">Unassigned</option>
                      {teamMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.full_name}
                        </option>
                      ))}
                    </Select>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem' }}>
                      <input
                        type="checkbox"
                        checked={newTaskRequired}
                        disabled={taskActionBusy}
                        onChange={(e) => setNewTaskRequired(e.target.checked)}
                      />
                      Required
                    </label>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={taskActionBusy || !newTaskRole.trim()}
                      onClick={async () => {
                        setTaskActionBusy(true);
                        try {
                          await onAddTask({
                            roleLabel: newTaskRole.trim(),
                            assigneeId: newTaskAssigneeId || null,
                            isRequired: newTaskRequired,
                          });
                          setNewTaskRole('');
                          setNewTaskAssigneeId('');
                          setNewTaskRequired(true);
                        } catch (err: any) {
                          setToast(err?.message || 'Unable to add task.');
                        } finally {
                          setTaskActionBusy(false);
                        }
                      }}
                    >
                      + ADD TASK
                    </Button>
                  </div>
                )}
              </div>

              {/* Phase 2: Publishing & Schedule Lifecycle */}
              <div className="spec-block" style={{ marginTop: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <div>
                    <span className="eyebrow">PUBLISHING LIFECYCLE</span>
                    <h3>SCHEDULE &amp; TIMEZONE</h3>
                  </div>
                  {awaitingConfirmation && <Pill>AWAITING CONFIRMATION</Pill>}
                  {item.status === 'Publishing Failed' && <Pill>PUBLISHING FAILED</Pill>}
                </div>

                {item.scheduledAt && (
                  <p className="muted" style={{ fontSize: '0.8rem', margin: '6px 0' }}>
                    Planned publish: <strong>{formatScheduledDateTime(item.scheduledAt, item.scheduledTimezone || 'Asia/Kolkata')}</strong> ({item.scheduledTimezone || 'Asia/Kolkata'})
                  </p>
                )}
                {item.status === 'Publishing Failed' && item.publishingFailureReason && (
                  <p style={{ fontSize: '0.8rem', color: 'var(--red)', margin: '6px 0' }}>
                    <strong>Failure reason:</strong> {item.publishingFailureReason}
                  </p>
                )}

                {canWrite && onScheduleItem && ['Approved', 'Scheduled', 'Publishing Failed'].includes(item.status) && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', marginTop: '8px' }}>
                    <Field label="PUBLISH DATE">
                      <Input type="date" value={schedDate} disabled={schedBusy} onChange={(e) => setSchedDate(e.target.value)} />
                    </Field>
                    <Field label="PUBLISH TIME">
                      <Input type="time" value={schedTime} disabled={schedBusy} onChange={(e) => setSchedTime(e.target.value)} />
                    </Field>
                    <Field label="IANA TIMEZONE">
                      <Select aria-label="Schedule timezone" value={schedZone} disabled={schedBusy} onChange={(e) => setSchedZone(e.target.value)}>
                        {COMMON_TIMEZONES.map((tz) => (
                          <option key={tz} value={tz}>{tz}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="SCHEDULING METHOD">
                      <Select aria-label="Scheduling method" value={schedMethod} disabled={schedBusy} onChange={(e) => setSchedMethod(e.target.value as SchedulingMethod)}>
                        {SCHEDULING_METHODS.map((m) => (
                          <option key={m.value} value={m.value}>{m.label}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="PUBLISHER">
                      <Select aria-label="Publisher" value={schedPublisherId} disabled={schedBusy} onChange={(e) => setSchedPublisherId(e.target.value)}>
                        <option value="">Unassigned</option>
                        {teamMembers.map((m) => (
                          <option key={m.id} value={m.id}>{m.full_name}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label={item.status === 'Scheduled' ? 'RESCHEDULE REASON' : 'SCHEDULE NOTE (OPTIONAL)'}>
                      <Input
                        placeholder={item.status === 'Scheduled' ? 'Why was the publish slot moved?' : 'Optional note...'}
                        value={schedReason}
                        disabled={schedBusy}
                        onChange={(e) => setSchedReason(e.target.value)}
                      />
                    </Field>
                    <div style={{ gridColumn: '1 / -1', display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <Button
                        type="button"
                        variant="primary"
                        disabled={schedBusy || !schedDate || !schedTime}
                        onClick={async () => {
                          setSchedError(null);
                          if (item.status === 'Scheduled' && schedReason.trim().length < 3) {
                            setSchedError('Please provide a reschedule reason (min 3 characters).');
                            return;
                          }
                          const utcIso = localDateTimeInZoneToUtcIso(schedDate, schedTime, schedZone);
                          if (!utcIso) {
                            setSchedError('Enter a valid date, time, and timezone.');
                            return;
                          }
                          setSchedBusy(true);
                          try {
                            await onScheduleItem({
                              scheduledAt: utcIso,
                              scheduledTimezone: schedZone,
                              schedulingMethod: schedMethod,
                              publisherId: schedPublisherId || null,
                              reason: schedReason.trim() || undefined,
                            });
                            setToast(item.status === 'Scheduled' ? 'Schedule updated.' : 'Item scheduled.');
                            setSchedReason('');
                          } catch (err: any) {
                            setSchedError(err?.message || 'Unable to schedule item.');
                          } finally {
                            setSchedBusy(false);
                          }
                        }}
                      >
                        {schedBusy ? 'SAVING...' : item.status === 'Scheduled' ? 'RESCHEDULE' : 'SCHEDULE PUBLICATION'}
                      </Button>
                    </div>
                    {schedError && (
                      <div style={{ gridColumn: '1 / -1', color: 'var(--red)', fontSize: '0.78rem' }}>{schedError}</div>
                    )}
                  </div>
                )}

                {canWrite && onReportPublishingFailure && item.status === 'Scheduled' && (
                  <div style={{ display: 'flex', gap: '6px', marginTop: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <Input
                      placeholder="Report publishing failure reason..."
                      value={failureReason}
                      disabled={schedBusy}
                      onChange={(e) => setFailureReason(e.target.value)}
                      style={{ flex: '1 1 200px' }}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={schedBusy || failureReason.trim().length < 3}
                      onClick={async () => {
                        setSchedBusy(true);
                        setSchedError(null);
                        try {
                          await onReportPublishingFailure(failureReason.trim());
                          setFailureReason('');
                          setToast('Marked as Publishing Failed.');
                        } catch (err: any) {
                          setSchedError(err?.message || 'Unable to report failure.');
                        } finally {
                          setSchedBusy(false);
                        }
                      }}
                    >
                      REPORT FAILURE
                    </Button>
                  </div>
                )}

                {(item.scheduleHistory || []).length > 0 && (
                  <div style={{ marginTop: '10px' }}>
                    <span className="eyebrow">SCHEDULE HISTORY</span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '4px' }}>
                      {(item.scheduleHistory || []).map((h) => (
                        <div key={h.id} style={{ fontSize: '0.76rem', color: 'var(--grey)' }}>
                          {formatScheduledDateTime(h.scheduledAt, h.scheduledTimezone)} · {h.schedulingMethod}
                          {h.reason ? ` — "${h.reason}"` : ''}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Phase 6: Pre-Publish Checklist Gate & Auto-Publish */}
                {(() => {
                  const autoPublishReadiness = evaluateAutoPublishReadiness(item, item.scheduledAt);
                  const isAutoOn = Boolean(item.autoPublishEnabled);
                  return (
                    <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--line)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <div>
                          <span className="eyebrow">PRE-PUBLISH GATE</span>
                          <strong style={{ display: 'block', fontSize: '0.84rem' }}>
                            AUTO-PUBLISH: {isAutoOn ? 'ENABLED' : 'DISABLED'}
                          </strong>
                        </div>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          {canWrite && onToggleAutoPublish && (
                            <Button
                              type="button"
                              variant={isAutoOn ? 'secondary' : 'primary'}
                              disabled={autoPublishBusy || (!isAutoOn && !autoPublishReadiness.ok)}
                              onClick={async () => {
                                setAutoPublishBusy(true);
                                setAutoPublishError(null);
                                try {
                                  await onToggleAutoPublish(!isAutoOn);
                                  setToast(!isAutoOn ? 'Auto-publish enabled.' : 'Auto-publish disabled.');
                                } catch (err: any) {
                                  setAutoPublishError(err?.message || 'Unable to update auto-publish.');
                                } finally {
                                  setAutoPublishBusy(false);
                                }
                              }}
                            >
                              {autoPublishBusy
                                ? 'SAVING...'
                                : isAutoOn
                                ? 'Disable Auto-Publish'
                                : 'Schedule Auto-Publish'}
                            </Button>
                          )}
                          {canWrite && onTriggerPublishScheduled && (
                            <Button
                              type="button"
                              variant="secondary"
                              disabled={publishNowBusy}
                              onClick={async () => {
                                setPublishNowBusy(true);
                                setPublishNowError(null);
                                try {
                                  const res = await onTriggerPublishScheduled();
                                  if (res && res.ok === false) {
                                    setPublishNowError(res.error || 'Publish trigger failed.');
                                  } else {
                                    const count = res && typeof res.published === 'number' ? res.published : 0;
                                    setToast(`Publish check complete (${count} published).`);
                                  }
                                } catch (err: any) {
                                  setPublishNowError(err?.message || 'Unable to trigger scheduled publish.');
                                } finally {
                                  setPublishNowBusy(false);
                                }
                              }}
                            >
                              {publishNowBusy ? 'PUBLISHING...' : 'Publish Due Now'}
                            </Button>
                          )}
                        </div>
                      </div>

                      {!autoPublishReadiness.ok && !isAutoOn && (
                        <div style={{ marginTop: '6px', fontSize: '0.78rem', color: 'var(--red)' }}>
                          <strong>Missing for Auto-Publish:</strong>{' '}
                          {autoPublishReadiness.missing.join(' • ')}
                        </div>
                      )}
                      {autoPublishError && (
                        <div style={{ marginTop: '6px', fontSize: '0.78rem', color: 'var(--red)' }}>
                          {autoPublishError}
                        </div>
                      )}
                      {publishNowError && (
                        <div style={{ marginTop: '6px', fontSize: '0.78rem', color: 'var(--red)' }}>
                          {publishNowError}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Phase 3: Confirm Publication */}
                {canWrite && onConfirmPublication && item.status === 'Scheduled' && (
                  <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--line)' }}>
                    {!showPublishConfirm ? (
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => {
                          setConfirmPubError(null);
                          setShowPublishConfirm(true);
                        }}
                      >
                        CONFIRM PUBLICATION
                      </Button>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px', background: 'var(--surface-2)', border: '1px solid var(--line)', borderRadius: '4px' }}>
                        <span className="eyebrow">CONFIRM PUBLICATION TO POSTED</span>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
                          <Field label="ACTUAL PUBLISH DATE">
                            <Input type="date" value={confirmPubDate} disabled={confirmPubBusy} onChange={(e) => setConfirmPubDate(e.target.value)} />
                          </Field>
                          <Field label="ACTUAL PUBLISH TIME">
                            <Input type="time" value={confirmPubTime} disabled={confirmPubBusy} onChange={(e) => setConfirmPubTime(e.target.value)} />
                          </Field>
                        </div>
                        <Field
                          label={
                            doesContentTypeRequirePublishedUrl(item.type)
                              ? 'PUBLISHED URL (REQUIRED)'
                              : 'PUBLISHED URL (OPTIONAL FOR STORY)'
                          }
                        >
                          <Input
                            type="url"
                            placeholder="https://www.instagram.com/reel/..."
                            value={confirmPubUrl}
                            disabled={confirmPubBusy}
                            onChange={(e) => setConfirmPubUrl(e.target.value)}
                          />
                        </Field>
                        {confirmPubError && (
                          <div style={{ color: 'var(--red)', fontSize: '0.78rem' }}>{confirmPubError}</div>
                        )}
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          <Button
                            type="button"
                            variant="primary"
                            disabled={confirmPubBusy || !confirmPubDate || !confirmPubTime}
                            onClick={async () => {
                              setConfirmPubError(null);
                              const urlReq = doesContentTypeRequirePublishedUrl(item.type);
                              const urlCheck = validatePublishedUrl(confirmPubUrl, { required: urlReq });
                              if (!urlCheck.ok) {
                                setConfirmPubError(urlCheck.error);
                                return;
                              }
                              const utcIso = localDateTimeInZoneToUtcIso(
                                confirmPubDate,
                                confirmPubTime,
                                item.scheduledTimezone || 'Asia/Kolkata'
                              );
                              if (!utcIso) {
                                setConfirmPubError('Enter a valid publish date and time.');
                                return;
                              }
                              setConfirmPubBusy(true);
                              try {
                                await onConfirmPublication({
                                  actualPublishedAt: utcIso,
                                  publishedUrl: urlCheck.url || undefined,
                                });
                                setShowPublishConfirm(false);
                                setToast('Publication confirmed.');
                              } catch (err: any) {
                                setConfirmPubError(err?.message || 'Unable to confirm publication.');
                              } finally {
                                setConfirmPubBusy(false);
                              }
                            }}
                          >
                            {confirmPubBusy ? 'CONFIRMING...' : 'MARK AS POSTED'}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={confirmPubBusy}
                            onClick={() => setShowPublishConfirm(false)}
                          >
                            CANCEL
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Phase 3: Published URL, Correction & History */}
                {item.status === 'Posted' && (
                  <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--line)' }}>
                    <span className="eyebrow">PUBLISHED RECORD</span>
                    {item.actualPublishedAt && (
                      <p className="muted" style={{ fontSize: '0.8rem', margin: '4px 0' }}>
                        Published at: <strong>{formatScheduledDateTime(item.actualPublishedAt, item.scheduledTimezone || 'Asia/Kolkata')}</strong>
                      </p>
                    )}
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '4px' }}>
                      {item.publishedUrl ? (
                        <a
                          href={item.publishedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ fontSize: '0.8rem', color: 'var(--red)', textDecoration: 'underline', wordBreak: 'break-all' }}
                        >
                          {item.publishedUrl} ↗
                        </a>
                      ) : (
                        <span className="muted" style={{ fontSize: '0.8rem' }}>No external published URL attached</span>
                      )}
                      {canWrite && onUpdatePublishedUrl && (
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => {
                            setUrlError(null);
                            setEditUrlOpen((v) => !v);
                          }}
                        >
                          {editUrlOpen ? 'CLOSE URL EDIT' : 'CORRECT URL'}
                        </Button>
                      )}
                    </div>

                    {editUrlOpen && onUpdatePublishedUrl && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px' }}>
                        <Input
                          type="url"
                          placeholder="https://www.instagram.com/reel/..."
                          value={nextPublishedUrl}
                          onChange={(e) => setNextPublishedUrl(e.target.value)}
                        />
                        <Input
                          placeholder="Reason for URL correction (min 3 chars)..."
                          value={urlCorrectionReason}
                          onChange={(e) => setUrlCorrectionReason(e.target.value)}
                        />
                        {urlError && <div style={{ color: 'var(--red)', fontSize: '0.78rem' }}>{urlError}</div>}
                        <div>
                          <Button
                            type="button"
                            variant="primary"
                            onClick={async () => {
                              setUrlError(null);
                              const check = validatePublishedUrl(nextPublishedUrl, { required: true });
                              if (!check.ok || !check.url) {
                                setUrlError(check.ok ? 'Published URL is required.' : check.error);
                                return;
                              }
                              if (urlCorrectionReason.trim().length < 3) {
                                setUrlError('Reason is required (min 3 characters).');
                                return;
                              }
                              try {
                                await onUpdatePublishedUrl({
                                  publishedUrl: check.url,
                                  reason: urlCorrectionReason.trim(),
                                });
                                setEditUrlOpen(false);
                                setUrlCorrectionReason('');
                                setToast('Published URL updated.');
                              } catch (err: any) {
                                setUrlError(err?.message || 'Unable to update URL.');
                              }
                            }}
                          >
                            SAVE URL CORRECTION
                          </Button>
                        </div>
                      </div>
                    )}

                    {(item.urlHistory || []).length > 0 && (
                      <div style={{ marginTop: '8px' }}>
                        <span className="eyebrow">URL HISTORY</span>
                        {(item.urlHistory || []).map((u) => (
                          <div key={u.id} style={{ fontSize: '0.75rem', color: 'var(--grey)' }}>
                            {u.publishedUrl} {u.reason ? `— "${u.reason}"` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Phase 3: Case Study Generator (reuses item data via source_item_id UNIQUE) */}
              {item.status === 'Posted' && (
                <div className="spec-block" style={{ marginTop: '14px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div>
                      <span className="eyebrow">CASE STUDY (LINKED TO ITEM)</span>
                      <h3>CASE STUDY RECORD</h3>
                    </div>
                    <Pill>{(item.caseStudy?.status || csStatus).toUpperCase()}</Pill>
                  </div>
                  <p className="muted" style={{ fontSize: '0.78rem', margin: '6px 0' }}>
                    Linked item: <strong>{item.title}</strong> · {item.references.length} references · {item.assets.length} assets
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <Field label="CHALLENGE">
                      <Textarea
                        rows={2}
                        disabled={!canWrite || csBusy}
                        placeholder="What problem or campaign goal did this piece address?"
                        value={csChallenge}
                        onChange={(e) => setCsChallenge(e.target.value)}
                      />
                    </Field>
                    <Field label="EXECUTION">
                      <Textarea
                        rows={2}
                        disabled={!canWrite || csBusy}
                        placeholder="How was the creative executed?"
                        value={csExecution}
                        onChange={(e) => setCsExecution(e.target.value)}
                      />
                    </Field>
                    <Field label="OUTCOME SUMMARY">
                      <Textarea
                        rows={2}
                        disabled={!canWrite || csBusy}
                        placeholder="Key results, audience response, or learnings..."
                        value={csOutcome}
                        onChange={(e) => setCsOutcome(e.target.value)}
                      />
                    </Field>
                    {canWrite && onUpsertCaseStudy && (
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <Select
                          aria-label="Case study status"
                          value={csStatus}
                          disabled={csBusy}
                          onChange={(e) => setCsStatus(e.target.value as CaseStudyStatus)}
                          style={{ width: 'auto' }}
                        >
                          <option value="draft">Draft</option>
                          <option value="published">Published</option>
                        </Select>
                        <Button
                          type="button"
                          variant="primary"
                          disabled={csBusy}
                          onClick={async () => {
                            setCsBusy(true);
                            try {
                              await onUpsertCaseStudy({
                                challenge: csChallenge,
                                execution: csExecution,
                                outcomeSummary: csOutcome,
                                status: csStatus,
                              });
                              setToast('Case study saved.');
                            } catch (err: any) {
                              setToast(err?.message || 'Unable to save case study.');
                            } finally {
                              setCsBusy(false);
                            }
                          }}
                        >
                          {csBusy ? 'SAVING...' : 'SAVE CASE STUDY'}
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Phase 4 & 5: Automated Instagram Analytics Sync + Manual Fallback */}
              {item.status === 'Posted' && (() => {
                const isIgPost = Boolean(extractInstagramShortcode(item.publishedUrl));
                const syncBadgeLabel =
                  item.metricsSyncStatus === 'synced'
                    ? 'AUTO-SYNCED'
                    : item.metricsSyncStatus === 'not_configured'
                      ? 'AWAITING META TOKEN'
                      : item.metricsSyncStatus === 'error'
                        ? 'SYNC ERROR'
                        : isIgPost
                          ? 'AUTO-SYNC READY'
                          : 'NULL-SAFE';
                return (
                <div className="spec-block" style={{ marginTop: '14px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <div>
                      <span className="eyebrow">INSTAGRAM PERFORMANCE ANALYTICS</span>
                      <h3>METRIC SNAPSHOTS ({(item.metricSnapshots || []).length})</h3>
                    </div>
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <Pill>{syncBadgeLabel}</Pill>
                      {canWrite && isIgPost && onSyncInstagramMetrics && (
                        <Button
                          type="button"
                          variant="primary"
                          disabled={syncBusy}
                          onClick={async () => {
                            setSyncBusy(true);
                            try {
                              const res = await onSyncInstagramMetrics();
                              if (res && !res.ok) {
                                setToast(res.error || 'Auto-sync unavailable.');
                              } else {
                                setToast('Instagram metrics synced.');
                              }
                            } catch (err: any) {
                              setToast(err?.message || 'Unable to sync Instagram metrics.');
                            } finally {
                              setSyncBusy(false);
                            }
                          }}
                        >
                          {syncBusy ? 'SYNCING...' : 'SYNC NOW'}
                        </Button>
                      )}
                      {canWrite && onAddMetricSnapshot && (
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => setShowManualMetrics((v) => !v)}
                        >
                          {showManualMetrics ? 'HIDE MANUAL' : 'MANUAL FALLBACK'}
                        </Button>
                      )}
                    </div>
                  </div>

                  {item.metricsLastSyncedAt && (
                    <p className="muted" style={{ fontSize: '0.76rem', margin: '4px 0' }}>
                      Last auto-synced: <strong>{formatScheduledDateTime(item.metricsLastSyncedAt, item.scheduledTimezone || 'Asia/Kolkata')}</strong>
                    </p>
                  )}
                  {item.metricsSyncError && (
                    <p style={{ fontSize: '0.76rem', color: 'var(--grey)', margin: '4px 0' }}>
                      {item.metricsSyncError}
                    </p>
                  )}

                  {(item.metricSnapshots || []).length > 0 && (() => {
                    const latest = (item.metricSnapshots || [])[0];
                    return (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '6px', marginTop: '8px', padding: '8px', background: 'var(--surface-2)', border: '1px solid var(--line)', borderRadius: '4px' }}>
                        <div><small className="muted">VIEWS</small><div><strong>{formatMetricValue(latest.views)}</strong></div></div>
                        <div><small className="muted">REACH</small><div><strong>{formatMetricValue(latest.reach)}</strong></div></div>
                        <div><small className="muted">LIKES</small><div><strong>{formatMetricValue(latest.likes)}</strong></div></div>
                        <div><small className="muted">COMMENTS</small><div><strong>{formatMetricValue(latest.commentsCount)}</strong></div></div>
                        <div><small className="muted">SHARES</small><div><strong>{formatMetricValue(latest.shares)}</strong></div></div>
                        <div><small className="muted">SAVES</small><div><strong>{formatMetricValue(latest.saves)}</strong></div></div>
                        <div><small className="muted">PROFILE VISITS</small><div><strong>{formatMetricValue(latest.profileVisits)}</strong></div></div>
                        <div><small className="muted">FOLLOWS</small><div><strong>{formatMetricValue(latest.follows)}</strong></div></div>
                        <div><small className="muted">LINK CLICKS</small><div><strong>{formatMetricValue(latest.linkClicks)}</strong></div></div>
                        <div><small className="muted">AVG WATCH</small><div><strong>{formatMetricValue(latest.avgWatchTimeSec, 's')}</strong></div></div>
                      </div>
                    );
                  })()}

                  {canWrite && onAddMetricSnapshot && showManualMetrics && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '6px', marginTop: '10px' }}>
                      <Field label="VIEWS"><Input aria-label="Metric Views" placeholder="—" value={metricFields.views} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, views: e.target.value }))} /></Field>
                      <Field label="REACH"><Input aria-label="Metric Reach" placeholder="—" value={metricFields.reach} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, reach: e.target.value }))} /></Field>
                      <Field label="LIKES"><Input aria-label="Metric Likes" placeholder="—" value={metricFields.likes} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, likes: e.target.value }))} /></Field>
                      <Field label="COMMENTS"><Input aria-label="Metric Comments" placeholder="—" value={metricFields.commentsCount} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, commentsCount: e.target.value }))} /></Field>
                      <Field label="SHARES"><Input aria-label="Metric Shares" placeholder="—" value={metricFields.shares} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, shares: e.target.value }))} /></Field>
                      <Field label="SAVES"><Input aria-label="Metric Saves" placeholder="—" value={metricFields.saves} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, saves: e.target.value }))} /></Field>
                      <Field label="PROFILE VISITS"><Input aria-label="Metric Profile Visits" placeholder="—" value={metricFields.profileVisits} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, profileVisits: e.target.value }))} /></Field>
                      <Field label="FOLLOWS"><Input aria-label="Metric Follows" placeholder="—" value={metricFields.follows} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, follows: e.target.value }))} /></Field>
                      <Field label="LINK CLICKS"><Input aria-label="Metric Link Clicks" placeholder="—" value={metricFields.linkClicks} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, linkClicks: e.target.value }))} /></Field>
                      <Field label="AVG WATCH (S)"><Input aria-label="Metric Avg Watch Time" placeholder="—" value={metricFields.avgWatchTimeSec} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, avgWatchTimeSec: e.target.value }))} /></Field>
                      <Field label="SNAPSHOT NOTE" className="span-2">
                        <Input placeholder="Optional note (e.g. 48h post-publish check)" value={metricFields.notes} disabled={metricBusy} onChange={(e) => setMetricFields((p) => ({ ...p, notes: e.target.value }))} />
                      </Field>
                      {metricError && (
                        <div style={{ gridColumn: '1 / -1', color: 'var(--red)', fontSize: '0.78rem' }}>{metricError}</div>
                      )}
                      <div style={{ gridColumn: '1 / -1' }}>
                        <Button
                          type="button"
                          variant="primary"
                          disabled={metricBusy}
                          onClick={async () => {
                            setMetricError(null);
                            const parsed = buildMetricSnapshotInput(metricFields);
                            if (!parsed.ok) {
                              setMetricError(parsed.error);
                              return;
                            }
                            setMetricBusy(true);
                            try {
                              await onAddMetricSnapshot(parsed.data);
                              setMetricFields({
                                views: '',
                                reach: '',
                                likes: '',
                                commentsCount: '',
                                shares: '',
                                saves: '',
                                profileVisits: '',
                                follows: '',
                                linkClicks: '',
                                avgWatchTimeSec: '',
                                notes: '',
                              });
                              setToast('Metric snapshot saved.');
                            } catch (err: any) {
                              setMetricError(err?.message || 'Unable to save metric snapshot.');
                            } finally {
                              setMetricBusy(false);
                            }
                          }}
                        >
                          {metricBusy ? 'SAVING...' : 'SAVE METRIC SNAPSHOT'}
                        </Button>
                      </div>
                    </div>
                  )}

                  {(item.metricSnapshots || []).length > 0 && (
                    <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <span className="eyebrow">SNAPSHOT HISTORY</span>
                      {(item.metricSnapshots || []).map((s) => (
                        <div key={s.id} style={{ fontSize: '0.76rem', color: 'var(--grey)' }}>
                          {formatScheduledDateTime(s.capturedAt, item.scheduledTimezone || 'Asia/Kolkata')} · {s.source.toUpperCase()} · Views {formatMetricValue(s.views)} · Reach {formatMetricValue(s.reach)} · Likes {formatMetricValue(s.likes)}
                          {s.notes ? ` — "${s.notes}"` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                );
              })()}

              <div className="spec-block">
                <span className="eyebrow">AUTO-ATTACHED SPECS</span>
                <h3>{item.type.toUpperCase()}</h3>
                <div>
                  {item.specs.map((x) => (
                    <Pill key={x}>{x}</Pill>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === 'copy' && (
            <div className="copy-fields">
              {isCarousel ? (
                <div className="carousel-slides-wrap">
                  <div className="carousel-header-bar">
                    <div className="carousel-header-title">
                      <strong>CAROUSEL SLIDES ({slides.length}/5)</strong>
                      <small>Max 5 slides allowed for carousels</small>
                    </div>
                    {canWrite && (
                      <Button
                        type="button"
                        variant="primary"
                        onClick={handleAddSlide}
                        disabled={slides.length >= 5}
                      >
                        {slides.length >= 5 ? 'MAX 5 REACHED' : '+ ADD SLIDE'}
                      </Button>
                    )}
                  </div>
                  <div className="carousel-slides-container">
                    {slides.map((slideText, idx) => (
                      <div key={idx} className="carousel-slide-card">
                        <div className="carousel-slide-head">
                          <span className="carousel-slide-badge">
                            SLIDE {String(idx + 1).padStart(2, '0')}
                            <span className="carousel-slide-tag">
                              — {SLIDE_HINTS[idx] || `SLIDE ${idx + 1}`}
                            </span>
                          </span>
                          {canWrite && slides.length > 1 && (
                            <button
                              type="button"
                              className="carousel-btn-remove"
                              onClick={() => handleRemoveSlide(idx)}
                              title="Delete slide"
                            >
                              ✕ REMOVE
                            </button>
                          )}
                        </div>
                        <Textarea
                          rows={3}
                          value={slideText}
                          disabled={!canWrite}
                          placeholder={`Enter on-screen text for slide ${idx + 1}...`}
                          onChange={(e) => handleSlideChange(idx, e.target.value)}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <Field label="ON-SCREEN TEXT — ONE SCENE PER LINE" required>
                  <Textarea
                    rows={6}
                    value={item.copy.onScreen}
                    disabled={!canWrite}
                    onChange={(e) => canWrite && onCopy('onScreen', e.target.value)}
                  />
                </Field>
              )}
              <Field label="CAPTION" required>
                <Textarea
                  rows={6}
                  value={item.copy.caption}
                  disabled={!canWrite}
                  onChange={(e) => canWrite && onCopy('caption', e.target.value)}
                />
              </Field>
              <Field label="HASHTAGS — MAX 5">
                <Input
                  value={item.copy.hashtags}
                  disabled={!canWrite}
                  onChange={(e) =>
                    canWrite && onCopy('hashtags', e.target.value.split(' ').slice(0, 5).join(' '))
                  }
                />
              </Field>
              <Field label="CALL TO ACTION" required>
                <Input
                  value={item.copy.cta}
                  disabled={!canWrite}
                  onChange={(e) => canWrite && onCopy('cta', e.target.value)}
                />
              </Field>
              <Field label="VOICEOVER OR SCRIPT">
                <Textarea
                  rows={8}
                  value={item.copy.script}
                  disabled={!canWrite}
                  onChange={(e) => canWrite && onCopy('script', e.target.value)}
                />
              </Field>
            </div>
          )}

          {tab === 'shots' && (
            <div>
              <div className="shot-head">
                <div>
                  <span className="eyebrow">PRODUCTION ORDER</span>
                  <h3>{isCarousel ? 'SLIDE LIST (MAX 5)' : 'SHOT / SLIDE LIST'}</h3>
                </div>
                {canWrite && (
                  <Button
                    disabled={isCarousel && item.shots.length >= 5}
                    onClick={() => {
                      if (!canWrite || (isCarousel && item.shots.length >= 5)) return;
                      onUpdate({
                        shots: [
                          ...item.shots,
                          {
                            order: String(item.shots.length + 1).padStart(2, '0'),
                            visual: '',
                            text: '',
                          },
                        ],
                      });
                    }}
                  >
                    {isCarousel && item.shots.length >= 5 ? 'MAX 5 REACHED' : '+ ADD ROW'}
                  </Button>
                )}
              </div>
              {item.shots.map((s, index) => (
                <div className="shot-row" key={index}>
                  <Input
                    value={s.order}
                    disabled={!canWrite}
                    onChange={(e) => {
                      if (!canWrite) return;
                      const n = [...item.shots];
                      n[index] = { ...s, order: e.target.value };
                      onUpdate({ shots: n });
                    }}
                  />
                  <Textarea
                    rows={2}
                    placeholder="Visual description"
                    value={s.visual}
                    disabled={!canWrite}
                    onChange={(e) => {
                      if (!canWrite) return;
                      const n = [...item.shots];
                      n[index] = { ...s, visual: e.target.value };
                      onUpdate({ shots: n });
                    }}
                  />
                  <Textarea
                    rows={2}
                    placeholder="Text on screen"
                    value={s.text}
                    disabled={!canWrite}
                    onChange={(e) => {
                      if (!canWrite) return;
                      const n = [...item.shots];
                      n[index] = { ...s, text: e.target.value };
                      onUpdate({ shots: n });
                    }}
                  />
                </div>
              ))}
            </div>
          )}

          {tab === 'assets' && (
            <>
              <div className="spec-block" style={{ marginBottom: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <div>
                    <span className="eyebrow">META GRAPH API MEDIA STAGING</span>
                    <h3>STAGE FOR PUBLISH</h3>
                  </div>
                  <Pill>{item.stagedMediaUrl ? 'STAGED' : 'NOT STAGED'}</Pill>
                </div>

                {item.stagedMediaUrl && (
                  <p style={{ fontSize: '0.8rem', margin: '6px 0', wordBreak: 'break-all' }}>
                    Staged URL:{' '}
                    <a href={item.stagedMediaUrl} target="_blank" rel="noopener noreferrer">
                      {item.stagedMediaUrl}
                    </a>
                  </p>
                )}

                {canWrite && onStageMedia && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' }}>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <Input
                        placeholder="Paste Google Drive link (Anyone with the link)..."
                        value={stageDriveUrl}
                        disabled={stageBusy}
                        onChange={(e) => setStageDriveUrl(e.target.value)}
                        style={{ flex: '1 1 240px' }}
                      />
                      <Button
                        type="button"
                        variant="primary"
                        disabled={stageBusy || !stageDriveUrl.trim()}
                        onClick={async () => {
                          const input = { driveUrl: stageDriveUrl.trim() };
                          setLastStageInput(input);
                          setStageBusy(true);
                          setStageError(null);
                          try {
                            const res = await onStageMedia(input);
                            if (res && res.ok === false) {
                              setStageError(res.error || 'Failed to stage media.');
                            } else {
                              setStageDriveUrl('');
                              setToast('Media staged for publishing.');
                            }
                          } catch (err: any) {
                            setStageError(err?.message || 'Failed to stage media.');
                          } finally {
                            setStageBusy(false);
                          }
                        }}
                      >
                        {stageBusy ? 'STAGING...' : 'Stage for Publish'}
                      </Button>
                    </div>

                    {(item.assets || []).some((a) => a.external_url) && (
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <small className="muted">Quick stage existing link:</small>
                        {(item.assets || [])
                          .filter((a) => Boolean(a.external_url))
                          .map((a, idx) => (
                            <Button
                              key={a.id || idx}
                              type="button"
                              variant="secondary"
                              disabled={stageBusy}
                              onClick={async () => {
                                const input = { driveUrl: a.external_url! };
                                setLastStageInput(input);
                                setStageBusy(true);
                                setStageError(null);
                                try {
                                  const res = await onStageMedia(input);
                                  if (res && res.ok === false) {
                                    setStageError(res.error || 'Failed to stage asset.');
                                  } else {
                                    setToast(`Staged "${a.name}".`);
                                  }
                                } catch (err: any) {
                                  setStageError(err?.message || 'Failed to stage asset.');
                                } finally {
                                  setStageBusy(false);
                                }
                              }}
                            >
                              Stage: {a.name}
                            </Button>
                          ))}
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <label style={{ fontSize: '0.78rem' }}>
                        Or upload file directly to staging:{' '}
                        <input
                          type="file"
                          accept="image/*,video/*"
                          disabled={stageBusy}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            const input = { file };
                            setLastStageInput(input);
                            setStageBusy(true);
                            setStageError(null);
                            try {
                              const res = await onStageMedia(input);
                              if (res && res.ok === false) {
                                setStageError(res.error || 'Failed to upload & stage file.');
                              } else {
                                setToast(`Staged "${file.name}".`);
                              }
                            } catch (err: any) {
                              setStageError(err?.message || 'Failed to upload & stage file.');
                            } finally {
                              setStageBusy(false);
                              e.target.value = '';
                            }
                          }}
                        />
                      </label>
                    </div>

                    {stageError && (
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', color: 'var(--red)', fontSize: '0.78rem', flexWrap: 'wrap' }}>
                        <span>{stageError}</span>
                        {lastStageInput && (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={stageBusy}
                            onClick={async () => {
                              setStageBusy(true);
                              setStageError(null);
                              try {
                                const res = await onStageMedia(lastStageInput);
                                if (res && res.ok === false) {
                                  setStageError(res.error || 'Retry failed.');
                                } else {
                                  setToast('Media staged for publishing.');
                                }
                              } catch (err: any) {
                                setStageError(err?.message || 'Retry failed.');
                              } finally {
                                setStageBusy(false);
                              }
                            }}
                          >
                            Retry
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <AssetUploadManager
                itemId={item.id}
                assets={item.assets || []}
                onUpload={onUploadAsset || (async () => {})}
                onAddExternalLink={onAddExternalAsset}
                onDelete={onDeleteAsset || (async () => {})}
                canWrite={canWrite}
                isAdmin={isAdmin}
                canDelete={effectiveCanDelete}
              />
            </>
          )}

          {tab === 'review' && (
            <>
              <div className="review-checklist-section">
                <div className="review-checklist-header">
                  <div>
                    <span className="eyebrow">{item.type.toUpperCase()} VERIFICATION</span>
                    <h3>QUALITY & ALGORITHM CHECKLIST</h3>
                  </div>
                  <div className="review-checklist-actions">
                    <span className="review-checklist-count">
                      {item.checklist.filter((c) => c.done).length} / {item.checklist.length} PASSED
                    </span>
                    {canWrite && (
                      <Button
                        type="button"
                        onClick={() => {
                          onUpdate({
                            checklist: getChecklistForType(item.type).map((label) => ({
                              label,
                              done: false,
                            })),
                          });
                          setToast(`Loaded standard ${item.type} checklist.`);
                        }}
                        title={`Reset to recommended criteria for ${item.type}`}
                      >
                        SYNC {item.type.toUpperCase()} STANDARD
                      </Button>
                    )}
                  </div>
                </div>

                <div className="review-progress-bar">
                  <div
                    className="review-progress-fill"
                    style={{
                      width: `${
                        item.checklist.length
                          ? (item.checklist.filter((c) => c.done).length / item.checklist.length) * 100
                          : 0
                      }%`,
                    }}
                  />
                </div>

                <div className="checklist">
                  {item.checklist.map((c, index) => (
                    <label key={c.label + index} className={c.done ? 'checked' : ''}>
                      <input
                        type="checkbox"
                        checked={c.done}
                        disabled={!canWrite}
                        onChange={() => {
                          if (!canWrite) return;
                          const n = [...item.checklist];
                          n[index] = { ...c, done: !c.done };
                          onUpdate({ checklist: n });
                        }}
                      />
                      <span>{c.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="comments">
                <div className="comments-header">
                  <span className="eyebrow">REVIEW THREAD</span>
                  {onRefreshComments && (
                    <Button
                      variant="secondary"
                      disabled={commentsLoading}
                      onClick={() => void refreshCommentsThread()}
                    >
                      {commentsLoading ? 'REFRESHING...' : 'REFRESH'}
                    </Button>
                  )}
                </div>

                {commentsLoadError && (
                  <p className="comment-error-banner" role="alert">
                    <span>{commentsLoadError}</span>
                    {onRefreshComments && (
                      <Button variant="secondary" onClick={() => void refreshCommentsThread()}>
                        RETRY
                      </Button>
                    )}
                  </p>
                )}

                {commentsLoading && item.comments.length === 0 ? (
                  <p className="comment-empty-state">Loading comments...</p>
                ) : item.comments.length === 0 ? (
                  <p className="comment-empty-state">No comments yet.</p>
                ) : (
                  item.comments.map((c, idx) => {
                    const authorAvatar = getTeamMemberAvatar(c.author, teamMembers);
                    const deleted = isCommentDeleted(c);
                    const edited = isCommentEdited(c);
                    const mentionNames = resolveMentionDisplayNames(c, mentionCandidates);
                    const viewerCtx = {
                      userId: viewerRole?.userId ?? null,
                      isAdmin,
                      isActive: canComment,
                    };
                    const canEdit = Boolean(c.id && onEditComment && canEditComment(c, viewerCtx));
                    const canRemove = Boolean(
                      c.id && onDeleteComment && canSoftDeleteComment(c, viewerCtx)
                    );
                    const isEditing = Boolean(c.id && editingCommentId === c.id);
                    const isConfirmingDelete = Boolean(c.id && confirmDeleteCommentId === c.id);
                    const isDeletingThis = Boolean(c.id && deletingCommentId === c.id);

                    return (
                      <div
                        key={c.id || idx}
                        className={deleted ? 'comment-row comment-row-deleted' : 'comment-row'}
                      >
                        <Avatar
                          src={authorAvatar.avatarUrl}
                          initials={authorAvatar.initials}
                          name={c.author}
                        />
                        <div className="comment-content">
                          <div className="comment-meta">
                            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                              {c.author}
                              <span className="comment-role-tag">{getUserDesignation(c.author)}</span>
                            </strong>
                            <small>
                              {formatCommentTimestamp(c)}
                              {edited && <span className="comment-edited-tag"> · (edited)</span>}
                              {deleted && <span className="comment-deleted-tag"> · Deleted</span>}
                            </small>
                          </div>

                          {isEditing && c.id ? (
                            <div className="comment-edit-box">
                              <MentionTextarea
                                ariaLabel="Edit comment"
                                rows={3}
                                maxLength={COMMENT_MAX_LENGTH}
                                value={editingBody}
                                disabled={editSubmitting}
                                candidates={mentionCandidates}
                                candidatesError={mentionCandidatesError}
                                selectedMentions={editSelectedMentions}
                                onSelectedMentionsChange={setEditSelectedMentions}
                                onChange={(nextVal) => {
                                  setEditingBody(nextVal);
                                  if (editError) setEditError(null);
                                }}
                              />
                              <div className="comment-composer-meta">
                                <small>
                                  {editingBody.trim().length} / {COMMENT_MAX_LENGTH}
                                </small>
                              </div>
                              {editError && (
                                <p className="comment-error-text" role="alert">
                                  {editError}
                                </p>
                              )}
                              <div className="comment-inline-actions">
                                <Button
                                  disabled={editSubmitting || !editingBody.trim()}
                                  onClick={() => void handleSaveCommentEdit(c.id!)}
                                >
                                  {editSubmitting ? 'SAVING...' : 'SAVE'}
                                </Button>
                                <Button
                                  variant="secondary"
                                  disabled={editSubmitting}
                                  onClick={() => {
                                    setEditingCommentId(null);
                                    setEditingBody('');
                                    setEditSelectedMentions([]);
                                    setEditError(null);
                                  }}
                                >
                                  CANCEL
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <p className={deleted ? 'comment-body comment-body-deleted' : 'comment-body'}>
                              {formatCommentDisplayBody(c)}
                            </p>
                          )}

                          {!deleted && mentionNames.length > 0 && (
                            <div className="comment-mentions-list" aria-label="Mentioned members">
                              {mentionNames.map((name) => (
                                <span key={name} className="comment-mention-chip">
                                  @{name}
                                </span>
                              ))}
                            </div>
                          )}

                          {!deleted && !isEditing && (canEdit || canRemove) && c.id && (
                            <div className="comment-actions-row">
                              {canEdit && !isConfirmingDelete && (
                                <button
                                  type="button"
                                  className="comment-action-btn"
                                  onClick={() => {
                                    setEditingCommentId(c.id!);
                                    setEditingBody(c.text);
                                    setEditSelectedMentions(
                                      hydrateSelectedMentionsForEdit(
                                        c.mentions,
                                        mentionCandidates,
                                        teamMembers
                                      )
                                    );
                                    setEditError(null);
                                    setConfirmDeleteCommentId(null);
                                    setDeleteError(null);
                                  }}
                                >
                                  Edit
                                </button>
                              )}
                              {canRemove && !isConfirmingDelete && (
                                <button
                                  type="button"
                                  className="comment-action-btn comment-action-danger"
                                  onClick={() => {
                                    setConfirmDeleteCommentId(c.id!);
                                    setDeleteError(null);
                                  }}
                                >
                                  Delete
                                </button>
                              )}
                              {isConfirmingDelete && (
                                <div className="comment-delete-confirm">
                                  <span>Delete this comment?</span>
                                  <Button
                                    variant="secondary"
                                    disabled={isDeletingThis}
                                    onClick={() => void handleConfirmDeleteComment(c.id!)}
                                  >
                                    {isDeletingThis ? 'DELETING...' : 'CONFIRM DELETE'}
                                  </Button>
                                  <Button
                                    variant="secondary"
                                    disabled={isDeletingThis}
                                    onClick={() => {
                                      setConfirmDeleteCommentId(null);
                                      setDeleteError(null);
                                    }}
                                  >
                                    CANCEL
                                  </Button>
                                  {deleteError && (
                                    <p className="comment-error-text" role="alert">
                                      {deleteError}
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}

                {canComment && (
                  <div className="comment-composer">
                    <Field label="ADD COMMENT">
                      <MentionTextarea
                        ariaLabel="Add comment"
                        rows={3}
                        maxLength={COMMENT_MAX_LENGTH}
                        value={comment}
                        disabled={commentSubmitting}
                        placeholder="Write a comment... Type @ to mention a team member"
                        candidates={mentionCandidates}
                        candidatesError={mentionCandidatesError}
                        selectedMentions={createSelectedMentions}
                        onSelectedMentionsChange={setCreateSelectedMentions}
                        onChange={(nextVal) => {
                          setComment(nextVal);
                          if (commentError) setCommentError(null);
                        }}
                      />
                    </Field>
                    <div className="comment-composer-meta">
                      <small>
                        {comment.trim().length} / {COMMENT_MAX_LENGTH}
                      </small>
                    </div>
                    {mentionCandidatesError && (
                      <p className="comment-warning-text" role="status">
                        Mention directory unavailable — you can still post plain comments without @mentions.
                      </p>
                    )}
                    {commentError && (
                      <p className="comment-error-text" role="alert">
                        {commentError}
                      </p>
                    )}
                    <Button
                      disabled={commentSubmitting || !comment.trim()}
                      onClick={() => void addComment()}
                    >
                      {commentSubmitting ? 'POSTING...' : 'POST COMMENT'}
                    </Button>
                  </div>
                )}
              </div>

              {(canWrite || canShowApproveAction) && (
                <div className="approval">
                  {canWrite && !isPostApprovalStatus && item.status !== 'In Design/Edit' && (
                    <Button
                      onClick={() => {
                        onUpdate({ status: 'In Design/Edit' });
                        setToast('Changes requested.');
                      }}
                    >
                      REQUEST CHANGES
                    </Button>
                  )}
                  {item.status === 'Idea' && canWrite && (
                    <Button
                      variant="secondary"
                      disabled={!item.size || !item.assigneeId}
                      onClick={() => {
                        onUpdate({ status: 'In Review' });
                        setToast('Moved to In Review.');
                      }}
                    >
                      MOVE TO IN REVIEW
                    </Button>
                  )}
                  {canShowApproveAction && (
                    <Button
                      variant="primary"
                      disabled={isSelfAssigned || approving}
                      onClick={openApproveConfirm}
                    >
                      {isSelfAssigned
                        ? 'Self-Approval Prohibited'
                        : approving
                          ? 'APPROVING...'
                          : 'Approve Item'}
                    </Button>
                  )}
                </div>
              )}
              {item.status === 'Idea' && (!item.size || !item.assigneeId) && canApproveRole && (
                <p className="muted" style={{ fontSize: '0.78rem', marginTop: '6px' }}>
                  Set item size and assignee, then move to In Review before approving.
                </p>
              )}
            </>
          )}

          {tab === 'delays' && (() => {
            const effectiveViewer = viewerRole ?? {
              isDemoMode: true,
              isAdmin,
              isEditor: false,
              isReviewer: false,
              userId: null,
            };
            const canSubmitDelay = canSubmitDelayRevisionForItem(effectiveViewer, {
              assigneeId: item.assigneeId,
              status: item.status,
            });
            const minRevisedUtc = getMinRevisedDueDateUtc(item.originalDueDate, item.dueDate);
            const revisionValidation = validateDelayRevisionInput({
              originalDueDate: item.originalDueDate,
              currentDueDate: item.dueDate,
              revisedDueDate: revisedDateInput,
              reason: delayReasonInput,
              status: item.status,
            });
            const histState = accountability?.historyState;
            const memberNameById = new Map(teamMembers.map((m) => [m.id, m.full_name]));
            const excusedEventIds = new Set((histState?.excuses || []).map((ex) => ex.delay_event_id));
            const isLockedStatus = ['Approved', 'Scheduled', 'Posted', 'Cancelled'].includes(item.status);

            return (
              <div className="delay-tab">
                <div className="delay-deadlines-grid">
                  <div className="delay-deadline-card">
                    <span className="eyebrow">ORIGINAL DEADLINE (IMMUTABLE)</span>
                    <strong>{item.originalDueDate || 'Not set'}</strong>
                    <small>Locked automatically once initial due date is set</small>
                  </div>
                  <div className="delay-deadline-card">
                    <span className="eyebrow">CURRENT / REVISED DEADLINE</span>
                    <strong className={item.isOverdue ? 'perf-danger' : ''}>
                      {item.dueDate || 'Not set'}
                    </strong>
                    <small>
                      {item.originalDueDate && item.dueDate && item.dueDate !== item.originalDueDate
                        ? `Extended past original (${item.originalDueDate})`
                        : 'Current active due date'}
                    </small>
                  </div>
                </div>

                {!item.originalDueDate && canWrite && !isLockedStatus && (
                  <div className="delay-panel">
                    <span className="eyebrow">SET INITIAL DUE DATE</span>
                    <p className="perf-muted">
                      Setting an initial due date locks it as the immutable original deadline.
                    </p>
                    <div className="delay-inline-row">
                      <Input
                        type="date"
                        value={initialDueDateInput}
                        onChange={(e) => setInitialDueDateInput(e.target.value)}
                      />
                      <Button
                        variant="primary"
                        disabled={!initialDueDateInput}
                        onClick={() => {
                          if (!initialDueDateInput) return;
                          onUpdate({
                            dueDate: initialDueDateInput,
                            originalDueDate: initialDueDateInput,
                          });
                          setToast(`Initial due date set to ${initialDueDateInput}.`);
                        }}
                      >
                        SAVE DUE DATE
                      </Button>
                    </div>
                  </div>
                )}

                {item.originalDueDate && (
                  <div className="delay-panel">
                    <span className="eyebrow">SUBMIT DELAY REASON & REVISED DEADLINE</span>
                    {!canSubmitDelay ? (
                      <p className="perf-muted">
                        Read-only: {isLockedStatus
                          ? 'Completed or cancelled items cannot receive delay revisions.'
                          : 'Only an administrator or the assigned team member can submit a delay revision.'}
                      </p>
                    ) : (
                      <div className="delay-form">
                        <Field label={`REVISED DUE DATE (MIN ${minRevisedUtc} UTC)`} required>
                          <Input
                            type="date"
                            min={minRevisedUtc}
                            value={revisedDateInput}
                            onChange={(e) => {
                              setRevisedDateInput(e.target.value);
                              setDelayFormError(null);
                            }}
                          />
                        </Field>
                        <Field label="DELAY REASON (MIN 5 CHARACTERS)" required>
                          <Textarea
                            rows={3}
                            value={delayReasonInput}
                            placeholder="Explain why the deadline moved and the new plan..."
                            onChange={(e) => {
                              setDelayReasonInput(e.target.value);
                              setDelayFormError(null);
                            }}
                          />
                        </Field>
                        {(delayFormError ||
                          (revisedDateInput && revisionValidation.errors.revisedDueDate) ||
                          (delayReasonInput && revisionValidation.errors.reason)) && (
                          <div className="field-error-msg">
                            {delayFormError ||
                              revisionValidation.errors.revisedDueDate ||
                              revisionValidation.errors.reason}
                          </div>
                        )}
                        <Button
                          variant="primary"
                          disabled={!revisionValidation.valid || accountability?.isSubmitting}
                          onClick={async () => {
                            if (!accountability) return;
                            const res = await accountability.onSubmitRevision({
                              itemId: item.id,
                              originalDueDate: item.originalDueDate,
                              currentDueDate: item.dueDate,
                              revisedDueDate: revisedDateInput,
                              reason: delayReasonInput,
                              status: item.status,
                            });
                            if (!res.ok) {
                              setDelayFormError(res.message);
                              return;
                            }
                            setRevisedDateInput('');
                            setDelayReasonInput('');
                            setDelayFormError(null);
                            setToast(res.message);
                          }}
                        >
                          {accountability?.isSubmitting ? 'SUBMITTING...' : 'SUBMIT DELAY REVISION'}
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                <div className="delay-panel">
                  <span className="eyebrow">CHRONOLOGICAL DELAY HISTORY</span>
                  {histState?.status === 'loading' && (
                    <p className="perf-muted">Loading delay history...</p>
                  )}
                  {(histState?.status === 'schema_missing' ||
                    histState?.status === 'permission_denied' ||
                    histState?.status === 'network') && (
                    <p className="field-error-msg">{histState.errorMessage}</p>
                  )}
                  {histState?.status === 'ok' &&
                    histState.events.length === 0 &&
                    histState.revisions.length === 0 &&
                    histState.excuses.length === 0 && (
                      <p className="perf-muted">No delay events or revisions recorded for this item.</p>
                    )}

                  {histState &&
                    (histState.events.length > 0 ||
                      histState.revisions.length > 0 ||
                      histState.excuses.length > 0) && (
                      <div className="delay-timeline">
                        {mergeChronologicalDelayHistory(
                          histState.events,
                          histState.revisions,
                          histState.excuses
                        ).map((entry) => {
                          if (entry.kind === 'event') {
                            const ev = entry.record;
                            const isExcused = excusedEventIds.has(ev.id);
                            const isExcusingThis = excusingEventId === ev.id;
                            const detectedDate = ev.detected_at ? ev.detected_at.slice(0, 10) : 'Unknown date';
                            return (
                              <div key={`event-${ev.id}`} className="delay-timeline-item">
                                <div className="delay-timeline-head">
                                  <strong>
                                    {ev.event_type === 'overdue_revised' ? 'REVISED DEADLINE MISSED' : 'INITIAL DEADLINE MISSED'}
                                  </strong>
                                  <span>{ev.effective_due_date}</span>
                                </div>
                                <small>
                                  Detected {detectedDate} · Original due {ev.original_due_date}
                                  {ev.member_id ? ` · ${memberNameById.get(ev.member_id) || 'Assigned member'}` : ''}
                                </small>
                                {isExcused ? (
                                  <Pill>EXCUSED</Pill>
                                ) : (effectiveViewer.isAdmin || effectiveViewer.isDemoMode) && (
                                  <div className="delay-excuse-box">
                                    {!isExcusingThis ? (
                                      <Button
                                        onClick={() => {
                                          setExcusingEventId(ev.id);
                                          setExcuseReasonInput('');
                                          setExcuseError(null);
                                        }}
                                      >
                                        EXCUSE DELAY
                                      </Button>
                                    ) : (
                                      <div className="delay-excuse-form">
                                        <Input
                                          value={excuseReasonInput}
                                          placeholder="Mandatory excuse reason (min 3 chars)..."
                                          onChange={(e) => {
                                            setExcuseReasonInput(e.target.value);
                                            setExcuseError(null);
                                          }}
                                        />
                                        {excuseError && <div className="field-error-msg">{excuseError}</div>}
                                        <div className="delay-inline-row">
                                          <Button
                                            onClick={() => {
                                              setExcusingEventId(null);
                                              setExcuseReasonInput('');
                                              setExcuseError(null);
                                            }}
                                          >
                                            CANCEL
                                          </Button>
                                          <Button
                                            variant="primary"
                                            disabled={
                                              Boolean(validateAdminReason(excuseReasonInput, 'Excuse reason')) ||
                                              accountability?.isSubmitting
                                            }
                                            onClick={async () => {
                                              if (!accountability) return;
                                              const res = await accountability.onExcuseDelay({
                                                delayEventId: ev.id,
                                                itemId: item.id,
                                                reason: excuseReasonInput,
                                              });
                                              if (!res.ok) {
                                                setExcuseError(res.message);
                                                return;
                                              }
                                              setExcusingEventId(null);
                                              setExcuseReasonInput('');
                                              setToast(res.message);
                                            }}
                                          >
                                            CONFIRM EXCUSE
                                          </Button>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          }

                          if (entry.kind === 'revision') {
                            const rev = entry.record;
                            const submittedDate = rev.created_at ? rev.created_at.slice(0, 10) : 'Unknown date';
                            return (
                              <div key={`revision-${rev.id}`} className="delay-timeline-item">
                                <div className="delay-timeline-head">
                                  <strong>DEADLINE REVISED</strong>
                                  <span>{rev.previous_due_date} ➔ {rev.revised_due_date}</span>
                                </div>
                                <p>{rev.reason}</p>
                                <small>
                                  Submitted {submittedDate} by{' '}
                                  {memberNameById.get(rev.submitted_by) || 'Team member'}
                                </small>
                              </div>
                            );
                          }

                          const ex = entry.record;
                          const excusedDate = ex.created_at ? ex.created_at.slice(0, 10) : 'Unknown date';
                          return (
                            <div key={`excuse-${ex.id}`} className="delay-timeline-item">
                              <div className="delay-timeline-head">
                                <strong>DELAY EXCUSED</strong>
                                <span>{excusedDate}</span>
                              </div>
                              <p>{ex.reason}</p>
                              <small>
                                Excused by {memberNameById.get(ex.excused_by) || 'Administrator'}
                              </small>
                            </div>
                          );
                        })}
                      </div>
                    )}
                </div>
              </div>
            );
          })()}

          {tab === 'changes' && (
            <div className="change-history-list">
              <div className="comments-header">
                <span className="eyebrow">CHANGE HISTORY &amp; ACKNOWLEDGEMENTS</span>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: '12px' }}>
                Tracks status, assignee, priority, post date, creative brief (10-min autosave coalesced), and due date. Acknowledgements are one-way per member.
              </p>

              {changeTracking?.error && (
                <p className="comment-error-banner" role="alert">
                  {changeTracking.error}
                </p>
              )}

              {changeTracking?.loading && changeTracking.events.length === 0 ? (
                <p className="muted">Loading change history…</p>
              ) : !changeTracking || changeTracking.events.length === 0 ? (
                <p className="muted">No tracked changes recorded for this item yet.</p>
              ) : (
                changeTracking.events.map((ev) => {
                  const uid = viewerRole?.userId ?? null;
                  const ackedByMe = isChangeEventAcknowledgedByUser(
                    ev.id,
                    changeTracking.acknowledgements,
                    uid
                  );
                  const canAck = canUserAcknowledgeChangeEvent(ev, uid);
                  const needsMyAck = isChangeEventUnacknowledgedForUser(
                    ev,
                    changeTracking.acknowledgements,
                    uid
                  );
                  const formattedOld = formatChangeValue(ev.field_name, ev.old_value, teamMembers);
                  const formattedNew = formatChangeValue(ev.field_name, ev.new_value, teamMembers);

                  return (
                    <div key={ev.id} className="change-event-card">
                      <div className="change-event-head">
                        <div>
                          <strong>{formatChangeFieldLabel(ev.field_name)}</strong>
                          <span className="muted"> · {ev.actor_name}</span>
                        </div>
                        <span className="muted">
                          {new Date(ev.created_at).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="change-event-summary">{ev.summary}</p>
                      {(ev.old_value !== null || ev.new_value !== null) && (
                        <div className="change-event-diff">
                          <span className="change-val-old">{formattedOld}</span>
                          <span aria-hidden="true">→</span>
                          <span className="change-val-new">{formattedNew}</span>
                        </div>
                      )}
                      <div className="change-event-foot">
                        {ackedByMe ? (
                          <span className="change-ack-badge is-acked">Acknowledged</span>
                        ) : needsMyAck && canAck ? (
                          <Button
                            variant="secondary"
                            disabled={changeTracking.acknowledgingId === ev.id}
                            onClick={async () => {
                              const res = await changeTracking.onAcknowledge(ev.id);
                              if (!res.ok) setToast(res.error);
                              else setToast('Change acknowledged.');
                            }}
                          >
                            {changeTracking.acknowledgingId === ev.id
                              ? 'ACKNOWLEDGING...'
                              : 'ACKNOWLEDGE'}
                          </Button>
                        ) : (
                          <span className="change-ack-badge">Recorded</span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
        {confirmApproveOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm item approval"
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(0, 0, 0, 0.72)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 'var(--space-4)',
              zIndex: 60,
            }}
          >
            <div
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--line)',
                borderRadius: '6px',
                padding: 'var(--space-4)',
                maxWidth: '26rem',
                width: '100%',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-3)',
              }}
            >
              <h3 style={{ margin: 0 }}>Confirm Approval</h3>
              <p style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.5 }}>
                Approve <strong>{item.title}</strong> (current status: <strong>{item.status}</strong>)?
              </p>
              {approvalError && (
                <p className="comment-error-text" role="alert">
                  {approvalError}
                </p>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
                <Button
                  variant="secondary"
                  disabled={approving}
                  onClick={() => {
                    setConfirmApproveOpen(false);
                    setApprovalError(null);
                  }}
                >
                  CANCEL
                </Button>
                <Button
                  variant="primary"
                  disabled={approving}
                  onClick={() => void handleConfirmApprove()}
                >
                  {approving ? 'APPROVING...' : 'CONFIRM APPROVAL'}
                </Button>
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

function DetailReferences({
  item,
  onUpdate,
  canWrite = false,
  referenceLibrary = [],
}: {
  item: Item;
  onUpdate: (patch: Partial<Item>) => void;
  canWrite?: boolean;
  referenceLibrary?: ReferenceItem[];
}) {
  const [collapsedIndices, setCollapsedIndices] = useState<Record<number, boolean>>({});

  const toggleCollapse = (idx: number) => {
    setCollapsedIndices((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  const add = () => {
    if (!canWrite) return;
    onUpdate({
      references: [
        ...item.references,
        { url: '', label: '', instruction: '', type: 'Inspiration' },
      ],
    });
  };

  const addFromLibrary = (selectedKey: string) => {
    if (!canWrite || !selectedKey) return;
    const match = referenceLibrary.find(
      (r) => (r.id || r.url) === selectedKey
    );
    if (!match) return;
    const alreadyLinked = item.references.some(
      (r) =>
        (match.id && r.libraryRefId === match.id) ||
        (match.url && r.url.trim() === match.url.trim())
    );
    if (alreadyLinked) return;
    onUpdate({
      references: [
        ...item.references,
        {
          libraryRefId: match.id ?? null,
          label: match.label,
          url: match.url,
          instruction: match.instruction || '',
          type: match.type || 'Inspiration',
          pillar: match.pillar,
        },
      ],
    });
  };

  const remove = (index: number) => {
    if (!canWrite) return;
    const next = item.references.filter((_, idx) => idx !== index);
    onUpdate({ references: next });
  };

  return (
    <div className="detail-section">
      <div className="shot-head">
        <div>
          <span className="eyebrow">SOURCE MATERIAL</span>
          <h3>REFERENCES & EMBEDDED PREVIEWS</h3>
        </div>
        {canWrite && (
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {referenceLibrary.length > 0 && (
              <Select
                aria-label="Select from Reference Library"
                value=""
                onChange={(e) => addFromLibrary(e.target.value)}
              >
                <option value="">+ From Reference Library...</option>
                {referenceLibrary.map((lib, idx) => (
                  <option key={lib.id || lib.url || idx} value={lib.id || lib.url}>
                    {lib.label} ({lib.type})
                  </option>
                ))}
              </Select>
            )}
            <Button onClick={add}>+ ADD LINK</Button>
          </div>
        )}
      </div>

      {item.references.length ? (
        <div className="reference-list-editor">
          {item.references.map((r, index) => {
            const isCollapsed = !!collapsedIndices[index];
            return (
              <div className="reference-card-editor" key={r.id || index}>
                <div className="reference-card-head">
                  <div className="reference-card-title-group">
                    <span className="reference-card-badge">REF 0{index + 1}</span>
                    <span className="reference-card-type-pill">{r.type}</span>
                    <strong className="reference-card-label-display">
                      {r.label || 'Untitled Reference'}
                    </strong>
                  </div>
                  <div className="reference-card-actions">
                    {r.url && (
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noreferrer"
                        className="reference-card-link-btn"
                        title="Open in new window"
                      >
                        OPEN ↗
                      </a>
                    )}
                    <button
                      type="button"
                      className="reference-card-toggle-btn"
                      onClick={() => toggleCollapse(index)}
                    >
                      {isCollapsed ? 'EXPAND' : 'COLLAPSE'}
                    </button>
                    {canWrite && (
                      <button
                        type="button"
                        className="reference-card-remove-btn"
                        onClick={() => remove(index)}
                        title="Remove reference"
                      >
                        ✕ REMOVE
                      </button>
                    )}
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="reference-card-body">
                    <div className="reference-card-fields">
                      <Field label="REF TYPE">
                        <Select
                          value={r.type}
                          disabled={!canWrite}
                          onChange={(e) => {
                            if (!canWrite) return;
                            const n = [...item.references];
                            n[index] = { ...r, type: e.target.value };
                            onUpdate({ references: n });
                          }}
                        >
                          {[
                            'Inspiration',
                            'Pinterest / Moodboard',
                            'Raw footage (Drive)',
                            'Brand asset',
                            'Competitor/Ad Library',
                            'Social Media',
                            'Design / UI',
                          ].map((x) => (
                            <option key={x}>{x}</option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="LABEL / TITLE">
                        <Input
                          value={r.label}
                          disabled={!canWrite}
                          placeholder="e.g. Trendzilla — Hook reference"
                          onChange={(e) => {
                            if (!canWrite) return;
                            const n = [...item.references];
                            n[index] = { ...r, label: e.target.value };
                            onUpdate({ references: n });
                          }}
                        />
                      </Field>
                      <Field label="REFERENCE LINK (URL)" className="span-2">
                        <Input
                          value={r.url}
                          disabled={!canWrite}
                          placeholder="Paste YouTube, Vimeo, Drive, Instagram, Figma, Image, or Web URL..."
                          onChange={(e) => {
                            if (!canWrite) return;
                            const n = [...item.references];
                            n[index] = { ...r, url: e.target.value };
                            onUpdate({ references: n });
                          }}
                        />
                      </Field>
                      <Field label="EDITOR INSTRUCTION / NOTES" className="span-2">
                        <Input
                          value={r.instruction}
                          disabled={!canWrite}
                          placeholder="What should the editor copy or notice from this reference?"
                          onChange={(e) => {
                            if (!canWrite) return;
                            const n = [...item.references];
                            n[index] = { ...r, instruction: e.target.value };
                            onUpdate({ references: n });
                          }}
                        />
                      </Field>
                    </div>

                    <div className="reference-card-preview-area">
                      <span className="eyebrow" style={{ marginBottom: '0.4rem', display: 'block' }}>
                        LIVE EMBED PREVIEW
                      </span>
                      <ReferenceEmbedPreview
                        url={r.url}
                        label={r.label || `Reference ${index + 1}`}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="muted">No references added. Add one clear source before production.</p>
      )}
    </div>
  );
}
