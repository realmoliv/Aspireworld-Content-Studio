import { classifyFetchError, type FetchClassification } from './performance.ts';
import type { CommentItem, CommentMention } from '../types';

export const COMMENT_MAX_LENGTH = 2000;
export const DELETED_COMMENT_PLACEHOLDER = '[Comment deleted]';
export const MENTION_AUTOCOMPLETE_REGEX = /(?:^|\s)@([^\s@]*)$/;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MENTION_BOUNDARY_AFTER = /^$|[\s.,!?;:)\]]/;

export type StudioRole = 'admin' | 'editor' | 'reviewer';

export interface MentionCandidate {
  id: string;
  fullName: string;
  role: StudioRole;
  avatarInitials: string;
  avatarUrl?: string | null;
  isActive: true;
}

export interface SelectedMention {
  id: string;
  fullName: string;
}

export type CommentTarget =
  | { itemId: string; leadId?: never }
  | { leadId: string; itemId?: never };

export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; classification?: FetchClassification };

export interface DbCommentRow {
  id: string;
  item_id: string | null;
  lead_id: string | null;
  author_id: string;
  author_name: string | null;
  body: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by: string | null;
  author?: { full_name?: string | null } | null;
  comment_mentions?: Array<{ mentioned_id: string }> | null;
}

export interface SupabaseLikeClient {
  from(table: string): any;
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: any; error: any }>;
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function validateCommentBody(
  body: unknown
): { ok: true; trimmed: string } | { ok: false; error: string } {
  if (typeof body !== 'string') {
    return { ok: false, error: 'Comment cannot be empty.' };
  }
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Comment cannot be empty.' };
  }
  if (trimmed.length > COMMENT_MAX_LENGTH) {
    return { ok: false, error: `Comment cannot exceed ${COMMENT_MAX_LENGTH} characters.` };
  }
  return { ok: true, trimmed };
}

export function isCommentDeleted(comment: Pick<CommentItem, 'deletedAt'>): boolean {
  return Boolean(comment.deletedAt);
}

export function formatCommentDisplayBody(
  comment: Pick<CommentItem, 'text' | 'deletedAt'>
): string {
  return comment.deletedAt ? DELETED_COMMENT_PLACEHOLDER : comment.text;
}

export function isCommentEdited(
  comment: Pick<CommentItem, 'createdAt' | 'updatedAt' | 'deletedAt'>
): boolean {
  if (comment.deletedAt || !comment.createdAt || !comment.updatedAt) return false;
  const createdMs = Date.parse(comment.createdAt);
  const updatedMs = Date.parse(comment.updatedAt);
  if (Number.isNaN(createdMs) || Number.isNaN(updatedMs)) return false;
  return updatedMs - createdMs > 2000;
}

export function formatCommentTimestamp(
  comment: Pick<CommentItem, 'createdAt' | 'time'>
): string {
  if (comment.createdAt) {
    const dt = new Date(comment.createdAt);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  }
  return comment.time || 'Now';
}

export function resolveMentionDisplayNames(
  comment: Pick<CommentItem, 'mentions' | 'deletedAt'>,
  candidates: Array<Pick<MentionCandidate, 'id' | 'fullName'>>
): string[] {
  if (comment.deletedAt || !comment.mentions?.length) return [];
  const byId = new Map<string, string>();
  for (const c of candidates) {
    if (c.id && c.fullName) byId.set(c.id, c.fullName);
  }
  const seen = new Set<string>();
  const names: string[] = [];
  for (const m of comment.mentions) {
    const name = m.fullName || byId.get(m.mentionedId);
    if (name && !seen.has(m.mentionedId)) {
      seen.add(m.mentionedId);
      names.push(name);
    }
  }
  return names;
}

export function canEditComment(
  comment: Pick<CommentItem, 'authorId' | 'deletedAt'>,
  viewer: { userId?: string | null; isActive?: boolean }
): boolean {
  return Boolean(
    viewer.isActive &&
      viewer.userId &&
      !comment.deletedAt &&
      comment.authorId &&
      comment.authorId === viewer.userId
  );
}

export function canSoftDeleteComment(
  comment: Pick<CommentItem, 'authorId' | 'deletedAt'>,
  viewer: { userId?: string | null; isAdmin?: boolean; isActive?: boolean }
): boolean {
  return Boolean(
    viewer.isActive &&
      viewer.userId &&
      !comment.deletedAt &&
      (comment.authorId === viewer.userId || viewer.isAdmin)
  );
}

