import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Button, Avatar } from '@/components/ui';
import { ThemeToggle } from '@/components/ThemeToggle';
import { PresenceBar } from '@/components/PresenceBar';
import type { Theme } from '@/hooks/useTheme';
import type { NotificationRecord } from '@/lib/accountability';
import { formatNotificationEventLabel } from '@/lib/notifications';
import type { RealtimeConnectionState, TeammatePresence } from '@/lib/presence';

interface AppLayoutProps {
  children: React.ReactNode;
  profileName?: string;
  avatarInitials?: string;
  avatarUrl?: string | null;
  roleTitle?: string;
  onSignOut?: () => void;
  onNewItem?: () => void;
  toast?: string;
  theme?: Theme;
  onToggleTheme?: () => void;
  canAccessLeads?: boolean;
  tokenHealth?: { status: 'ok' | 'expiring_soon' | 'expired' | 'missing'; daysRemaining?: number | null; error?: string | null } | null;
  presence?: {
    teammates: TeammatePresence[];
    connectionState: RealtimeConnectionState;
  };
  notifications?: {
    items: NotificationRecord[];
    unreadCount: number;
    status: string;
    errorMessage: string | null;
    onMarkRead: (id: string) => Promise<any>;
    onMarkAllRead: () => Promise<any>;
    onOpenNotification: (n: NotificationRecord) => void;
  };
}

