import { useState, useMemo, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { useAuth, canAccessRoute } from '@/hooks/useAuth';
import { supabase } from '@/lib/supabase';
import { isPasswordRecoveryPath, parseRecoveryCallbackParams } from '@/lib/auth';
import { useContentStudio, getLeadMetaCache } from '@/hooks/useContentStudio';
import { useTheme } from '@/hooks/useTheme';
import { AuthView } from '@/components/AuthView';
import { AppLayout } from '@/components/layout/AppLayout';
import { CalendarView } from '@/views/CalendarView';
import { BoardView } from '@/views/BoardView';
import { MyWorkView } from '@/views/MyWorkView';
import { ReferenceView } from '@/views/ReferenceView';
import { TemplatesView } from '@/views/TemplatesView';
import { PlannerView } from '@/views/PlannerView';
import { LeadsView } from '@/views/LeadsView';
import { PerformanceView } from '@/views/PerformanceView';
import { NotificationsView } from '@/views/NotificationsView';
import { DetailDrawer } from '@/views/DetailDrawer';
import { AddItemDrawer } from '@/components/AddItemDrawer';
import { usePerformanceData } from '@/hooks/usePerformanceData';
import { useAccountability } from '@/hooks/useAccountability';
import { useNotifications } from '@/hooks/useNotifications';
import { useActivityFeed } from '@/hooks/useActivityFeed';
import { usePresence } from '@/hooks/usePresence';
import { useChangeTracking } from '@/hooks/useChangeTracking';
import { resolveNotificationTarget } from '@/lib/notifications';
import { selectItemCollaborators } from '@/lib/presence';
import type { NotificationRecord } from '@/lib/accountability';
import { makeItem, pillars, getUserDesignation, getTeamMemberAvatar } from '@/constants';
import { getLocalTodayDate } from '@/lib/leadValidation';
import type { Item, Lead, Pillar, ContentType, FilterState, ReferenceItem } from '@/types';

function ContentStudioApp() {
  const navigate = useNavigate();
  const location = useLocation();
  const routeMatch = location.pathname.match(/^\/items\/([^/]+)/);
  const routeItemId = routeMatch ? decodeURIComponent(routeMatch[1]) : null;

  const {
    user,
    profile,
    profileError,
    signOut,
    refreshProfile,
    isSupabaseConfigured,
    isDemoMode,
    isActive,
    isPendingApproval,
    isActivationUnknown,
    hasProfileError,
    role,
    canWrite,
    canComment,
    canDelete,
    canAccessStudio,
    canAccessLeads,
    isAdmin,
    loading: authLoading,
    isPasswordRecovery,
    clearPasswordRecovery,
    updateUserPassword,
  } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const studio = useContentStudio(user?.id, {
    enabled: canAccessStudio,
    canAccessLeads,
    canWrite,
    canComment,
    canDelete,
  });

  const performanceViewerAuth = useMemo(
    () => ({
      isDemoMode,
      isAdmin,
      isEditor: role === 'editor',
      isReviewer: role === 'reviewer',
      userId: user?.id ?? null,
    }),
    [isDemoMode, isAdmin, role, user?.id],
  );
  const performanceData = usePerformanceData(performanceViewerAuth, studio.teamMembers, canAccessStudio);
  const accountability = useAccountability(performanceViewerAuth);
  const notificationsState = useNotifications(user?.id ?? null, canAccessStudio);
  const activityFeed = useActivityFeed(
    !isDemoMode && isSupabaseConfigured ? (user?.id ?? null) : null,
    performanceViewerAuth.isReviewer,
    canAccessStudio
  );
  const presence = usePresence({
    userId: user?.id ?? null,
    enabled: canAccessStudio,
    pathname: location.pathname,
    teamMembers: studio.teamMembers,
  });

  const [localItems, setLocalItems] = useState<Item[]>(() => {
    if (isSupabaseConfigured) return [];
    try {
      const stored = sessionStorage.getItem('aspire-items');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          return parsed.filter((i: any) => !i.id?.match(/^i(1[0-6]|[1-9])$/) && i.title !== 'Aspire World intro reel' && i.title !== 'Untitled item');
        }
      }
      return [];
    } catch {
      return [];
    }
  });

  const [localLeads, setLocalLeads] = useState<Lead[]>(() => {
    if (isSupabaseConfigured) return [];
    try {
      const stored = localStorage.getItem('aspire-leads');
      const metaCache = getLeadMetaCache();
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((l: any) => !['l1', 'l2', 'l3', 'l4'].includes(l.id) && l.name !== 'Aarav Mehta' && l.name !== 'Studio North' && l.name !== 'Maya Rao' && l.name !== 'Rhyme House')
            .map((l: any) => {
              const meta = metaCache[l.id] || {};
              return {
                ...l,
                status: meta.status || l.status || 'New',
                previousStatus: meta.previousStatus || l.previousStatus || '',
                owner: l.owner || meta.owner || '',
                ownerId: l.ownerId || meta.ownerId || null,
                holdReason: l.holdReason || meta.holdReason || '',
                holdNotes: l.holdNotes || meta.holdNotes || '',
                resumeDate: l.resumeDate || meta.resumeDate || '',
                activityLog: l.activityLog?.length ? l.activityLog : (meta.activityLog || []),
              };
            });
        }
      }
      return [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    if (!isDemoMode) return;
    try {
      localStorage.setItem('aspire-leads', JSON.stringify(localLeads));
    } catch {
      // Ignored
    }
  }, [localLeads, isDemoMode]);

  useEffect(() => {
    if (isSupabaseConfigured && !canAccessLeads) {
      setLocalLeads([]);
    }
  }, [isSupabaseConfigured, canAccessLeads]);

  const [selectedId, setSelectedId] = useState<string | null>(routeItemId);
  const [addItemModal, setAddItemModal] = useState<{ open: boolean; preset?: Partial<Item> }>({
    open: false,
  });
  const [month, setMonth] = useState(() => getLocalTodayDate().slice(0, 7));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<FilterState>({
    type: 'All',
    pillar: 'All',
    status: 'All',
    assignee: 'All',
  });
  const [toast, setToast] = useState('');
  const [plannerStep, setPlannerStep] = useState(1);
  const [plannerMonth, setPlannerMonth] = useState('2026-12');
  const [plannerCounts, setPlannerCounts] = useState<Record<Pillar, number>>({
    Proof: 2,
    'Behind the Scenes': 2,
    Value: 3,
    People: 1,
    Offer: 2,
    Festive: 2,
  });
  const [search, setSearch] = useState('');
  const [tokenHealth, setTokenHealth] = useState<{
    status: 'ok' | 'expiring_soon' | 'expired' | 'missing';
    expiresAt: string | null;
    daysRemaining: number | null;
    message?: string;
  } | null>(null);

  const isConnected = isSupabaseConfigured && Boolean(user) && canAccessStudio && !studio.dbTablesMissing;

  useEffect(() => {
    if (!isAdmin || !isConnected || !user?.id) {
      setTokenHealth(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token || cancelled) return;
        const res = await fetch('/api/instagram/token-health', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await res.json().catch(() => null);
        if (!cancelled && json && typeof json.status === 'string') {
          setTokenHealth({
            status: json.status,
            expiresAt: json.expiresAt ?? null,
            daysRemaining: typeof json.daysRemaining === 'number' ? json.daysRemaining : null,
            message: json.message,
          });
        }
      } catch {
        // Degrade silently on network error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAdmin, isConnected, user?.id]);
  const items = canAccessStudio
    ? isConnected && studio.isLoaded
      ? studio.items
      : isDemoMode || studio.dbTablesMissing
        ? localItems
        : []
    : [];
  const leads = canAccessLeads
    ? isConnected && studio.isLoaded && !studio.dbTablesMissing
      ? studio.leads
      : isDemoMode || studio.dbTablesMissing
        ? localLeads
        : []
    : [];

  // Keep local leads in sync when cloud leads are loaded
  useEffect(() => {
    if (isConnected && canAccessLeads && studio.isLoaded && studio.leads.length > 0) {
      setLocalLeads(studio.leads);
    }
  }, [isConnected, canAccessLeads, studio.isLoaded, studio.leads]);

  // Sync selectedId with route parameter if present
  useEffect(() => {
    if (routeItemId) {
      setSelectedId(routeItemId);
    }
  }, [routeItemId]);

  useEffect(() => {
    if (isDemoMode) {
      sessionStorage.setItem('aspire-items', JSON.stringify(items));
    }
  }, [items, isDemoMode]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 2400);
    return () => clearTimeout(t);
  }, [toast]);

  const monthItems = useMemo(
    () =>
      items.filter(
        (i) =>
          i.date.startsWith(month) &&
          (filters.type === 'All' || i.type === filters.type) &&
          (filters.pillar === 'All' || i.pillar === filters.pillar) &&
          (filters.status === 'All' || i.status === filters.status) &&
          (filters.assignee === 'All' ||
            (filters.assignee === 'Unassigned' ? !i.assignee : i.assignee === filters.assignee))
      ),
    [items, month, filters]
  );

  const ready = monthItems.filter((i) =>
    ['Approved', 'Scheduled', 'Posted'].includes(i.status)
  ).length;

  const updateItem = async (id: string, patch: Partial<Item>) => {
    if (!canWrite) return;
    if (patch.status === 'Approved') {
      await approveItem(id);
      return;
    }
    setLocalItems((v) => v.map((i) => (i.id === id ? { ...i, ...patch } : i)));
    if (isConnected) {
      const res = await studio.updateItem(id, patch);
      if (res && !res.ok && res.error) {
        setToast(res.error);
      }
    }
  };

  const approveItem = async (id: string) => {
    const canApprove = isAdmin || performanceViewerAuth.isReviewer;
    if (!canApprove) {
      setToast('Only active admins or reviewers can approve items.');
      return;
    }
    if (isConnected) {
      const res = await studio.approveItem(id);
      if (!res.ok) {
        setToast(res.error || 'Unable to approve item.');
        return;
      }
      if (performanceViewerAuth.isReviewer) {
        setToast('Item approved.');
      } else if (res.rewardIssued) {
        setToast(`Item approved (+${(res.basePoints || 0) + (res.ontimePoints || 0)} pts pool issued).`);
      } else {
        setToast('Item re-approved (permanent reward already issued previously).');
      }
      return;
    }
    const target = items.find((i) => i.id === id);
    if (!target) return;
    if (target.status !== 'In Review') {
      setToast('Only items in "In Review" can be approved.');
      return;
    }
    if (!target.size) {
      setToast('Item size (Small, Medium, or Large) must be set before approval.');
      return;
    }
    if (!target.assigneeId) {
      setToast('Item must have an assignee before approval.');
      return;
    }
    if (performanceViewerAuth.userId && target.assigneeId === performanceViewerAuth.userId) {
      setToast('Self-approval is prohibited: assignee cannot approve their own item.');
      return;
    }
    setLocalItems((v) =>
      v.map((i) =>
        i.id === id
          ? { ...i, status: 'Approved', hasBeenApprovedOnce: true, approvalCount: (i.approvalCount || 0) + 1 }
          : i
      )
    );
    setToast('Item approved.');
  };

  const updateCopy = (id: string, key: keyof Item['copy'], value: string) => {
    if (!canWrite) return;
    setLocalItems((v) => v.map((i) => (i.id === id ? { ...i, copy: { ...i.copy, [key]: value } } : i)));
    if (isConnected) {
      studio.updateCopy(id, key, value);
    }
  };

  const deleteItem = async (id: string) => {
    if (!canDelete) return;
    if (isConnected) {
      try {
        await studio.deleteItem(id);
        setLocalItems((v) => v.filter((i) => i.id !== id));
        handleCloseDrawer();
        setToast('Item deleted.');
      } catch {
        setToast('Failed to delete item.');
      }
    } else {
      setLocalItems((v) => v.filter((i) => i.id !== id));
      handleCloseDrawer();
      setToast('Item deleted.');
    }
  };

  const openNew = (preset?: Partial<Item>) => {
    if (!canWrite) return;
    setAddItemModal({ open: true, preset });
  };

  const handleCreateItem = async (draft: Partial<Item>) => {
    if (!canWrite) return;
    if (isConnected) {
      const created = await studio.createItem(draft);
      if (!created) {
        throw new Error('Failed to create item in database. Your inputs were preserved.');
      }
      setAddItemModal({ open: false });
      setSelectedId(created.id);
      navigate(`/items/${created.id}`);
      setToast(`Created "${created.title}".`);
    } else {
      const base = makeItem(
        `i${Date.now()}`,
        draft.date || `${month}-01`,
        (draft.type as ContentType) || 'Reel',
        (draft.pillar as Pillar) || 'Proof',
        draft.title || 'New item'
      );
      const next: Item = { ...base, ...draft, id: base.id };
      setLocalItems((v) => [...v, next]);
      setAddItemModal({ open: false });
      setSelectedId(next.id);
      navigate(`/items/${next.id}`);
      setToast(`Created "${next.title}".`);
    }
  };

  const duplicate = (item: Item, nextMonth = false) => {
    if (!canWrite) return;
    const nextDate = nextMonth
      ? `${String(Number(item.date.slice(0, 4)) + (item.date.slice(5, 7) === '12' ? 1 : 0))}-${String(item.date.slice(5, 7) === '12' ? 1 : Number(item.date.slice(5, 7)) + 1).padStart(2, '0')}-${item.date.slice(8)}`
      : item.date;
    const copy: Item = {
      ...item,
      id: `i${Date.now()}`,
      title: `${item.title} — copy`,
      date: nextDate,
      status: 'Idea',
      submittedForReviewAt: null,
      approvedBy: null,
      approvedAt: null,
      hasBeenApprovedOnce: false,
      approvalCount: 0,
      currentApprovalEventId: null,
      isLegacyApproved: false,
      assets: [],
      comments: [],
    };
    if (isConnected) {
      studio.createItem(copy);
    } else {
      setLocalItems((v) => [...v, copy]);
    }
    setToast(nextMonth ? 'Duplicated to next month.' : 'Item duplicated.');
  };

  const generatePlan = () => {
    if (!canWrite) return;
    const [y, m] = plannerMonth.split('-').map(Number);
    const valid = Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => i + 1).filter((d) =>
      [1, 3, 5, 6].includes(new Date(y, m - 1, d).getDay())
    );
    let n = 0;
    const created: Item[] = [];
    pillars.forEach((p) => {
      for (let i = 0; i < plannerCounts[p]; i++) {
        const day = valid[n % valid.length];
        created.push(
          makeItem(
            `i${Date.now()}-${n}`,
            `${plannerMonth}-${String(day).padStart(2, '0')}`,
            'Reel',
            p,
            `${p} content placeholder`
          )
        );
        n++;
      }
    });

    if (isConnected) {
      created.forEach((item) => studio.createItem(item));
    } else {
      setLocalItems((v) => [...v, ...created]);
    }

    setMonth(plannerMonth);
    navigate('/calendar');
    setToast('Month plan generated.');
  };

  const handleOpenItem = (id: string) => {
    setSelectedId(id);
    navigate(`/items/${id}`);
  };

  const handleCloseDrawer = () => {
    setSelectedId(null);
    if (location.pathname.startsWith('/items/')) {
      navigate('/calendar');
    }
  };

  const activeId = routeItemId || selectedId;
  const selected = items.find((i) => i.id === activeId) || null;
  const changeTracking = useChangeTracking({
    userId: user?.id ?? null,
    enabled: canAccessStudio && !isDemoMode,
    canAccessLeads,
    activeItemId: selected?.id ?? null,
  });

  // Keep active comment sync item aligned with open/switched/closed DetailDrawer
  useEffect(() => {
    studio.setActiveCommentItemId(selected?.id ?? null);
  }, [selected?.id, studio.setActiveCommentItemId]);

  // Auto-align calendar month when an item is deep-linked
  useEffect(() => {
    if (selected && selected.date) {
      const itemMonth = selected.date.slice(0, 7);
      if (itemMonth && itemMonth !== month) {
        setMonth(itemMonth);
      }
    }
  }, [selected, month]);

  if (isSupabaseConfigured && authLoading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          backgroundColor: 'var(--black)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--white)',
          fontFamily: '"Barlow", sans-serif',
        }}
      >
        <div
          style={{
            width: '36px',
            height: '36px',
            border: '2px solid var(--red)',
            borderTopColor: 'transparent',
            borderRadius: '50%',
            animation: 'spin 0.8s linear infinite',
            marginBottom: '1rem',
          }}
        />
        <p
          style={{
            fontSize: '0.75rem',
            letterSpacing: '0.15em',
            textTransform: 'uppercase',
            color: 'var(--grey)',
            fontWeight: 600,
          }}
        >
          Loading Content Studio...
        </p>
      </div>
    );
  }

  const recoveryCallback = parseRecoveryCallbackParams(location.search, location.hash);
  const onResetPasswordRoute = isPasswordRecoveryPath(location.pathname);

  if (isSupabaseConfigured && (isPasswordRecovery || recoveryCallback.hasError || (onResetPasswordRoute && !user))) {
    return (
      <AuthView
        initialMode="recovery"
        hasRecoverySession={Boolean(user && isPasswordRecovery)}
        recoveryCallbackError={recoveryCallback.errorMessage}
        onUpdatePassword={updateUserPassword}
        onExitRecovery={() => {
          clearPasswordRecovery();
          navigate(user ? '/calendar' : '/', { replace: true });
        }}
      />
    );
  }

  if (isSupabaseConfigured && !user) {
    return <AuthView />;
  }

  if (isSupabaseConfigured && user && isPendingApproval) {
    return (
      <div className="drawer-backdrop" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div 
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--line)',
            borderRadius: '4px',
            maxWidth: '28rem',
            padding: 'var(--space-5)',
            textAlign: 'center',
            boxShadow: '0 20px 40px rgba(0,0,0,0.8)',
          }}
        >
          <img src="/aspire-globe.svg" alt="Aspire World" style={{ width: '3rem', height: '3rem', margin: '0 auto var(--space-2)' }} />
          <h2 style={{ fontFamily: 'Bebas Neue', fontSize: '2rem', letterSpacing: '0.04em', margin: '0 0 var(--space-2) 0' }}>
            MEMBERSHIP PENDING APPROVAL
          </h2>
          <p style={{ color: 'var(--grey)', fontSize: '0.85rem', lineHeight: 1.5, marginBottom: 'var(--space-4)' }}>
            Your account ({user.email}) has been registered. An Aspire World administrator must approve your workspace access before you can enter the studio.
          </p>
          <button 
            type="button" 
            onClick={signOut} 
            className="btn btn-secondary" 
            style={{ width: '100%', fontSize: '0.8rem', padding: '0.5rem' }}
          >
            SIGN OUT / SWITCH ACCOUNT
          </button>
        </div>
      </div>
    );
  }

  if (isSupabaseConfigured && user && !canAccessStudio) {
    const title = isActivationUnknown
      ? 'WORKSPACE ACCESS UNVERIFIED'
      : hasProfileError
        ? 'PROFILE VERIFICATION FAILED'
        : 'WORKSPACE ROLE UNRECOGNIZED';
    const message = isActivationUnknown
      ? `Your account (${user.email || 'signed-in user'}) could not be verified because workspace activation status is missing from your profile. Contact an Aspire World administrator to verify your account status.`
      : hasProfileError
        ? `We could not verify your workspace profile for ${user.email || 'your account'}${profileError ? ` (${profileError})` : ''}. Studio access remains locked until verification succeeds.`
        : `Your account (${user.email || 'signed-in user'}) does not have a valid studio role assigned. Contact an Aspire World administrator.`;

    return (
      <div className="drawer-backdrop" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--line)',
            borderRadius: '4px',
            maxWidth: '28rem',
            padding: 'var(--space-5)',
            textAlign: 'center',
            boxShadow: '0 20px 40px rgba(0,0,0,0.8)',
          }}
        >
          <img src="/aspire-globe.svg" alt="Aspire World" style={{ width: '3rem', height: '3rem', margin: '0 auto var(--space-2)' }} />
          <h2 style={{ fontFamily: 'Bebas Neue', fontSize: '2rem', letterSpacing: '0.04em', margin: '0 0 var(--space-2) 0' }}>
            {title}
          </h2>
          <p style={{ color: 'var(--grey)', fontSize: '0.85rem', lineHeight: 1.5, marginBottom: 'var(--space-4)' }}>
            {message}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <button
              type="button"
              onClick={refreshProfile}
              className="btn btn-primary"
              style={{ width: '100%', fontSize: '0.8rem', padding: '0.5rem' }}
            >
              RETRY VERIFICATION
            </button>
            <button
              type="button"
              onClick={signOut}
              className="btn btn-secondary"
              style={{ width: '100%', fontSize: '0.8rem', padding: '0.5rem' }}
            >
              SIGN OUT / SWITCH ACCOUNT
            </button>
          </div>
        </div>
      </div>
    );
  }

  const displayName = profile?.full_name || (user?.email ? user.email.split('@')[0] : 'Team Member');
  const resolvedAvatar = getTeamMemberAvatar(profile?.id || displayName, studio.teamMembers);
  const displayInitials = profile?.avatar_initials || resolvedAvatar.initials || (displayName ? displayName.slice(0, 2).toUpperCase() : 'AW');
  const displayAvatarUrl = profile?.avatar_url || resolvedAvatar.avatarUrl;
  const displayRole = isDemoMode
    ? 'DEMO'
    : isActive && role
      ? getUserDesignation(displayName, role, user?.email)
      : 'UNVERIFIED';

  const handleOpenNotification = (n: NotificationRecord) => {
    if (!n.read) {
      void notificationsState.markAsRead(n.id).then((res) => {
        if (res?.message) setToast(res.message);
      });
    }
    const itemIds = new Set(items.map((i) => i.id));
    const leadIds = new Set(leads.map((l) => l.id));
    const resolution = resolveNotificationTarget(n, {
      canAccessLeads,
      itemIds,
      leadIds,
      isLoaded: studio.isLoaded || !isSupabaseConfigured,
    });
    if (resolution.kind === 'route') {
      navigate(resolution.path);
    } else if (resolution.kind === 'blocked' || resolution.kind === 'missing') {
      setToast(resolution.reason);
    }
  };

  const handleMarkAllRead = async () => {
    const res = await notificationsState.markAllRead();
    if (res?.message) {
      setToast(res.message);
    } else if (!res?.ok) {
      setToast('Failed to mark notifications as read.');
    }
    return res;
  };

  return (
    <AppLayout
      profileName={displayName}
      avatarInitials={displayInitials}
      avatarUrl={displayAvatarUrl}
      roleTitle={displayRole}
      onSignOut={user ? signOut : undefined}
      onNewItem={canWrite ? () => openNew() : undefined}
      toast={toast}
      theme={theme}
      onToggleTheme={toggleTheme}
      canAccessLeads={canAccessLeads}
      tokenHealth={isAdmin ? tokenHealth : null}
      presence={{
        teammates: presence.teammates,
        connectionState: presence.connectionState,
      }}
      notifications={{
        items: notificationsState.recentNotifications,
        unreadCount: notificationsState.unreadCount,
        status: notificationsState.status,
        errorMessage: notificationsState.errorMessage,
        onMarkRead: notificationsState.markAsRead,
        onMarkAllRead: handleMarkAllRead,
        onOpenNotification: handleOpenNotification,
      }}
    >
      {isConnected && !studio.isLoaded ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '50vh',
            color: 'var(--grey)',
            fontFamily: '"Barlow", sans-serif',
          }}
        >
          <div
            style={{
              width: '32px',
              height: '32px',
              border: '2px solid var(--red)',
              borderTopColor: 'transparent',
              borderRadius: '50%',
              animation: 'spin 0.8s linear infinite',
              marginBottom: '0.75rem',
            }}
          />
          <p
            style={{
              fontSize: '0.7rem',
              letterSpacing: '0.15em',
              textTransform: 'uppercase',
              fontWeight: 600,
            }}
          >
            Syncing studio data...
          </p>
        </div>
      ) : (
        <Routes>
        <Route path="/" element={<Navigate to="/calendar" replace />} />
        <Route
          path="/calendar"
          element={
            <CalendarView
              items={monthItems}
              month={month}
              setMonth={setMonth}
              filters={filters}
              setFilters={setFilters}
              filtersOpen={filtersOpen}
              setFiltersOpen={setFiltersOpen}
              ready={ready}
              onOpen={handleOpenItem}
              onMove={(id, date) => canWrite && updateItem(id, { date })}
              onNew={() => canWrite && openNew()}
              teamMembers={studio.teamMembers}
              canWrite={canWrite}
            />
          }
        />
        <Route
          path="/items/:id"
          element={
            <CalendarView
              items={monthItems}
              month={month}
              setMonth={setMonth}
              filters={filters}
              setFilters={setFilters}
              filtersOpen={filtersOpen}
              setFiltersOpen={setFiltersOpen}
              ready={ready}
              onOpen={handleOpenItem}
              onMove={(id, date) => canWrite && updateItem(id, { date })}
              onNew={() => canWrite && openNew()}
              teamMembers={studio.teamMembers}
              canWrite={canWrite}
            />
          }
        />
        <Route
          path="/board"
          element={
            <BoardView
              items={items.filter((i) => i.date.startsWith(month))}
              onOpen={handleOpenItem}
              onStatus={(id, status) => {
                if (status === 'Approved') {
                  void approveItem(id);
                  return;
                }
                if (canWrite) void updateItem(id, { status });
              }}
              canWrite={canWrite}
              canApprove={isAdmin || performanceViewerAuth.isReviewer}
            />
          }
        />
        <Route
          path="/my-work"
          element={
            canAccessRoute({ canAccessStudio, canAccessLeads }, '/my-work') ? (
              <MyWorkView
                items={items}
                teamMembers={studio.teamMembers}
                currentUserId={user?.id ?? null}
                canApprove={isAdmin || performanceViewerAuth.isReviewer}
                isAdmin={isAdmin}
                isReviewer={performanceViewerAuth.isReviewer}
                activityFeed={activityFeed}
                onOpenItem={handleOpenItem}
                changeTracking={{
                  unacknowledgedEvents: changeTracking.unacknowledgedEvents,
                  acknowledgingId: changeTracking.acknowledgingId,
                  error: changeTracking.error,
                  onAcknowledge: changeTracking.acknowledge,
                }}
                onToast={setToast}
              />
            ) : (
              <Navigate to="/calendar" replace />
            )
          }
        />
        <Route
          path="/notifications"
          element={
            canAccessRoute({ canAccessStudio, canAccessLeads }, '/notifications') ? (
              <NotificationsView
                items={notificationsState.notifications}
                unreadCount={notificationsState.unreadCount}
                filter={notificationsState.filter}
                onChangeFilter={notificationsState.setFilter}
                status={notificationsState.status}
                errorMessage={notificationsState.errorMessage}
                hasMore={notificationsState.hasMore}
                loadingMore={notificationsState.loadingMore}
                onLoadMore={notificationsState.loadMore}
                onRefresh={notificationsState.refresh}
                onMarkRead={notificationsState.markAsRead}
                onMarkAllRead={handleMarkAllRead}
                onOpenNotification={handleOpenNotification}
              />
            ) : (
              <Navigate to="/calendar" replace />
            )
          }
        />
        <Route
          path="/references"
          element={
            <ReferenceView
              search={search}
              setSearch={setSearch}
              canWrite={canWrite}
              externalLibraryRefs={studio.referenceLibrary}
              onSaveToLibrary={studio.addLibraryReference}
              onUse={(ref: ReferenceItem) => {
                if (!canWrite) return;
                const target = items[0];
                if (target) {
                  updateItem(target.id, { references: [...target.references, ref] });
                  handleOpenItem(target.id);
                  setToast('Reference added to item.');
                }
              }}
            />
          }
        />
        <Route
          path="/templates"
          element={
            <TemplatesView
              canWrite={canWrite}
              onUse={(template: Partial<Item>) => canWrite && openNew(template)}
            />
          }
        />
        <Route
          path="/planner"
          element={
            <PlannerView
              step={plannerStep}
              setStep={setPlannerStep}
              month={plannerMonth}
              setMonth={setPlannerMonth}
              counts={plannerCounts}
              setCounts={setPlannerCounts}
              onGenerate={generatePlan}
              canWrite={canWrite}
            />
          }
        />
        <Route
          path="/leads"
          element={
            canAccessRoute({ canAccessStudio, canAccessLeads }, '/leads') ? (
              <LeadsView
                leads={leads}
                setLeads={setLocalLeads}
                teamMembers={studio.teamMembers}
                currentUser={displayName}
                canWrite={canWrite}
                canDelete={canDelete}
                setToast={setToast}
                leadSuggestions={studio.leadSuggestions}
                onScanLeadComments={studio.scanLeadComments}
                onAddSuggestionToLeads={async (suggestionId) => {
                  await studio.addSuggestionToLeads(suggestionId);
                }}
                onDismissLeadSuggestion={studio.dismissLeadSuggestion}
                onAddLead={async (input) => {
                  if (!canAccessLeads || !canWrite) return;
                  if (isConnected) {
                    const created = await studio.addLead(input);
                    if (created) {
                      setToast(`Lead "${created.name}" added.`);
                    }
                  } else {
                    const newFallbackLead: Lead = {
                      id: `l${Date.now()}`,
                      date: getLocalTodayDate(),
                      createdAt: new Date().toISOString(),
                      source: input.source,
                      name: input.name,
                      contact: input.contact,
                      service: input.service || '',
                      budget: input.budget || '',
                      status: 'New',
                      followUp: '',
                      owner: input.owner || '',
                      ownerId: input.ownerId ?? (user?.id || null),
                      holdReason: '',
                      resumeDate: '',
                      activityLog: [
                        {
                          id: `act_${Date.now()}`,
                          timestamp: new Date().toISOString(),
                          author: displayName,
                          action: input.notes ? `Lead created — ${input.notes}` : 'Lead created',
                          type: 'note',
                        },
                      ],
                    };
                    setLocalLeads((prev) => [...prev, newFallbackLead]);
                    setToast(`Lead "${newFallbackLead.name}" added.`);
                  }
                }}
                onUpdateLead={async (leadId, patch) => {
                  if (!canAccessLeads || !canWrite) return;
                  if (isConnected) {
                    await studio.updateLead(leadId, patch);
                  }
                  setLocalLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, ...patch } : l)));
                }}
                onDeleteLead={async (leadId) => {
                  if (!canAccessLeads || !canDelete) return;
                  if (isConnected) {
                    try {
                      await studio.deleteLead(leadId);
                      setLocalLeads((prev) => prev.filter((l) => l.id !== leadId));
                      setToast('Lead removed.');
                    } catch (err: any) {
                      setToast(`Failed to remove lead: ${err?.message || 'Database error'}`);
                    }
                  } else {
                    setLocalLeads((prev) => prev.filter((l) => l.id !== leadId));
                    setToast('Lead removed.');
                  }
                }}
              />
            ) : (
              <Navigate to="/calendar" replace />
            )
          }
        />
        <Route
          path="/performance"
          element={
            canAccessRoute({ canAccessStudio, canAccessLeads }, '/performance') ? (
              <PerformanceView
                data={performanceData}
                items={items}
                viewerAuth={performanceViewerAuth}
                onOpenItem={handleOpenItem}
                setToast={setToast}
                adminActions={{
                  isSubmitting: accountability.isSubmitting,
                  onScanOverdue: async () => {
                    const res = await accountability.runOverdueScan();
                    if (res.ok && isConnected) {
                      await studio.refreshItems();
                      await performanceData.refresh();
                    }
                    return res;
                  },
                  onAdjustScore: async (input) => {
                    const res = await accountability.adjustScore(input);
                    if (res.ok && isConnected) {
                      await performanceData.refresh();
                    }
                    return res;
                  },
                  onReverseEntry: async (input) => {
                    const res = await accountability.reverseScoreEntry(input);
                    if (res.ok && isConnected) {
                      await performanceData.refresh();
                    }
                    return res;
                  },
                }}
              />
            ) : (
              <Navigate to="/calendar" replace />
            )
          }
        />
        <Route path="*" element={<Navigate to="/calendar" replace />} />
      </Routes>
      )}

      <AddItemDrawer
        open={addItemModal.open}
        defaultMonth={month}
        preset={addItemModal.preset}
        teamMembers={studio.teamMembers}
        referenceLibrary={studio.referenceLibrary}
        onClose={() => setAddItemModal({ open: false })}
        onCreate={handleCreateItem}
      />

      {selected && (
        <DetailDrawer
          item={selected}
          teamMembers={studio.teamMembers}
          onClose={handleCloseDrawer}
          onUpdate={(patch) => void updateItem(selected.id, patch)}
          onApprove={() => approveItem(selected.id)}
          onCopy={(key, value) => updateCopy(selected.id, key, value)}
          onDuplicate={() => duplicate(selected)}
          onDuplicateNext={() => duplicate(selected, true)}
          onDelete={() => deleteItem(selected.id)}
          setToast={setToast}
          currentUserName={displayName}
          canWrite={canWrite}
          canComment={canComment}
          isAdmin={isAdmin}
          canDelete={canDelete}
          viewerRole={performanceViewerAuth}
          accountability={{
            historyState: accountability.historyByItem[selected.id],
            isSubmitting: accountability.isSubmitting,
            onLoadHistory: accountability.loadItemDelayHistory,
            onSubmitRevision: async (input) => {
              const res = await accountability.submitDelayRevision(input);
              if (res.ok) {
                if (!isConnected) {
                  setLocalItems((prev) =>
                    prev.map((it) =>
                      it.id === input.itemId
                        ? { ...it, dueDate: input.revisedDueDate, isOverdue: false, needsDelayExplanation: false }
                        : it
                    )
                  );
                } else {
                  await studio.refreshItems();
                  await performanceData.refresh();
                }
              }
              return res;
            },
            onExcuseDelay: async (input) => {
              const res = await accountability.excuseDelay(input);
              if (res.ok) {
                if (!isConnected) {
                  setLocalItems((prev) =>
                    prev.map((it) => (it.id === input.itemId ? { ...it, isExcused: true } : it))
                  );
                } else {
                  await studio.refreshItems();
                  await performanceData.refresh();
                }
              }
              return res;
            },
          }}
          referenceLibrary={studio.referenceLibrary}
          onAddTask={(input) => studio.addItemTask(selected.id, input)}
          onUpdateTask={(taskId, patch) => studio.updateItemTask(selected.id, taskId, patch)}
          onDeleteTask={(taskId) => studio.deleteItemTask(selected.id, taskId)}
          onScheduleItem={(input) => studio.scheduleItem(selected.id, input)}
          onReportPublishingFailure={(reason) => studio.reportPublishingFailure(selected.id, reason)}
          onConfirmPublication={(input) => studio.confirmPublication(selected.id, input)}
          onUpdatePublishedUrl={(input) => studio.updatePublishedUrl(selected.id, input)}
          onUpsertCaseStudy={(input) => studio.upsertCaseStudy(selected.id, input)}
          onAddMetricSnapshot={(input) => studio.addMetricSnapshot(selected.id, input)}
          onSyncInstagramMetrics={() =>
            studio.syncInstagramMetrics(selected.id, selected.publishedUrl || undefined)
          }
          onStageMedia={(input) => studio.stageMediaForPublish(selected.id, input)}
          onToggleAutoPublish={async (nextEnabled) => {
            await studio.toggleAutoPublish(selected.id, nextEnabled);
          }}
          onTriggerPublishScheduled={() => studio.triggerPublishScheduled()}
          onAddExternalAsset={async (input) => {
            if (!canWrite) {
              throw new Error('Unauthorized: write permission required.');
            }
            if (isConnected) {
              const res = await studio.addExternalAsset(selected.id, input);
              setToast(`Linked ${res.name} (${input.version.toUpperCase()})`);
              return res;
            } else {
              const mockAsset = {
                id: `a${Date.now()}`,
                name: input.label?.trim() || 'Google Drive Video',
                version: input.version,
                storage_path: null,
                file_size: 0,
                mime_type: 'video/external-link',
                asset_type: 'external_link' as const,
                external_url: input.url,
                provider: 'google_drive',
                uploaded_at: new Date().toISOString(),
              };
              updateItem(selected.id, {
                assets: [...selected.assets, mockAsset],
              });
              setToast(`Linked ${mockAsset.name} (${input.version.toUpperCase()})`);
              return mockAsset;
            }
          }}
          onUploadAsset={async (file, version) => {
            if (!canWrite) {
              throw new Error('Unauthorized: write permission required.');
            }
            if (isConnected) {
              const res = await studio.uploadAsset(selected.id, file, version);
              setToast(`Uploaded ${res.name} (${version.toUpperCase()})`);
              return res;
            } else {
              const mockAsset = {
                id: `a${Date.now()}`,
                name: file.name,
                version,
                storage_path: null,
                file_size: file.size,
                mime_type: file.type,
                uploaded_at: new Date().toISOString(),
              };
              updateItem(selected.id, {
                assets: [...selected.assets, mockAsset],
              });
              setToast(`Attached ${file.name} (${version.toUpperCase()})`);
              return mockAsset;
            }
          }}
          onDeleteAsset={async (assetId, storagePath) => {
            if (!canDelete) {
              throw new Error('Unauthorized: delete permission required.');
            }
            if (isConnected) {
              await studio.removeAsset(selected.id, assetId, storagePath);
              setToast('Asset deleted.');
            } else {
              updateItem(selected.id, {
                assets: selected.assets.filter((a) => a.id !== assetId),
              });
              setToast('Asset removed.');
            }
          }}
          mentionCandidates={studio.mentionCandidates}
          mentionCandidatesError={studio.mentionCandidatesError}
          activeCollaborators={selectItemCollaborators(presence.teammates, selected.id)}
          changeTracking={{
            events: changeTracking.itemEvents,
            acknowledgements: changeTracking.acknowledgements,
            loading: changeTracking.loadingItemChanges,
            acknowledgingId: changeTracking.acknowledgingId,
            error: changeTracking.error,
            onAcknowledge: changeTracking.acknowledge,
          }}
          onRefreshComments={
            isConnected ? () => studio.loadItemComments(selected.id) : undefined
          }
          onAddComment={async (text, selectedMentions) => {
            if (!canComment) return { ok: false, error: 'Not authorized to comment.' };
            const author = profile?.full_name || (user?.email ? user.email.split('@')[0] : 'Team Member');
            if (isConnected) {
              const res = await studio.addComment(selected.id, text, author, undefined, selectedMentions);
              if (!res.ok) setToast(res.error);
              return res;
            }
            const demoComment = {
              id: `demo-comment-${Date.now()}`,
              itemId: selected.id,
              authorId: user?.id ?? null,
              author,
              text,
              time: 'Now',
              createdAt: new Date().toISOString(),
              deletedAt: null,
              mentions: (selectedMentions || []).map((m) => ({
                mentionedId: m.id,
                fullName: m.fullName,
              })),
            };
            updateItem(selected.id, {
              comments: [...selected.comments, demoComment],
            });
            return { ok: true, data: demoComment };
          }}
          onEditComment={
            isConnected
              ? async (commentId, text, selectedMentions) => {
                  const res = await studio.editComment(
                    selected.id,
                    commentId,
                    text,
                    undefined,
                    selectedMentions
                  );
                  if (!res.ok) setToast(res.error);
                  return res;
                }
              : async (commentId, text, selectedMentions) => {
                  let updated: any = null;
                  updateItem(selected.id, {
                    comments: selected.comments.map((c) => {
                      if (c.id === commentId) {
                        updated = {
                          ...c,
                          text,
                          updatedAt: new Date().toISOString(),
                          mentions: (selectedMentions || []).map((m) => ({
                            mentionedId: m.id,
                            fullName: m.fullName,
                          })),
                        };
                        return updated;
                      }
                      return c;
                    }),
                  });
                  return updated
                    ? { ok: true, data: updated }
                    : { ok: false, error: 'Comment not found.' };
                }
          }
          onDeleteComment={
            isConnected
              ? async (commentId) => {
                  const res = await studio.deleteComment(selected.id, commentId);
                  if (!res.ok) setToast(res.error);
                  return res;
                }
              : async (commentId) => {
                  let deleted: any = null;
                  updateItem(selected.id, {
                    comments: selected.comments.map((c) => {
                      if (c.id === commentId) {
                        deleted = {
                          ...c,
                          text: '[Comment deleted]',
                          deletedAt: new Date().toISOString(),
                          mentions: [],
                        };
                        return deleted;
                      }
                      return c;
                    }),
                  });
                  return deleted
                    ? { ok: true, data: deleted }
                    : { ok: false, error: 'Comment not found.' };
                }
          }
        />
      )}
    </AppLayout>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ContentStudioApp />
    </BrowserRouter>
  );
}
