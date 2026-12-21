import { useEffect, useMemo, useRef, useState } from 'react';
import type { ContentType, Item, Pillar, ReferenceItem, Status, TeamMember } from '@/types';
import { Avatar, Button, Field, Input, Select, Textarea } from '@/components/ui';
import { CalendarDatePicker } from '@/components/ui/CalendarDatePicker';
import {
  getTeamMemberAvatar,
  getUserTitleCaseDesignation,
  pillars,
  statuses,
  types,
} from '@/constants';
import {
  formatReadableDate,
  getAddItemDateSuggestions,
  getDefaultPostDate,
  getTodayUtc,
  validateNewItemInput,
} from '@/lib/itemValidation';

interface AddItemDrawerProps {
  open: boolean;
  defaultMonth: string;
  preset?: Partial<Item>;
  teamMembers: TeamMember[];
  referenceLibrary?: ReferenceItem[];
  onClose: () => void;
  onCreate: (draft: Partial<Item>) => Promise<void>;
}

export function AddItemDrawer({
  open,
  defaultMonth,
  preset,
  teamMembers,
  referenceLibrary = [],
  onClose,
  onCreate,
}: AddItemDrawerProps) {
  const [title, setTitle] = useState('');
  const [size, setSize] = useState<'' | 'small' | 'medium' | 'large'>('');
  const [type, setType] = useState<ContentType>('Reel');
  const [pillar, setPillar] = useState<Pillar>('Proof');
  const [goal, setGoal] = useState('Build Trust');
  const [postDate, setPostDate] = useState(`${defaultMonth}-01`);
  const [time, setTime] = useState('18:30');
  const [dueDate, setDueDate] = useState('');
  const [noDeadlineException, setNoDeadlineException] = useState(false);
  const [noDeadlineReason, setNoDeadlineReason] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [status, setStatus] = useState<Status>('Idea');
  const [priority, setPriority] = useState('Normal');
  const [brief, setBrief] = useState('');
  const [selectedRefs, setSelectedRefs] = useState<ReferenceItem[]>([]);
  const [manualRefLabel, setManualRefLabel] = useState('');
  const [manualRefUrl, setManualRefUrl] = useState('');
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const deadlineInputRef = useRef<HTMLButtonElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(preset?.title && preset.title !== 'Untitled item' ? preset.title : '');
    setSize((preset?.size as 'small' | 'medium' | 'large') || '');
    setType((preset?.type as ContentType) || 'Reel');
    setPillar((preset?.pillar as Pillar) || 'Proof');
    setGoal(preset?.goal || 'Build Trust');
    setPostDate(getDefaultPostDate(defaultMonth, preset?.date));
    setTime(preset?.time || '18:30');
    setDueDate(preset?.dueDate || '');
    setNoDeadlineException(false);
    setNoDeadlineReason('');
    setAssigneeId(preset?.assigneeId || '');
    setStatus((preset?.status as Status) || 'Idea');
    setPriority(preset?.priority || 'Normal');
    setBrief(preset?.brief || '');
    setSelectedRefs(preset?.references ? [...preset.references] : []);
    setManualRefLabel('');
    setManualRefUrl('');
    setAttemptedSubmit(false);
    setSubmitError(null);
    setIsSubmitting(false);
    submittingRef.current = false;
  }, [open, defaultMonth, preset]);

  const validMemberIds = useMemo(() => teamMembers.map((m) => m.id), [teamMembers]);
  const todayUtc = getTodayUtc();
  const suggestions = useMemo(() => getAddItemDateSuggestions(todayUtc), [todayUtc]);

  const validation = useMemo(
    () =>
      validateNewItemInput(
        {
          title,
          size,
          type,
          pillar,
          goal,
          postDate,
          time,
          dueDate,
          noDeadlineException,
          noDeadlineReason,
          assigneeId,
          status,
          priority,
          brief,
        },
        validMemberIds
      ),
    [
      title,
      size,
      type,
      pillar,
      goal,
      postDate,
      time,
      dueDate,
      noDeadlineException,
      noDeadlineReason,
      assigneeId,
      status,
      priority,
      brief,
      validMemberIds,
    ]
  );

  if (!open) return null;

  const selectedMember = teamMembers.find((m) => m.id === assigneeId) || null;
  const assigneeName = selectedMember?.full_name || '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isSubmitting) return;

    setAttemptedSubmit(true);
    setSubmitError(null);

    if (!validation.valid) {
      if (validation.errors.dueDate && deadlineInputRef.current) {
        deadlineInputRef.current.focus();
        deadlineInputRef.current.click();
      } else if (validation.errors.title && titleInputRef.current) {
        titleInputRef.current.focus();
      }
      return;
    }

    const trimmedBrief = brief.trim();
    const finalBrief = noDeadlineException
      ? trimmedBrief
        ? `${trimmedBrief}\n\n[No-deadline reason: ${noDeadlineReason.trim()}]`
        : `[No-deadline reason: ${noDeadlineReason.trim()}]`
      : trimmedBrief;

    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      await onCreate({
        ...(preset || {}),
        title: title.trim(),
        size: size || undefined,
        type,
        pillar,
        goal,
        date: postDate.trim(),
        time,
        dueDate: noDeadlineException ? null : dueDate.trim(),
        originalDueDate: noDeadlineException ? null : dueDate.trim(),
        assignee: assigneeName,
        assigneeId: assigneeId || null,
        status,
        priority,
        brief: finalBrief,
        references: selectedRefs,
      });
    } catch (err: any) {
      setSubmitError(err?.message || 'Unable to create item. Your inputs have been preserved.');
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) onClose();
      }}
    >
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="New content item">
        <header>
          <div>
            <span className="eyebrow">NEW CONTENT ITEM</span>
            <h2>{title.trim() || 'CREATE CONTENT ITEM'}</h2>
            <span>
              {type} · {pillar} · {formatReadableDate(postDate)}
            </span>
          </div>
          <button
            type="button"
            className="close"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Close new item drawer"
          >
            ×
          </button>
        </header>

        <form className="drawer-content" onSubmit={handleSubmit} noValidate>
          <div className={`add-item-readiness ${validation.valid ? 'is-ready' : ''}`}>
            <strong>{validation.valid ? 'READY TO CREATE' : 'MISSING ESSENTIAL DETAILS'}</strong>
            <span>
              {validation.valid
                ? `${title.trim()} · ${assigneeName || 'Unassigned'} · ${
                    noDeadlineException ? 'No deadline (exception)' : `Due ${formatReadableDate(dueDate)}`
                  }`
                : `Required: ${validation.missingLabels.join(', ')}`}
            </span>
          </div>

          <div className="form-grid" style={{ marginTop: '14px' }}>
            <Field label="TITLE" required className="span-2">
              <Input
                ref={titleInputRef}
                value={title}
                disabled={isSubmitting}
                placeholder="e.g., Client Transformation Reel"
                onChange={(e) => {
                  setTitle(e.target.value);
                  setSubmitError(null);
                }}
                className={attemptedSubmit && validation.errors.title ? 'input-error-danger' : ''}
              />
              {attemptedSubmit && validation.errors.title && (
                <div className="field-error-msg">{validation.errors.title}</div>
              )}
            </Field>

            <Field label="DEADLINE / DUE DATE" required={!noDeadlineException}>
              <CalendarDatePicker
                ref={deadlineInputRef}
                disabled={isSubmitting || noDeadlineException}
                value={noDeadlineException ? '' : dueDate}
                todayUtc={todayUtc}
                placeholder="Select deadline..."
                ariaLabel="Deadline or due date"
                getDateIssue={(iso) => {
                  if (iso < todayUtc) return 'Selected date is already in the past.';
                  if (postDate && iso > postDate) return 'Deadline is after scheduled post date.';
                  return null;
                }}
                onChange={(nextDate) => {
                  setDueDate(nextDate);
                  setSubmitError(null);
                }}
                className={attemptedSubmit && validation.errors.dueDate ? 'input-error-danger' : ''}
              />
              <small className="add-item-hint">
                Selected: <strong>{noDeadlineException ? 'No deadline' : formatReadableDate(dueDate)}</strong> · Creative due date (locked on save)
              </small>
              {!noDeadlineException && (
                <div className="add-item-suggestions" role="group" aria-label="Deadline suggestions">
                  <span>Suggest:</span>
                  {suggestions.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      disabled={isSubmitting}
                      className={dueDate === s.date ? 'active' : ''}
                      onClick={() => {
                        setDueDate(s.date);
                        setSubmitError(null);
                      }}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
              {attemptedSubmit && validation.errors.dueDate && (
                <div className="field-error-msg">{validation.errors.dueDate}</div>
              )}
              {validation.warnings.pastDueDate && (
                <div className="add-item-warning">{validation.warnings.pastDueDate}</div>
              )}
              {validation.warnings.afterPostDate && (
                <div className="add-item-warning">{validation.warnings.afterPostDate}</div>
              )}
              <label className="add-item-optout">
                <input
                  type="checkbox"
                  checked={noDeadlineException}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setNoDeadlineException(e.target.checked);
                    setSubmitError(null);
                  }}
                />
                <span>No deadline — explain why</span>
              </label>
              {noDeadlineException && (
                <>
                  <Input
                    value={noDeadlineReason}
                    disabled={isSubmitting}
                    placeholder="Reason why no deadline can be set (min 5 chars)..."
                    onChange={(e) => setNoDeadlineReason(e.target.value)}
                    className={
                      attemptedSubmit && validation.errors.noDeadlineReason ? 'input-error-danger' : ''
                    }
                  />
                  {attemptedSubmit && validation.errors.noDeadlineReason && (
                    <div className="field-error-msg">{validation.errors.noDeadlineReason}</div>
                  )}
                </>
              )}
            </Field>

            <Field label="POST DATE (CALENDAR)" required>
              <CalendarDatePicker
                minDate={todayUtc}
                disabled={isSubmitting}
                value={postDate}
                todayUtc={todayUtc}
                placeholder="Select post date..."
                ariaLabel="Post date on calendar"
                getDateIssue={(iso) => {
                  if (!noDeadlineException && dueDate && iso < dueDate) {
                    return 'Post date is earlier than the selected deadline.';
                  }
                  return null;
                }}
                onChange={(nextDate) => {
                  setPostDate(nextDate);
                  setSubmitError(null);
                }}
                className={attemptedSubmit && validation.errors.postDate ? 'input-error-danger' : ''}
              />
              <small className="add-item-hint">
                Publish date: <strong>{formatReadableDate(postDate)}</strong>
              </small>
              {attemptedSubmit && validation.errors.postDate && (
                <div className="field-error-msg">{validation.errors.postDate}</div>
              )}
              {validation.warnings.pastPostDate && (
                <div className="add-item-warning">{validation.warnings.pastPostDate}</div>
              )}
            </Field>

            <Field label="ASSIGNEE">
              <Select
                value={assigneeId}
                disabled={isSubmitting}
                onChange={(e) => setAssigneeId(e.target.value)}
              >
                <option value="">Unassigned (optional)</option>
                {teamMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.full_name} — {getUserTitleCaseDesignation(m.full_name, m.role)}
                  </option>
                ))}
              </Select>
              {selectedMember && (() => {
                const av = getTeamMemberAvatar(selectedMember.id, teamMembers);
                return (
                  <div className="assignee-role-badge">
                    <Avatar src={av.avatarUrl} initials={av.initials} name={selectedMember.full_name} size="sm" />
                    <strong>{selectedMember.full_name}</strong>
                  </div>
                );
              })()}
              {attemptedSubmit && validation.errors.assigneeId && (
                <div className="field-error-msg">{validation.errors.assigneeId}</div>
              )}
            </Field>

            <Field label="ITEM SIZE" required>
              <Select
                value={size}
                disabled={isSubmitting}
                onChange={(e) => {
                  setSize(e.target.value as '' | 'small' | 'medium' | 'large');
                  setSubmitError(null);
                }}
                className={attemptedSubmit && validation.errors.size ? 'input-error-danger' : ''}
              >
                <option value="">Select size...</option>
                <option value="small">Small (3 pts pool)</option>
                <option value="medium">Medium (5 pts pool)</option>
                <option value="large">Large (8 pts pool)</option>
              </Select>
              {attemptedSubmit && validation.errors.size && (
                <div className="field-error-msg">{validation.errors.size}</div>
              )}
            </Field>

            <Field label="CONTENT TYPE" required>
              <Select value={type} disabled={isSubmitting} onChange={(e) => setType(e.target.value as ContentType)}>
                {types.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
            </Field>

            <Field label="PILLAR" required>
              <Select value={pillar} disabled={isSubmitting} onChange={(e) => setPillar(e.target.value as Pillar)}>
                {pillars.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
            </Field>

            <Field label="STATUS">
              <Select value={status} disabled={isSubmitting} onChange={(e) => setStatus(e.target.value as Status)}>
                {statuses.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
              {attemptedSubmit && validation.errors.status && (
                <div className="field-error-msg">{validation.errors.status}</div>
              )}
            </Field>

            <Field label="TIME">
              <Input type="time" value={time} disabled={isSubmitting} onChange={(e) => setTime(e.target.value)} />
            </Field>

            <Field label="GOAL">
              <Select value={goal} disabled={isSubmitting} onChange={(e) => setGoal(e.target.value)}>
                {['Get Clients', 'Build Trust', 'Festive', 'Product/Merch'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
            </Field>

            <Field label="PRIORITY">
              <Select value={priority} disabled={isSubmitting} onChange={(e) => setPriority(e.target.value)}>
                {['High', 'Normal', 'Low'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </Select>
            </Field>

            <Field label="BRIEF (OPTIONAL)" className="span-2">
              <Textarea
                rows={3}
                value={brief}
                disabled={isSubmitting}
                placeholder="One clear goal, hook, or production direction..."
                onChange={(e) => setBrief(e.target.value)}
              />
            </Field>

            <Field label="SOURCE / MATERIAL REFERENCES (OPTIONAL)" className="span-2">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {referenceLibrary.length > 0 && (
                  <Select
                    aria-label="Pick from Reference Library"
                    value=""
                    disabled={isSubmitting}
                    onChange={(e) => {
                      const key = e.target.value;
                      if (!key) return;
                      const match = referenceLibrary.find((r) => (r.id || r.url) === key);
                      if (!match) return;
                      const exists = selectedRefs.some(
                        (r) =>
                          (match.id && r.libraryRefId === match.id) ||
                          (match.url && r.url.trim() === match.url.trim())
                      );
                      if (exists) return;
                      setSelectedRefs((prev) => [
                        ...prev,
                        {
                          libraryRefId: match.id ?? null,
                          label: match.label,
                          url: match.url,
                          type: match.type || 'Inspiration',
                          instruction: match.instruction || '',
                          pillar: match.pillar,
                        },
                      ]);
                    }}
                  >
                    <option value="">+ Select from Reference Library...</option>
                    {referenceLibrary.map((lib, idx) => (
                      <option key={lib.id || lib.url || idx} value={lib.id || lib.url}>
                        {lib.label} ({lib.type})
                      </option>
                    ))}
                  </Select>
                )}
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  <Input
                    placeholder="New source label"
                    value={manualRefLabel}
                    disabled={isSubmitting}
                    onChange={(e) => setManualRefLabel(e.target.value)}
                    style={{ flex: '1 1 140px' }}
                  />
                  <Input
                    placeholder="https://..."
                    value={manualRefUrl}
                    disabled={isSubmitting}
                    onChange={(e) => setManualRefUrl(e.target.value)}
                    style={{ flex: '2 1 200px' }}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={isSubmitting || !manualRefLabel.trim() || !manualRefUrl.trim()}
                    onClick={() => {
                      const cleanUrl = manualRefUrl.trim();
                      if (selectedRefs.some((r) => r.url.trim() === cleanUrl)) return;
                      setSelectedRefs((prev) => [
                        ...prev,
                        {
                          label: manualRefLabel.trim(),
                          url: cleanUrl,
                          type: 'Inspiration',
                          instruction: '',
                        },
                      ]);
                      setManualRefLabel('');
                      setManualRefUrl('');
                    }}
                  >
                    + ADD
                  </Button>
                </div>
                {selectedRefs.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {selectedRefs.map((r, idx) => (
                      <div
                        key={r.libraryRefId || r.url || idx}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '0.35rem 0.5rem',
                          background: 'var(--surface-2)',
                          borderRadius: '4px',
                          fontSize: '0.78rem',
                        }}
                      >
                        <span>
                          <strong>{r.label}</strong> · {r.type}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedRefs((prev) => prev.filter((_, i) => i !== idx))}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--red)',
                            cursor: 'pointer',
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Field>
          </div>

          {submitError && <div className="field-error-msg">{submitError}</div>}

          <div className="approval" style={{ marginTop: '16px' }}>
            <Button type="button" disabled={isSubmitting} onClick={onClose}>
              CANCEL
            </Button>
            <Button type="submit" variant="primary" disabled={isSubmitting}>
              {isSubmitting ? 'CREATING...' : 'CREATE ITEM'}
            </Button>
          </div>
        </form>
      </aside>
    </div>
  );
}
