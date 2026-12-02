import { useCallback, useState } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  formatDemoWriteNotice,
  mapAccountabilityError,
  validateAdminReason,
  validateDelayRevisionInput,
  validateScoreAdjustmentInput,
  type AccountabilityErrorKind,
  type DelayEventRecord,
  type DelayExcuseRecord,
  type DelayRevisionRecord,
} from '@/lib/accountability';

export interface ItemDelayHistoryState {
  status: 'idle' | 'loading' | 'ok' | 'schema_missing' | 'permission_denied' | 'network';
  errorMessage: string | null;
  events: DelayEventRecord[];
  revisions: DelayRevisionRecord[];
  excuses: DelayExcuseRecord[];
}

export interface AccountabilityActionResult {
  ok: boolean;
  isDemo: boolean;
  errorKind?: AccountabilityErrorKind;
  message: string;
  id?: string;
}

const DEMO_EVENTS: DelayEventRecord[] = [
  {
    id: 'demo-de-1',
    item_id: 'demo-3',
    member_id: 'tm_sanchit',
    original_due_date: '2026-11-26',
    effective_due_date: '2026-11-26',
    event_type: 'overdue_initial',
    detected_at: '2026-11-27T00:05:00Z',
  },
];

const DEMO_REVISIONS: DelayRevisionRecord[] = [];
const DEMO_EXCUSES: DelayExcuseRecord[] = [];