export function filterActiveMentionCandidates(
  profiles: Array<{
    id?: string | null;
    full_name?: string | null;
    role?: string | null;
    avatar_initials?: string | null;
    avatar_url?: string | null;
    is_active?: boolean | null;
  }>,
  targetType: 'item' | 'lead' = 'item'
): MentionCandidate[] {
  const seen = new Set<string>();
  const result: MentionCandidate[] = [];

  for (const profile of profiles) {
    if (profile.is_active !== true) continue;
    if (!isValidUuid(profile.id)) continue;

    const id = profile.id.trim();
    if (seen.has(id)) continue;

    const fullName = typeof profile.full_name === 'string' ? profile.full_name.trim() : '';
    if (!fullName) continue;

    const role = profile.role;
    if (role !== 'admin' && role !== 'editor' && role !== 'reviewer') continue;
    if (targetType === 'lead' && role === 'reviewer') continue;

    seen.add(id);
    result.push({
      id,
      fullName,
      role,
      avatarInitials: (profile.avatar_initials || fullName.slice(0, 2)).toUpperCase(),
      avatarUrl: profile.avatar_url ?? null,
      isActive: true,
    });
  }

  return result;
}

export function detectMentionQuery(textBeforeCursor: string): string | null {
  const match = MENTION_AUTOCOMPLETE_REGEX.exec(textBeforeCursor);
  return match ? match[1] : null;
}

export function filterMentionCandidatesByQuery(
  candidates: MentionCandidate[],
  query: string
): MentionCandidate[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return candidates;
  return candidates.filter((c) => c.fullName.toLowerCase().includes(normalized));
}

export function insertMentionIntoText(
  text: string,
  cursorPos: number,
  candidate: Pick<MentionCandidate, 'fullName'>
): { nextText: string; nextCursorPos: number } {
  const clamped = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, clamped);
  const after = text.slice(clamped);
  const match = MENTION_AUTOCOMPLETE_REGEX.exec(before);
  if (!match) {
    return { nextText: text, nextCursorPos: clamped };
  }
  const atOffset = before.length - match[1].length - 1;
  const prefix = text.slice(0, atOffset);
  const inserted = `@${candidate.fullName} `;
  const nextText = `${prefix}${inserted}${after}`;
  return {
    nextText,
    nextCursorPos: prefix.length + inserted.length,
  };
}

function hasExactMentionToken(body: string, fullName: string): boolean {
  const target = fullName.trim().toLowerCase();
  if (!target) return false;
  const triggerRegex = /(?:^|\s)@/g;
  let match: RegExpExecArray | null;
  while ((match = triggerRegex.exec(body)) !== null) {
    const atIndex = match.index + (match[0].length - 1);
    const rest = body.slice(atIndex + 1);
    if (rest.toLowerCase().startsWith(target)) {
      const charAfter = rest.slice(target.length, target.length + 1);
      if (MENTION_BOUNDARY_AFTER.test(charAfter)) {
        return true;
      }
    }
  }
  return false;
}

export function reconcileSelectedMentions(
  body: string,
  selectedMentions: SelectedMention[]
): SelectedMention[] {
  const seen = new Set<string>();
  const kept: SelectedMention[] = [];
  for (const m of selectedMentions) {
    if (!isValidUuid(m.id) || seen.has(m.id)) continue;
    if (hasExactMentionToken(body, m.fullName)) {
      seen.add(m.id);
      kept.push({ id: m.id.trim(), fullName: m.fullName.trim() });
    }
  }
  return kept;
}

export function hydrateSelectedMentionsForEdit(
  mentions: CommentMention[] | undefined,
  activeCandidates: MentionCandidate[],
  fallbackMembers: Array<{ id: string; full_name: string }> = []
): SelectedMention[] {
  if (!mentions?.length) return [];
  const nameById = new Map<string, string>();
  for (const m of fallbackMembers) {
    if (isValidUuid(m.id) && m.full_name) nameById.set(m.id, m.full_name);
  }
  for (const c of activeCandidates) {
    nameById.set(c.id, c.fullName);
  }
  const seen = new Set<string>();
  const hydrated: SelectedMention[] = [];
  for (const m of mentions) {
    if (!isValidUuid(m.mentionedId) || seen.has(m.mentionedId)) continue;
    const fullName = m.fullName || nameById.get(m.mentionedId);
    if (fullName) {
      seen.add(m.mentionedId);
      hydrated.push({ id: m.mentionedId, fullName });
    }
  }
  return hydrated;
}