export function AppLayout({
  children,
  profileName = '',
  avatarInitials = '',
  avatarUrl = null,
  roleTitle = '',
  onSignOut,
  onNewItem,
  toast,
  theme,
  onToggleTheme,
  canAccessLeads = false,
  tokenHealth = null,
  presence,
  notifications,
}: AppLayoutProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const baseNav = [
    ['/calendar', 'Month overview'],
    ['/board', 'Week board'],
    ['/my-work', 'My work & team'],
    ['/references', 'Reference library'],
    ['/templates', 'Templates'],
    ['/planner', 'Monthly planner'],
    ['/leads', 'Lead tracker'],
    ['/performance', 'Performance'],
  ] as const;

  const nav = canAccessLeads
    ? baseNav
    : baseNav.filter(([path]) => path !== '/leads');

  const currentPath = location.pathname === '/' ? '/calendar' : location.pathname;

  const handleMobileNav = (path: string) => {
    navigate(path);
    setMobileMenuOpen(false);
  };

  return (
    <div className="app-shell">
      {/* Desktop Sidebar */}
      <aside className="sidebar">
        <div className="brand" onClick={() => navigate('/calendar')} style={{ cursor: 'pointer' }}>
          <img src="/aspire-globe.svg" alt="Aspire World" />
          <div>
            <strong>ASPIRE WORLD</strong>
            <span>CONTENT STUDIO</span>
          </div>
        </div>

        <nav aria-label="Primary navigation">
          {nav.map(([path, label], index) => {
            const isActive = currentPath.startsWith(path);
            return (
              <button
                key={path}
                className={isActive ? 'active' : ''}
                onClick={() => navigate(path)}
              >
                <span>0{index + 1}</span>
                {label}
              </button>
            );
          })}
        </nav>

        <div className="tagline">
          <span>CREATE.</span>
          <span>CONNECT.</span>
          <span>ASPIRE.</span>
        </div>

        <div
          className="profile"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingRight: 'var(--space-3)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <Avatar src={avatarUrl} initials={avatarInitials} name={profileName} />
            <div>
              <strong>{profileName}</strong>
              <small>{roleTitle}</small>
            </div>
          </div>
          {onSignOut && (
            <button
              onClick={onSignOut}
              className="btn btn-secondary"
              style={{ fontSize: '0.65rem', padding: '0.2rem 0.4rem', height: 'auto' }}
              title="Sign out"
            >
              EXIT
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Drawer Navigation (320px–767px) */}
      {mobileMenuOpen && (
        <div className="mobile-drawer-backdrop" onClick={() => setMobileMenuOpen(false)}>
          <div className="mobile-drawer-content" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-drawer-head">
              <div className="brand" onClick={() => handleMobileNav('/calendar')}>
                <img src="/aspire-globe.svg" alt="Aspire World" />
                <div>
                  <strong>ASPIRE WORLD</strong>
                  <span>CONTENT STUDIO</span>
                </div>
              </div>
              <button
                type="button"
                className="mobile-drawer-close"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
              >
                ✕
              </button>
            </div>

            <nav className="mobile-drawer-nav" aria-label="Mobile navigation">
              {nav.map(([path, label], index) => {
                const isActive = currentPath.startsWith(path);
                return (
                  <button
                    key={path}
                    className={`mobile-nav-link ${isActive ? 'active' : ''}`}
                    onClick={() => handleMobileNav(path)}
                  >
                    <span className="mobile-nav-num">0{index + 1}</span>
                    <span className="mobile-nav-label">{label}</span>
                    {isActive && <span className="mobile-nav-indicator" />}
                  </button>
                );
              })}
            </nav>

            <div className="mobile-drawer-foot">
              <div className="mobile-profile-card">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                  <Avatar src={avatarUrl} initials={avatarInitials} name={profileName} />
                  <div>
                    <strong>{profileName}</strong>
                    <small>{roleTitle}</small>
                  </div>
                </div>
                {onSignOut && (
                  <button
                    onClick={onSignOut}
                    className="btn btn-secondary"
                    style={{ fontSize: '0.75rem', padding: '0.35rem 0.75rem' }}
                  >
                    EXIT
                  </button>
                )}
              </div>
              {onToggleTheme && theme && (
                <div style={{ marginTop: '0.75rem' }}>
                  <ThemeToggle theme={theme} onToggle={onToggleTheme} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <main>
        <header className="topbar">
          <div className="topbar-left-mobile">
            <button
              type="button"
              className="mobile-hamburger-btn"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Toggle navigation drawer"
            >
              ☰
            </button>
            <div className="mobile-brand" onClick={() => navigate('/calendar')}>
              <img src="/aspire-globe.svg" alt="" />
              <span>CONTENT STUDIO</span>
            </div>
          </div>
          <div className="top-context">
            <span>WORKSPACE</span>
            <strong>Aspire World / Social</strong>
          </div>
          <div className="top-actions">
            {presence && (
              <PresenceBar
                teammates={presence.teammates}
                connectionState={presence.connectionState}
              />
            )}
            {onToggleTheme && theme && (
              <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            )}
            {notifications && (
              <div className="notif-wrap">
                <button
                  type="button"
                  className="notif-bell-btn"
                  aria-label="Notifications"
                  aria-expanded={notifOpen}
                  onClick={() => setNotifOpen((prev) => !prev)}
                >
                  <span>ALERTS</span>
                  {notifications.unreadCount > 0 && (
                    <span className="notif-count-badge">{notifications.unreadCount}</span>
                  )}
                </button>
                {notifOpen && (
                  <div className="notif-popover" role="region" aria-label="Notifications inbox">
                    <div className="notif-popover-head">
                      <strong>NOTIFICATIONS</strong>
                      {notifications.unreadCount > 0 && (
                        <button
                          type="button"
                          className="perf-link-btn"
                          onClick={() => void notifications.onMarkAllRead()}
                        >
                          Mark all read
                        </button>
                      )}
                    </div>
                    {notifications.status === 'schema_missing' ||
                    notifications.status === 'permission_denied' ||
                    notifications.status === 'network' ? (
                      <p className="perf-muted">{notifications.errorMessage}</p>
                    ) : notifications.status === 'loading' && notifications.items.length === 0 ? (
                      <p className="perf-muted">Loading notifications...</p>
                    ) : notifications.items.length === 0 ? (
                      <p className="perf-muted">No notifications yet.</p>
                    ) : (
                      <div className="notif-list">
                        {notifications.items.slice(0, 10).map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            className={`notif-item ${!n.read ? 'is-unread' : ''}`}
                            onClick={() => {
                              setNotifOpen(false);
                              notifications.onOpenNotification(n);
                            }}
                          >
                            <div className="notif-item-head">
                              <strong>{n.title}</strong>
                              <small>{n.created_at.slice(0, 10)}</small>
                            </div>
                            <span className="notif-event-tag">
                              {formatNotificationEventLabel(n.event_type)}
                            </span>
                            <p>{n.message}</p>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="notif-popover-foot">
                      <button
                        type="button"
                        className="perf-link-btn"
                        onClick={() => {
                          setNotifOpen(false);
                          navigate('/notifications');
                        }}
                      >
                        View all notifications
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            <button className="search-button" aria-label="Search">
              SEARCH
            </button>
            {onNewItem && (
              <Button variant="primary" onClick={onNewItem}>
                + NEW ITEM
              </Button>
            )}
          </div>
        </header>

        {tokenHealth &&
          (tokenHealth.status === 'missing' ||
            tokenHealth.status === 'expired' ||
            tokenHealth.status === 'expiring_soon') && (
            <div
              className="perf-banner perf-banner-error"
              role="alert"
              style={{ margin: '12px 20px 0', padding: '10px 14px', fontSize: '0.82rem' }}
            >
              <div>
                <strong>
                  {tokenHealth.status === 'missing'
                    ? 'Instagram Token Missing (Admin)'
                    : tokenHealth.status === 'expired'
                    ? 'Instagram Access Token Expired (Admin)'
                    : `Instagram Access Token Expiring Soon${
                        typeof tokenHealth.daysRemaining === 'number'
                          ? ` (${tokenHealth.daysRemaining}d remaining)`
                          : ''
                      } (Admin)`}
                </strong>
                <p style={{ margin: '4px 0 0' }}>
                  {tokenHealth.error ? `${tokenHealth.error} ` : ''}
                  Rotate <code>META_IG_ACCESS_TOKEN</code> in Vercel Environment Variables (Meta
                  Business Suite / Graph API Explorer → extend long-lived token) and redeploy.
                </p>
              </div>
            </div>
          )}

        <div className="workspace">{children}</div>
      </main>

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
