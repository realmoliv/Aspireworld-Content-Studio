import type { NotificationRecord } from '@/lib/accountability';
import { formatNotificationEventLabel, type NotificationFilter } from '@/lib/notifications';
import type { NotificationsStatus } from '@/hooks/useNotifications';

interface NotificationsViewProps {
  items: NotificationRecord[];
  unreadCount: number;
  filter: NotificationFilter;
  onChangeFilter: (next: NotificationFilter) => void;
  status: NotificationsStatus;
  errorMessage: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onMarkRead: (id: string) => Promise<{ ok: boolean; message?: string }>;
  onMarkAllRead: () => Promise<{ ok: boolean; message?: string }>;
  onOpenNotification: (n: NotificationRecord) => void;
}

export function NotificationsView({
  items,
  unreadCount,
  filter,
  onChangeFilter,
  status,
  errorMessage,
  hasMore,
  loadingMore,
  onLoadMore,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onOpenNotification,
}: NotificationsViewProps) {
  const isError =
    status === 'schema_missing' || status === 'permission_denied' || status === 'network';

  return (
    <section className="notif-history-page" aria-label="Notification Center">
      <div className="view-head">
        <div>
          <span className="eyebrow">INBOX / HISTORY</span>
          <h1>Notification Center</h1>
          <p className="view-sub">
            {unreadCount > 0
              ? `${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}`
              : 'All caught up'}
          </p>
        </div>
        <div className="notif-history-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void onRefresh()}
            disabled={status === 'loading'}
          >
            {status === 'loading' ? 'SYNCING...' : 'REFRESH'}
          </button>
          {unreadCount > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void onMarkAllRead()}
            >
              MARK ALL READ
            </button>
          )}
        </div>
      </div>

      <div className="notif-filter-bar" role="tablist" aria-label="Notification filter">
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'all'}
          className={`notif-filter-btn ${filter === 'all' ? 'is-active' : ''}`}
          onClick={() => onChangeFilter('all')}
        >
          All
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'unread'}
          className={`notif-filter-btn ${filter === 'unread' ? 'is-active' : ''}`}
          onClick={() => onChangeFilter('unread')}
        >
          Unread ({unreadCount})
        </button>
      </div>

      {isError ? (
        <div className="notif-state-card">
          <p className="perf-muted">{errorMessage || 'Unable to load notifications.'}</p>
          <button type="button" className="btn btn-secondary" onClick={() => void onRefresh()}>
            RETRY
          </button>
        </div>
      ) : status === 'loading' && items.length === 0 ? (
        <div className="notif-state-card">
          <p className="perf-muted">Loading notifications...</p>
        </div>
      ) : items.length === 0 ? (
        <div className="notif-state-card">
          <p className="perf-muted">
            {filter === 'unread' ? 'No unread notifications.' : 'No notifications yet.'}
          </p>
        </div>
      ) : (
        <div className="notif-history-list">
          {items.map((n) => (
            <article
              key={n.id}
              className={`notif-history-row ${!n.read ? 'is-unread' : ''}`}
            >
              <button
                type="button"
                className="notif-history-main"
                onClick={() => onOpenNotification(n)}
              >
                <div className="notif-history-meta">
                  <span className="notif-event-tag">
                    {formatNotificationEventLabel(n.event_type)}
                  </span>
                  {!n.read && <span className="notif-unread-dot" aria-label="Unread" />}
                  <small>{n.created_at.slice(0, 16).replace('T', ' ')}</small>
                </div>
                <strong>{n.title}</strong>
                <p>{n.message}</p>
              </button>
              {!n.read && (
                <div className="notif-row-actions">
                  <button
                    type="button"
                    className="perf-link-btn"
                    onClick={() => void onMarkRead(n.id)}
                  >
                    Mark read
                  </button>
                </div>
              )}
            </article>
          ))}

          {hasMore && (
            <div className="notif-load-more">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={loadingMore}
                onClick={() => void onLoadMore()}
              >
                {loadingMore ? 'LOADING...' : 'LOAD MORE'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