export function resolveCommentMentionsForSubmission(input: {
  body: string;
  selectedMentions: SelectedMention[];
  activeCandidates: MentionCandidate[];
  candidatesError?: string | null;
}):
  | { ok: true; mentionedIds: string[] }
  | { ok: false; error: string; unresolvedNames: string[]; ambiguousNames: string[] } {
  const reconciled = reconcileSelectedMentions(input.body, input.selectedMentions);
  const candidateById = new Map(input.activeCandidates.map((c) => [c.id, c]));
  const selectedByNormName = new Map<string, SelectedMention>();

  for (const sel of reconciled) {
    // When candidate directory loaded without error, verify selected ID is active/eligible.
    if (!input.candidatesError && input.activeCandidates.length > 0 && !candidateById.has(sel.id)) {
      continue;
    }
    selectedByNormName.set(sel.fullName.toLowerCase(), sel);
  }

  const selectedNamesLongestFirst = Array.from(selectedByNormName.keys()).sort(
    (a, b) => b.length - a.length
  );

  const byNormCandidateName = new Map<string, MentionCandidate[]>();
  for (const c of input.activeCandidates) {
    const key = c.fullName.trim().toLowerCase();
    const list = byNormCandidateName.get(key) ?? [];
    list.push(c);
    byNormCandidateName.set(key, list);
  }
  const candidateNamesLongestFirst = Array.from(byNormCandidateName.keys()).sort(
    (a, b) => b.length - a.length
  );

  const finalIds = new Set<string>();
  const unresolvedNames: string[] = [];
  const ambiguousNames: string[] = [];

  const triggerRegex = /(?:^|\s)@/g;
  let match: RegExpExecArray | null;
  while ((match = triggerRegex.exec(input.body)) !== null) {
    const atIndex = match.index + (match[0].length - 1);
    const rest = input.body.slice(atIndex + 1);
    if (!rest || /^\s/.test(rest)) continue;
    const restLower = rest.toLowerCase();

    // 1. Check explicitly selected canonical mentions first.
    let matchedSelected: SelectedMention | null = null;
    for (const normName of selectedNamesLongestFirst) {
      if (!restLower.startsWith(normName)) continue;
      const charAfter = rest.slice(normName.length, normName.length + 1);
      if (MENTION_BOUNDARY_AFTER.test(charAfter)) {
        matchedSelected = selectedByNormName.get(normName) ?? null;
        break;
      }
    }
    if (matchedSelected) {
      finalIds.add(matchedSelected.id);
      continue;
    }

    // 2. Any remaining @token was typed manually without canonical selection.
    if (input.candidatesError) {
      const tokenMatch = /^([^\s@]+)/.exec(rest);
      const token = tokenMatch ? tokenMatch[1].replace(/[.,!?;:)\]]+$/, '') : '';
      if (token && !unresolvedNames.includes(token)) unresolvedNames.push(token);
      continue;
    }

    let matchedCandidateName: string | null = null;
    for (const normName of candidateNamesLongestFirst) {
      if (!restLower.startsWith(normName)) continue;
      const charAfter = rest.slice(normName.length, normName.length + 1);
      if (MENTION_BOUNDARY_AFTER.test(charAfter)) {
        matchedCandidateName = normName;
        break;
      }
    }

    if (matchedCandidateName && (byNormCandidateName.get(matchedCandidateName)?.length ?? 0) > 1) {
      const display = rest.slice(0, matchedCandidateName.length);
      if (!ambiguousNames.includes(display)) ambiguousNames.push(display);
      continue;
    }

    const tokenMatch = /^([^\s@]+)/.exec(rest);
    if (tokenMatch) {
      const token = tokenMatch[1].replace(/[.,!?;:)\]]+$/, '');
      if (token && !unresolvedNames.includes(token)) unresolvedNames.push(token);
    }
  }

  if (input.candidatesError && unresolvedNames.length > 0) {
    return {
      ok: false,
      error:
        'Mention directory is unavailable, so @mentions cannot be linked right now. Remove the @mention to post a plain comment.',
      unresolvedNames,
      ambiguousNames,
    };
  }
  if (ambiguousNames.length > 0) {
    return {
      ok: false,
      error: `Ambiguous @mention (${ambiguousNames.join(', ')}). Please select the exact member from autocomplete.`,
      unresolvedNames,
      ambiguousNames,
    };
  }
  if (unresolvedNames.length > 0) {
    return {
      ok: false,
      error: `Unresolved @mention (${unresolvedNames.join(', ')}). Please select an active member from autocomplete or remove the @.`,
      unresolvedNames,
      ambiguousNames,
    };
  }

  return { ok: true, mentionedIds: Array.from(finalIds) };
}

