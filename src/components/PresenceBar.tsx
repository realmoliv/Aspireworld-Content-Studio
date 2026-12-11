import { useEffect, useMemo, useRef, useState } from 'react';
import { Avatar } from '@/components/ui';
import {
  formatPresenceContext,
  summarizePresence,
  type RealtimeConnectionState,
  type TeammatePresence,
} from '@/lib/presence';

interface PresenceBarProps {
  teammates: TeammatePresence[];
  connectionState: RealtimeConnectionState;
}

export function PresenceBar({ teammates, connectionState }: PresenceBarProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const summary = useMemo(
    () => summarizePresence(teammates, connectionState),
    [teammates, connectionState]
  );

  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const orderedMembers = [...summary.onlineMembers, ...summary.awayMembers];
  const triggerAriaLabel =
    summary.onlineCount > 0
      ? `Team presence: ${summary.onlineCount} online${summary.awayCount > 0 ? `, ${summary.awayCount} away` : ''}`
      : `Team presence: ${summary.headerLabel.toLowerCase()}`;

  const summaryText =
    summary.onlineCount === 0 && summary.awayCount === 0
      ? 'Offline'
      : [
          `${summary.onlineCount} online`,
          summary.awayCount > 0 ? `${summary.awayCount} away` : null,
        ]
          .filter(Boolean)
          .join(' · ');

  return (
    <div className="presence-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`presence-trigger is-${connectionState}${summary.onlineCount === 0 && connectionState === 'connected' ? ' is-idle-empty' : ''}`}
        aria-label={triggerAriaLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
      >
        {summary.headerAvatars.length > 0 && (
          <span className="presence-avatars" aria-hidden="true">
            {summary.headerAvatars.map((t) => (
              <span key={t.userId} className="presence-avatar-wrap">
                <Avatar src={t.avatarUrl} initials={t.initials} name={t.name} />
                <span className="presence-status-dot is-online" />
              </span>
            ))}
            {summary.overflowCount > 0 && (
              <span className="presence-more">+{summary.overflowCount}</span>
            )}
          </span>
        )}
        <span className="presence-conn-pill-inline">
          <span className="presence-conn-dot" />
          <span className="presence-conn-label">{summary.headerLabel}</span>
        </span>
      </button>

      {open && (
        <div className="presence-popover" role="region" aria-label="Team presence">
          <div className="presence-popover-head">
            <strong>TEAM PRESENCE</strong>
            <span className="presence-popover-counts">{summaryText}</span>
          </div>

          {connectionState !== 'connected' && (
            <div className="presence-popover-notice">
              {connectionState === 'connecting' && 'Connecting to live presence…'}
              {connectionState === 'reconnecting' && 'Reconnecting to live presence…'}
              {connectionState === 'disconnected' && 'Live presence is disconnected.'}
            </div>
          )}

          {orderedMembers.length === 0 ? (
            <div className="presence-popover-empty">
              No active team members online.
            </div>
          ) : (
            <ul className="presence-popover-list">
              {orderedMembers.map((member) => {
                const contextLabel = formatPresenceContext(member);
                const roleLabel = member.role ? member.role.trim() : '';
                return (
                  <li key={member.userId} className="presence-popover-row">
                    <div className="presence-popover-member">
                      <span className="presence-avatar-wrap">
                        <Avatar
                          src={member.avatarUrl}
                          initials={member.initials}
                          name={member.name}
                        />
                        <span className={`presence-status-dot is-${member.status}`} />
                      </span>
                      <div className="presence-popover-meta">
                        <div className="presence-popover-name-row">
                          <span className="presence-popover-name">{member.name}</span>
                          {member.isSelf && <span className="presence-self-tag">you</span>}
                        </div>
                        {(roleLabel || contextLabel) && (
                          <div className="presence-popover-sub">
                            {roleLabel && <span className="presence-role">{roleLabel}</span>}
                            {roleLabel && contextLabel && <span aria-hidden="true">·</span>}
                            {contextLabel && (
                              <span className="presence-context">{contextLabel}</span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <span className={`presence-status-badge is-${member.status}`}>
                      {member.status === 'online' ? 'Online' : 'Away'}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
