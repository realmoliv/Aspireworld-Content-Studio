import { Avatar } from '@/components/ui';
import {
  formatWorkspaceLabel,
  type RealtimeConnectionState,
  type TeammatePresence,
} from '@/lib/presence';

interface PresenceBarProps {
  teammates: TeammatePresence[];
  connectionState: RealtimeConnectionState;
}

export function PresenceBar({ teammates, connectionState }: PresenceBarProps) {
  const others = teammates.filter((t) => !t.isSelf);

  return (
    <div className="presence-bar" aria-label="Team presence">
      <span
        className={`presence-conn-pill is-${connectionState}`}
        title={`Realtime connection: ${connectionState}`}
      >
        <span className="presence-conn-dot" />
        <span className="presence-conn-label">
          {connectionState === 'connected'
            ? `${Math.max(1, teammates.length)} LIVE`
            : connectionState.toUpperCase()}
        </span>
      </span>

      {others.length > 0 && (
        <div className="presence-avatars" aria-label="Online teammates">
          {others.slice(0, 5).map((t) => (
            <div
              key={t.userId}
              className="presence-avatar-wrap"
              title={`${t.name} (${t.status}) — ${formatWorkspaceLabel(t.workspace)}`}
            >
              <Avatar src={t.avatarUrl} initials={t.initials} name={t.name} />
              <span className={`presence-status-dot is-${t.status}`} />
            </div>
          ))}
          {others.length > 5 && (
            <span className="presence-more">+{others.length - 5}</span>
          )}
        </div>
      )}
    </div>
  );
}