export function extractMentionedProfileIds(
  body: string,
  candidates: MentionCandidate[],
  explicitMentionedIds: string[] = []
): {
  mentionedIds: string[];
  unresolvedNames: string[];
  ambiguousNames: string[];
} {
  const candidateById = new Map<string, MentionCandidate>();
  const byNormalizedName = new Map<string, MentionCandidate[]>();

  for (const c of candidates) {
    if (!c.isActive || !isValidUuid(c.id)) continue;
    const normalized = c.fullName.trim().toLowerCase();
    if (!normalized) continue;
    candidateById.set(c.id, c);
    const list = byNormalizedName.get(normalized) ?? [];
    list.push(c);
    byNormalizedName.set(normalized, list);
  }

  const uniqueNamesLongestFirst = Array.from(byNormalizedName.keys()).sort(
    (a, b) => b.length - a.length
  );

  const selectedIds = new Set<string>();
  const unresolvedNames: string[] = [];
  const ambiguousNames: string[] = [];

  for (const id of explicitMentionedIds) {
    if (isValidUuid(id) && candidateById.has(id.trim())) {
      selectedIds.add(id.trim());
    }
  }

  // Only match '@' at start of string or immediately after whitespace (ignores emails like a@b.com).
  const triggerRegex = /(?:^|\s)@/g;
  let match: RegExpExecArray | null;
  while ((match = triggerRegex.exec(body)) !== null) {
    const atIndex = match.index + (match[0].length - 1);
    const rest = body.slice(atIndex + 1);
    if (!rest || /^\s/.test(rest)) continue;

    const restLower = rest.toLowerCase();
    let matchedName: string | null = null;

    for (const normName of uniqueNamesLongestFirst) {
      if (!restLower.startsWith(normName)) continue;
      const charAfter = rest.slice(normName.length, normName.length + 1);
      if (MENTION_BOUNDARY_AFTER.test(charAfter)) {
        matchedName = normName;
        break;
      }
    }

    if (matchedName) {
      const group = byNormalizedName.get(matchedName) ?? [];
      if (group.length === 1) {
        selectedIds.add(group[0].id);
      } else if (group.length > 1) {
        const display = rest.slice(0, matchedName.length);
        if (!ambiguousNames.includes(display)) ambiguousNames.push(display);
      }
      continue;
    }

    const tokenMatch = /^([^\s@]+)/.exec(rest);
    if (tokenMatch) {
      const token = tokenMatch[1].replace(/[.,!?;:)\]]+$/, '');
      if (token && !unresolvedNames.includes(token)) {
        unresolvedNames.push(token);
      }
    }
  }

  return {
    mentionedIds: Array.from(selectedIds),
    unresolvedNames,
    ambiguousNames,
  };
}

export function assertSingleCommentTarget(
  target: CommentTarget
): { ok: true; column: 'item_id' | 'lead_id'; id: string } | { ok: false; error: string } {
  const hasItem = 'itemId' in target && target.itemId !== undefined;
  const hasLead = 'leadId' in target && target.leadId !== undefined;
  if (hasItem === hasLead) {
    return { ok: false, error: 'Exactly one comment target (itemId or leadId) is required.' };
  }
  if (hasItem) {
    if (!isValidUuid(target.itemId)) {
      return { ok: false, error: 'Invalid item ID.' };
    }
    return { ok: true, column: 'item_id', id: target.itemId.trim() };
  }
  if (!isValidUuid(target.leadId)) {
    return { ok: false, error: 'Invalid lead ID.' };
  }
  return { ok: true, column: 'lead_id', id: target.leadId.trim() };
}