export function useAccountability(viewer: {
  isAdmin: boolean;
  isEditor: boolean;
  isReviewer: boolean;
  userId?: string | null;
}) {
  const [historyByItem, setHistoryByItem] = useState<Record<string, ItemDelayHistoryState>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadItemDelayHistory = useCallback(async (itemId: string) => {
    if (!itemId) return;

    if (!isSupabaseConfigured) {
      setHistoryByItem((prev) => ({
        ...prev,
        [itemId]: {
          status: 'ok',
          errorMessage: null,
          events: prev[itemId]?.events ?? DEMO_EVENTS.filter((e) => e.item_id === itemId),
          revisions: prev[itemId]?.revisions ?? DEMO_REVISIONS.filter((r) => r.item_id === itemId),
          excuses: prev[itemId]?.excuses ?? DEMO_EXCUSES,
        },
      }));
      return;
    }

    setHistoryByItem((prev) => ({
      ...prev,
      [itemId]: {
        status: 'loading',
        errorMessage: null,
        events: prev[itemId]?.events ?? [],
        revisions: prev[itemId]?.revisions ?? [],
        excuses: prev[itemId]?.excuses ?? [],
      },
    }));

    try {
      const [evRes, revRes] = await Promise.all([
        supabase
          .from('item_delay_events')
          .select('id, item_id, member_id, original_due_date, effective_due_date, event_type, detected_at')
          .eq('item_id', itemId)
          .order('detected_at', { ascending: false }),
        supabase
          .from('item_delay_revisions')
          .select('id, item_id, delay_event_id, submitted_by, previous_due_date, revised_due_date, original_due_date, reason, created_at')
          .eq('item_id', itemId)
          .order('created_at', { ascending: false }),
      ]);

      if (evRes.error || revRes.error) {
        const mapped = mapAccountabilityError(evRes.error || revRes.error);
        const mappedStatus =
          mapped.kind === 'schema_missing' || mapped.kind === 'permission_denied' || mapped.kind === 'network'
            ? mapped.kind
            : 'network';
        setHistoryByItem((prev) => ({
          ...prev,
          [itemId]: {
            status: mappedStatus,
            errorMessage: mapped.message,
            events: [],
            revisions: [],
            excuses: [],
          },
        }));
        return;
      }

      const events = (evRes.data as DelayEventRecord[]) || [];
      const revisions = (revRes.data as DelayRevisionRecord[]) || [];

      let excuses: DelayExcuseRecord[] = [];
      if (events.length > 0) {
        const exRes = await supabase
          .from('item_delay_excuses')
          .select('id, delay_event_id, excused_by, reason, reversal_ledger_id, created_at')
          .in('delay_event_id', events.map((e) => e.id));

        if (!exRes.error && exRes.data) {
          excuses = exRes.data as DelayExcuseRecord[];
        }
      }

      setHistoryByItem((prev) => ({
        ...prev,
        [itemId]: {
          status: 'ok',
          errorMessage: null,
          events,
          revisions,
          excuses,
        },
      }));
    } catch (err) {
      const mapped = mapAccountabilityError(err);
      const mappedStatus =
        mapped.kind === 'schema_missing' || mapped.kind === 'permission_denied'
          ? mapped.kind
          : 'network';
      setHistoryByItem((prev) => ({
        ...prev,
        [itemId]: {
          status: mappedStatus,
          errorMessage: mapped.message,
          events: [],
          revisions: [],
          excuses: [],
        },
      }));
    }
  }, []);

  const submitDelayRevision = useCallback(
    async (input: {
      itemId: string;
      originalDueDate?: string | null;
      currentDueDate?: string | null;
      revisedDueDate: string;
      reason: string;
      status: string;
    }): Promise<AccountabilityActionResult> => {
      if (isSubmitting) {
        return { ok: false, isDemo: !isSupabaseConfigured, message: 'Submission already in progress.' };
      }

      const validation = validateDelayRevisionInput(input);
      if (!validation.valid) {
        const msg =
          validation.errors.general ||
          validation.errors.revisedDueDate ||
          validation.errors.reason ||
          'Invalid delay revision inputs.';
        return { ok: false, isDemo: !isSupabaseConfigured, errorKind: 'validation', message: msg };
      }

      if (!isSupabaseConfigured) {
        const newRev: DelayRevisionRecord = {
          id: `demo-rev-${Date.now()}`,
          item_id: input.itemId,
          delay_event_id: null,
          submitted_by: viewer.userId || 'tm_akshay',
          previous_due_date: input.currentDueDate || input.originalDueDate || '',
          revised_due_date: input.revisedDueDate.trim(),
          original_due_date: input.originalDueDate || '',
          reason: input.reason.trim(),
          created_at: new Date().toISOString(),
        };
        setHistoryByItem((prev) => {
          const cur = prev[input.itemId] ?? { status: 'ok', errorMessage: null, events: [], revisions: [], excuses: [] };
          return {
            ...prev,
            [input.itemId]: { ...cur, status: 'ok', revisions: [newRev, ...cur.revisions] },
          };
        });
        return {
          ok: true,
          isDemo: true,
          id: newRev.id,
          message: formatDemoWriteNotice(`Revised deadline set to ${input.revisedDueDate.trim()}.`),
        };
      }

      setIsSubmitting(true);
      try {
        const { data, error } = await supabase.rpc('submit_item_delay_revision', {
          p_item_id: input.itemId,
          p_reason: input.reason.trim(),
          p_revised_due_date: input.revisedDueDate.trim(),
        });
        if (error) {
          const mapped = mapAccountabilityError(error);
          return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
        }
        await loadItemDelayHistory(input.itemId);
        return {
          ok: true,
          isDemo: false,
          id: typeof data === 'string' ? data : undefined,
          message: `Revised deadline updated to ${input.revisedDueDate.trim()}.`,
        };
      } catch (err) {
        const mapped = mapAccountabilityError(err);
        return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
      } finally {
        setIsSubmitting(false);
      }
    },
    [isSubmitting, loadItemDelayHistory, viewer.userId]
  );

  const excuseDelay = useCallback(
    async (input: { delayEventId: string; itemId: string; reason: string }): Promise<AccountabilityActionResult> => {
      if (isSubmitting) {
        return { ok: false, isDemo: !isSupabaseConfigured, message: 'Action already in progress.' };
      }
      if (!viewer.isAdmin && isSupabaseConfigured) {
        return {
          ok: false,
          isDemo: false,
          errorKind: 'permission_denied',
          message: 'Only workspace administrators can excuse delays.',
        };
      }
      const errMsg = validateAdminReason(input.reason, 'Excuse reason');
      if (errMsg) {
        return { ok: false, isDemo: !isSupabaseConfigured, errorKind: 'validation', message: errMsg };
      }

      if (!isSupabaseConfigured) {
        const excuse: DelayExcuseRecord = {
          id: `demo-exc-${Date.now()}`,
          delay_event_id: input.delayEventId,
          excused_by: viewer.userId || 'tm_akshay',
          reason: input.reason.trim(),
          reversal_ledger_id: null,
          created_at: new Date().toISOString(),
        };
        setHistoryByItem((prev) => {
          const cur = prev[input.itemId] ?? { status: 'ok', errorMessage: null, events: [], revisions: [], excuses: [] };
          return {
            ...prev,
            [input.itemId]: { ...cur, status: 'ok', excuses: [excuse, ...cur.excuses] },
          };
        });
        return {
          ok: true,
          isDemo: true,
          id: excuse.id,
          message: formatDemoWriteNotice('Delay marked as excused.'),
        };
      }

      setIsSubmitting(true);
      try {
        const { data, error } = await supabase.rpc('excuse_item_delay', {
          p_delay_event_id: input.delayEventId,
          p_reason: input.reason.trim(),
        });
        if (error) {
          const mapped = mapAccountabilityError(error);
          return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
        }
        await loadItemDelayHistory(input.itemId);
        return {
          ok: true,
          isDemo: false,
          id: typeof data === 'string' ? data : undefined,
          message: 'Delay excused and penalty reversed.',
        };
      } catch (err) {
        const mapped = mapAccountabilityError(err);
        return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
      } finally {
        setIsSubmitting(false);
      }
    },
    [isSubmitting, loadItemDelayHistory, viewer.isAdmin, viewer.userId]
  );

  const reverseScoreEntry = useCallback(
    async (input: { ledgerId: string; reason: string }): Promise<AccountabilityActionResult> => {
      if (isSubmitting) {
        return { ok: false, isDemo: !isSupabaseConfigured, message: 'Action already in progress.' };
      }
      if (!viewer.isAdmin && isSupabaseConfigured) {
        return {
          ok: false,
          isDemo: false,
          errorKind: 'permission_denied',
          message: 'Only workspace administrators can reverse score entries.',
        };
      }
      const errMsg = validateAdminReason(input.reason, 'Reversal reason');
      if (errMsg) {
        return { ok: false, isDemo: !isSupabaseConfigured, errorKind: 'validation', message: errMsg };
      }

      if (!isSupabaseConfigured) {
        return {
          ok: true,
          isDemo: true,
          message: formatDemoWriteNotice('Score entry reversed.'),
        };
      }

      setIsSubmitting(true);
      try {
        const { data, error } = await supabase.rpc('admin_reverse_score_entry', {
          p_ledger_id: input.ledgerId,
          p_reason: input.reason.trim(),
        });
        if (error) {
          const mapped = mapAccountabilityError(error);
          return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
        }
        return {
          ok: true,
          isDemo: false,
          id: typeof data === 'string' ? data : undefined,
          message: 'Score entry reversed.',
        };
      } catch (err) {
        const mapped = mapAccountabilityError(err);
        return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
      } finally {
        setIsSubmitting(false);
      }
    },
    [isSubmitting, viewer.isAdmin]
  );

  const adjustScore = useCallback(
    async (input: {
      memberId: string;
      pointDelta: number;
      reason: string;
      itemId?: string | null;
      idempotencyKey: string;
    }): Promise<AccountabilityActionResult> => {
      if (isSubmitting) {
        return { ok: false, isDemo: !isSupabaseConfigured, message: 'Action already in progress.' };
      }
      if (!viewer.isAdmin && isSupabaseConfigured) {
        return {
          ok: false,
          isDemo: false,
          errorKind: 'permission_denied',
          message: 'Only workspace administrators can adjust scores.',
        };
      }
      const validation = validateScoreAdjustmentInput(input);
      if (!validation.valid) {
        const msg =
          validation.errors.memberId ||
          validation.errors.pointDelta ||
          validation.errors.reason ||
          'Invalid score adjustment.';
        return { ok: false, isDemo: !isSupabaseConfigured, errorKind: 'validation', message: msg };
      }

      if (!isSupabaseConfigured) {
        return {
          ok: true,
          isDemo: true,
          message: formatDemoWriteNotice(`Adjusted score by ${input.pointDelta > 0 ? '+' : ''}${input.pointDelta} pts.`),
        };
      }

      setIsSubmitting(true);
      try {
        const { data, error } = await supabase.rpc('admin_adjust_score', {
          p_member_id: input.memberId,
          p_point_delta: input.pointDelta,
          p_reason: input.reason.trim(),
          p_item_id: input.itemId || null,
          p_idempotency_key: input.idempotencyKey,
        });
        if (error) {
          const mapped = mapAccountabilityError(error);
          return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
        }
        return {
          ok: true,
          isDemo: false,
          id: typeof data === 'string' ? data : undefined,
          message: `Score adjusted (${input.pointDelta > 0 ? '+' : ''}${input.pointDelta} pts).`,
        };
      } catch (err) {
        const mapped = mapAccountabilityError(err);
        return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
      } finally {
        setIsSubmitting(false);
      }
    },
    [isSubmitting, viewer.isAdmin]
  );

  const runOverdueScan = useCallback(async (): Promise<AccountabilityActionResult> => {
    if (isSubmitting) {
      return { ok: false, isDemo: !isSupabaseConfigured, message: 'Scan already in progress.' };
    }
    if (!viewer.isAdmin && isSupabaseConfigured) {
      return {
        ok: false,
        isDemo: false,
        errorKind: 'permission_denied',
        message: 'Only workspace administrators can run the overdue scan.',
      };
    }

    if (!isSupabaseConfigured) {
      return {
        ok: true,
        isDemo: true,
        message: formatDemoWriteNotice('Overdue scan completed (0 new events).'),
      };
    }

    setIsSubmitting(true);
    try {
      const { data, error } = await supabase.rpc('record_overdue_events');
      if (error) {
        const mapped = mapAccountabilityError(error);
        return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
      }
      const count = Array.isArray(data) ? data.length : 0;
      return {
        ok: true,
        isDemo: false,
        message:
          count === 0
            ? 'Overdue scan completed — no new overdue events.'
            : `Overdue scan recorded ${count} delay ${count === 1 ? 'event' : 'events'}.`,
      };
    } catch (err) {
      const mapped = mapAccountabilityError(err);
      return { ok: false, isDemo: false, errorKind: mapped.kind, message: mapped.message };
    } finally {
      setIsSubmitting(false);
    }
  }, [isSubmitting, viewer.isAdmin]);

  return {
    historyByItem,
    isSubmitting,
    loadItemDelayHistory,
    submitDelayRevision,
    excuseDelay,
    reverseScoreEntry,
    adjustScore,
    runOverdueScan,
  };
}