export function mapCommentRowToCommentItem(row: DbCommentRow): CommentItem {
  const deleted = Boolean(row.deleted_at);
  const author =
    row.author?.full_name ||
    row.author_name ||
    'Team member';

  const mentions: CommentMention[] = deleted
    ? []
    : (row.comment_mentions || []).map((m) => ({
        mentionedId: m.mentioned_id,
      }));

  return {
    id: row.id,
    itemId: row.item_id,
    leadId: row.lead_id,
    authorId: row.author_id,
    author,
    text: deleted ? DELETED_COMMENT_PLACEHOLDER : row.body,
    time: new Date(row.created_at).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    deletedBy: row.deleted_by,
    mentions,
  };
}

export async function fetchActiveMentionCandidates(
  client: Pick<SupabaseLikeClient, 'from'>,
  targetType: 'item' | 'lead' = 'item'
): Promise<ServiceResult<MentionCandidate[]>> {
  try {
    const { data, error } = await client
      .from('profiles')
      .select('id, full_name, role, avatar_initials, avatar_url, is_active')
      .eq('is_active', true)
      .order('full_name', { ascending: true });

    if (error) {
      return {
        ok: false,
        error: error.message || 'Unable to load active team members.',
        classification: classifyFetchError(error),
      };
    }

    return {
      ok: true,
      data: filterActiveMentionCandidates(data || [], targetType),
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unable to load active team members.',
      classification: classifyFetchError(err),
    };
  }
}

export async function fetchComments(
  client: Pick<SupabaseLikeClient, 'from'>,
  target: CommentTarget
): Promise<ServiceResult<CommentItem[]>> {
  const checkedTarget = assertSingleCommentTarget(target);
  if (!checkedTarget.ok) {
    return { ok: false, error: checkedTarget.error };
  }

  try {
    const { data, error } = await client
      .from('item_comments')
      .select(
        'id, item_id, lead_id, author_id, author_name, body, created_at, updated_at, deleted_at, deleted_by, author:profiles!item_comments_author_id_fkey(full_name), comment_mentions(mentioned_id)'
      )
      .eq(checkedTarget.column, checkedTarget.id)
      .order('created_at', { ascending: true });

    if (error) {
      return {
        ok: false,
        error: error.message || 'Unable to load comments.',
        classification: classifyFetchError(error),
      };
    }

    const mapped = ((data || []) as DbCommentRow[]).map(mapCommentRowToCommentItem);
    return { ok: true, data: mapped };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unable to load comments.',
      classification: classifyFetchError(err),
    };
  }
}

function resolveCanonicalMentionIds(
  body: string,
  explicitMentionedIds: string[] | undefined,
  activeCandidates: MentionCandidate[] | undefined
): string[] {
  if (activeCandidates && activeCandidates.length > 0) {
    return extractMentionedProfileIds(body, activeCandidates, explicitMentionedIds || []).mentionedIds;
  }
  const seen = new Set<string>();
  for (const id of explicitMentionedIds || []) {
    if (isValidUuid(id)) seen.add(id.trim());
  }
  return Array.from(seen);
}

export async function createComment(
  client: Pick<SupabaseLikeClient, 'rpc'>,
  input: {
    itemId: string;
    body: string;
    mentionedIds?: string[];
    selectedMentions?: SelectedMention[];
    activeCandidates?: MentionCandidate[];
    candidatesError?: string | null;
  }
): Promise<ServiceResult<CommentItem>> {
  if (!isValidUuid(input.itemId)) {
    return { ok: false, error: 'Invalid item ID.' };
  }
  const bodyCheck = validateCommentBody(input.body);
  if (!bodyCheck.ok) {
    return { ok: false, error: bodyCheck.error };
  }

  let mentionedIds: string[];
  if (input.selectedMentions !== undefined || input.candidatesError) {
    const resolved = resolveCommentMentionsForSubmission({
      body: bodyCheck.trimmed,
      selectedMentions: input.selectedMentions ?? [],
      activeCandidates: input.activeCandidates ?? [],
      candidatesError: input.candidatesError,
    });
    if (!resolved.ok) {
      return { ok: false, error: resolved.error };
    }
    mentionedIds = resolved.mentionedIds;
  } else {
    mentionedIds = resolveCanonicalMentionIds(
      bodyCheck.trimmed,
      input.mentionedIds,
      input.activeCandidates
    );
  }

  try {
    const { data, error } = await client.rpc('create_item_comment_with_mentions', {
      p_item_id: input.itemId.trim(),
      p_body: bodyCheck.trimmed,
      p_mentioned_ids: mentionedIds,
    });

    if (error) {
      return {
        ok: false,
        error: error.message || 'Unable to post comment.',
        classification: classifyFetchError(error),
      };
    }

    const row = (Array.isArray(data) ? data[0] : data) as DbCommentRow | undefined;
    if (!row || !isValidUuid(row.id)) {
      return { ok: false, error: 'Comment was not returned by database.' };
    }

    const item = mapCommentRowToCommentItem({
      ...row,
      comment_mentions: mentionedIds.map((mentioned_id) => ({ mentioned_id })),
    });
    return { ok: true, data: item };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unable to post comment.',
      classification: classifyFetchError(err),
    };
  }
}

export async function editComment(
  client: Pick<SupabaseLikeClient, 'rpc'>,
  input: {
    commentId: string;
    body: string;
    deletedAt?: string | null;
    mentionedIds?: string[];
    selectedMentions?: SelectedMention[];
    activeCandidates?: MentionCandidate[];
    candidatesError?: string | null;
  }
): Promise<ServiceResult<CommentItem>> {
  if (input.deletedAt) {
    return { ok: false, error: 'Deleted comments cannot be edited.' };
  }
  if (!isValidUuid(input.commentId)) {
    return { ok: false, error: 'Invalid comment ID.' };
  }
  const bodyCheck = validateCommentBody(input.body);
  if (!bodyCheck.ok) {
    return { ok: false, error: bodyCheck.error };
  }

  let mentionedIds: string[];
  if (input.selectedMentions !== undefined || input.candidatesError) {
    const resolved = resolveCommentMentionsForSubmission({
      body: bodyCheck.trimmed,
      selectedMentions: input.selectedMentions ?? [],
      activeCandidates: input.activeCandidates ?? [],
      candidatesError: input.candidatesError,
    });
    if (!resolved.ok) {
      return { ok: false, error: resolved.error };
    }
    mentionedIds = resolved.mentionedIds;
  } else {
    mentionedIds = resolveCanonicalMentionIds(
      bodyCheck.trimmed,
      input.mentionedIds,
      input.activeCandidates
    );
  }

  try {
    const { data, error } = await client.rpc('update_item_comment_with_mentions', {
      p_comment_id: input.commentId.trim(),
      p_body: bodyCheck.trimmed,
      p_mentioned_ids: mentionedIds,
    });

    if (error) {
      return {
        ok: false,
        error: error.message || 'Unable to update comment.',
        classification: classifyFetchError(error),
      };
    }

    const row = (Array.isArray(data) ? data[0] : data) as DbCommentRow | undefined;
    if (!row || !isValidUuid(row.id)) {
      return { ok: false, error: 'Updated comment was not returned by database.' };
    }

    const item = mapCommentRowToCommentItem({
      ...row,
      comment_mentions: mentionedIds.map((mentioned_id) => ({ mentioned_id })),
    });
    return { ok: true, data: item };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unable to update comment.',
      classification: classifyFetchError(err),
    };
  }
}

export async function softDeleteComment(
  client: Pick<SupabaseLikeClient, 'rpc'>,
  input: {
    commentId: string;
    deletedAt?: string | null;
  }
): Promise<ServiceResult<CommentItem>> {
  if (input.deletedAt) {
    return { ok: false, error: 'Comment has already been deleted.' };
  }
  if (!isValidUuid(input.commentId)) {
    return { ok: false, error: 'Invalid comment ID.' };
  }

  try {
    const { data, error } = await client.rpc('soft_delete_item_comment', {
      p_comment_id: input.commentId.trim(),
    });

    if (error) {
      return {
        ok: false,
        error: error.message || 'Unable to delete comment.',
        classification: classifyFetchError(error),
      };
    }

    const row = (Array.isArray(data) ? data[0] : data) as DbCommentRow | undefined;
    if (!row || !isValidUuid(row.id)) {
      return { ok: false, error: 'Deleted comment confirmation was not returned by database.' };
    }

    return { ok: true, data: mapCommentRowToCommentItem(row) };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unable to delete comment.',
      classification: classifyFetchError(err),
    };
  }
}
