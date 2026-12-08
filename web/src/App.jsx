import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, ArrowLeft, GitBranch, Layers, Shield, Users, Workflow } from 'lucide-react';
import { adminCaptchaLogin, apiRequest, demoLogin, getStoredToken, setStoredToken } from './api.js';
import { CaptchaWidget } from './components/CaptchaWidget.jsx';
import { StatusPill } from './components/StatusPill.jsx';
import { OverviewTab } from './components/OverviewTab.jsx';
import { EventsTab } from './components/EventsTab.jsx';
import { DlqTab } from './components/DlqTab.jsx';
import { RoutesStudioTab } from './components/RoutesStudioTab.jsx';
import { LogsSecurityTab } from './components/LogsSecurityTab.jsx';
import { UsersTab } from './components/UsersTab.jsx';
import { PublicPortal } from './components/PublicPortal.jsx';

export default function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [user, setUser] = useState(null);
  const [authMode, setAuthMode] = useState('loading');
  const [loginEmail, setLoginEmail] = useState('admin@gateway.local');
  const [loginPassword, setLoginPassword] = useState('');
  const [adminCaptcha, setAdminCaptcha] = useState(null);
  const [adminCaptchaCode, setAdminCaptchaCode] = useState('');
  const [adminCaptchaRefreshKey, setAdminCaptchaRefreshKey] = useState(0);
  const [loginError, setLoginError] = useState('');
  const [activeTab, setActiveTab] = useState('overview');
  const [metricsData, setMetricsData] = useState(null);
  const [events, setEvents] = useState([]);
  const [dlqItems, setDlqItems] = useState([]);
  const [routes, setRoutes] = useState([]);
  const [logs, setLogs] = useState([]);
  const [idempotencyKeys, setIdempotencyKeys] = useState([]);
  const [usersData, setUsersData] = useState(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [toast, setToast] = useState(null);

  const isAdminRoute = pathname.startsWith('/admin');

  const navigate = useCallback((targetPath) => {
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
      setPathname(targetPath);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const notify = useCallback((message, type = 'info') => {
    setToast({ message, type, id: Date.now() });
    setTimeout(() => {
      setToast((current) => (current && Date.now() - current.id >= 3800 ? null : current));
    }, 4000);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [mRes, eRes, dRes, rRes, lRes, iRes, uRes] = await Promise.all([
        apiRequest('/api/v1/metrics'),
        apiRequest('/api/v1/events?limit=100'),
        apiRequest('/api/v1/dlq?limit=100'),
        apiRequest('/api/v1/routes'),
        apiRequest('/api/v1/logs?limit=150'),
        apiRequest('/api/v1/idempotency'),
        apiRequest('/api/v1/admin/users').catch(() => null),
      ]);
      setMetricsData(mRes);
      setEvents(eRes.events || []);
      setDlqItems(dRes.items || []);
      setRoutes(rRes.routes || []);
      setLogs(lRes.logs || []);
      setIdempotencyKeys(iRes.keys || []);
      if (uRes) setUsersData(uRes);
    } catch (err) {
      if (err.status === 401) {
        setStoredToken(null);
        setUser(null);
        setAuthMode('login');
      } else {
        notify(err.message, 'error');
      }
    }
  }, [notify]);

  useEffect(() => {
    async function initAuth() {
      const existing = getStoredToken();
      if (existing) {
        try {
          const me = await apiRequest('/api/v1/auth/me');
          setUser(me.user);
          setAuthMode('ready');
          return;
        } catch {
          setStoredToken(null);
        }
      }
      // Only auto-demo-login on /admin in development; public portal '/' never auto-logs in as admin
      if (isAdminRoute) {
        try {
          const login = await demoLogin('admin');
          setUser(login.user);
          setAuthMode('demo');
          return;
        } catch {
          // Production disables demo login -> show Admin Login screen
        }
      }
      setAuthMode('login');
    }
    initAuth();
  }, [isAdminRoute]);

  useEffect(() => {
    if (!user || !isAdminRoute) return;
    loadAll();
    const timer = setInterval(loadAll, 4000);
    return () => clearInterval(timer);
  }, [user, isAdminRoute, loadAll]);

  useEffect(() => {
    if (!user || !isAdminRoute) return;
    const token = getStoredToken();
    if (!token) return;

    const es = new EventSource(`/api/v1/stream?token=${encodeURIComponent(token)}`);
    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);

    es.addEventListener('event', () => loadAll());
    es.addEventListener('dlq', () => loadAll());
    es.addEventListener('log', (msg) => {
      try {
        const entry = JSON.parse(msg.data);
        setLogs((prev) => [entry, ...prev].slice(0, 150));
      } catch {
        // ignore parse errors
      }
    });

    return () => es.close();
  }, [user, isAdminRoute, loadAll]);

  const handleRoleSwitch = async (role) => {
    try {
      const res = await demoLogin(role);
      setUser(res.user);
      notify(`Switched JWT session to '${res.user.role}' (${res.user.email})`, 'success');
      await loadAll();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const handleAdminCredentialSubmit = async (e) => {
    e.preventDefault();
    setLoginError('');
    try {
      const res = await adminCaptchaLogin({
        email: loginEmail,
        password: loginPassword,
        captchaId: adminCaptcha?.captchaId || '',
        captchaCode: adminCaptchaCode,
      });
      setUser(res.user);
      setAuthMode('ready');
      setLoginPassword('');
      setAdminCaptchaCode('');
    } catch (err) {
      setLoginError(err.message || 'Authentication failed');
      setAdminCaptchaRefreshKey((k) => k + 1);
    }
  };

  const handleLogout = () => {
    setStoredToken(null);
    setUser(null);
    setAdminCaptchaCode('');
    setAdminCaptchaRefreshKey((k) => k + 1);
    setAuthMode('login');
  };

  const handleSimulateWebhook = async (routeId, options = {}) => {
    try {
      const res = await apiRequest(`/api/v1/routes/${routeId}/simulate`, {
        method: 'POST',
        body: options,
      });
      if (res.deduplicated) {
        notify(`Idempotency suppressed duplicate webhook (existing event: ${res.eventId})`, 'info');
      } else {
        notify(`Webhook queued as ${res.eventId} (corr: ${res.correlationId})`, 'success');
      }
      await loadAll();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const handleConfigureService = async (name, config) => {
    try {
      await apiRequest(`/api/v1/microservices/${name}`, {
        method: 'PATCH',
        body: config,
      });
      notify(`Microservice '${name}' set to ${config.mode}`, 'success');
      await loadAll();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const handleReplayOne = async (eventId, overridePayload = null) => {
    try {
      await apiRequest(`/api/v1/dlq/${eventId}/replay`, {
        method: 'POST',
        body: overridePayload ? { overridePayload } : {},
      });
      notify(`Replayed DLQ event ${eventId}`, 'success');
      await loadAll();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const handleReplayAll = async () => {
    try {
      const res = await apiRequest('/api/v1/dlq/replay-all', { method: 'POST', body: {} });
      notify(`Replayed ${res.replayedCount} event(s) from DLQ`, 'success');
      await loadAll();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  const handleResolveOne = async (eventId) => {
    try {
      await apiRequest(`/api/v1/dlq/${eventId}/resolve`, {
        method: 'POST',
        body: { note: 'Resolved via monitoring portal' },
      });
      notify(`Marked ${eventId} as resolved`, 'success');
      await loadAll();
    } catch (err) {
      notify(err.message, 'error');
    }
  };

  if (!isAdminRoute) {
    return (
      <PublicPortal
        user={user}
        onAuthenticated={(loggedInUser) => {
          setUser(loggedInUser);
          setAuthMode('ready');
        }}
        onNavigateAdmin={() => navigate('/admin')}
        onLogout={handleLogout}
      />
    );
  }

  if (!user) {
    return (
      <div className="app-shell" style={{ justifyContent: 'center', alignItems: 'center', padding: 20 }}>
        <div className="card" style={{ width: 'min(420px, 100%)', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="brand">
            <div className="brand-icon"><Workflow size={18} /></div>
            <div>
              <div>GatewayShield Admin Portal</div>
              <div className="brand-sub">Administrator &amp; SRE RBAC + CAPTCHA (/admin)</div>
            </div>
          </div>

          {loginError && <div className="pill pill-danger">{loginError}</div>}

          <form onSubmit={handleAdminCredentialSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label>
              <div style={{ fontSize: 12, marginBottom: 4 }}>Admin / Operator ID (Email)</div>
              <input
                className="input"
                style={{ width: '100%' }}
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
              />
            </label>
            <label>
              <div style={{ fontSize: 12, marginBottom: 4 }}>Password</div>
              <input
                className="input"
                style={{ width: '100%' }}
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
              />
            </label>

            <CaptchaWidget
              scope="admin"
              captcha={adminCaptcha}
              onCaptchaLoaded={setAdminCaptcha}
              code={adminCaptchaCode}
              onCodeChange={setAdminCaptchaCode}
              refreshKey={adminCaptchaRefreshKey}
            />

            <button type="submit" className="btn btn-primary">Verify CAPTCHA &amp; Sign In</button>
          </form>

          <button type="button" className="btn" onClick={() => navigate('/')}>
            <ArrowLeft size={14} /> Back to Public Portal (/)
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand" style={{ cursor: 'pointer' }} onClick={() => navigate('/')}>
          <div className="brand-icon">
            <Workflow size={18} />
          </div>
          <div>
            <div>GatewayShield</div>
            <div className="brand-sub">Monitoring &amp; Admin Console (/admin)</div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button className={`nav-tab ${activeTab === 'overview' ? 'active' : ''}`} onClick={() => setActiveTab('overview')}>
            <Activity size={15} /> Overview
          </button>
          <button className={`nav-tab ${activeTab === 'events' ? 'active' : ''}`} onClick={() => setActiveTab('events')}>
            <Layers size={15} /> Events ({events.length})
          </button>
          <button className={`nav-tab ${activeTab === 'dlq' ? 'active' : ''}`} onClick={() => setActiveTab('dlq')}>
            <AlertTriangle size={15} color={dlqItems.length > 0 ? '#ef4444' : undefined} />
            DLQ
            {dlqItems.length > 0 && <span className="pill pill-danger">{dlqItems.length}</span>}
          </button>
          <button className={`nav-tab ${activeTab === 'routes' ? 'active' : ''}`} onClick={() => setActiveTab('routes')}>
            <GitBranch size={15} /> Routes &amp; Mapping
          </button>
          <button className={`nav-tab ${activeTab === 'security' ? 'active' : ''}`} onClick={() => setActiveTab('security')}>
            <Shield size={15} /> Logs &amp; Security
          </button>
          <button className={`nav-tab ${activeTab === 'users' ? 'active' : ''}`} onClick={() => setActiveTab('users')}>
            <Users size={15} /> Users ({metricsData?.usersSummary?.onlineNow ?? 0}/{metricsData?.usersSummary?.totalUsers ?? 0})
          </button>
        </nav>

        <div className="topbar-right">
          <button className="btn btn-sm" onClick={() => navigate('/')}>Public Site</button>
          <span className="pill pill-neutral" title="Live Server-Sent Events Stream">
            <span className="dot-live" style={{ background: sseConnected ? 'var(--success)' : 'var(--warning)' }} />
            {sseConnected ? 'SSE Live' : 'Polling'}
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <StatusPill value={user.role} />
            {authMode === 'demo' ? (
              <select
                className="select"
                value={user.role}
                onChange={(e) => handleRoleSwitch(e.target.value)}
                title="Switch JWT RBAC Role (Demo)"
                style={{ padding: '4px 8px', fontSize: 12 }}
              >
                <option value="admin">admin@gateway.local (Admin)</option>
                <option value="operator">ops@gateway.local (Operator)</option>
                <option value="viewer">viewer@gateway.local (Viewer)</option>
              </select>
            ) : (
              <>
                <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{user.email}</span>
                <button className="btn btn-sm" onClick={handleLogout}>Sign Out</button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="main-content">
        {toast && (
          <div
            className="toast-banner"
            style={{
              background:
                toast.type === 'error'
                  ? 'var(--danger-soft)'
                  : toast.type === 'success'
                    ? 'var(--success-soft)'
                    : 'var(--accent-soft)',
              border: '1px solid var(--border-strong)',
            }}
          >
            <span>{toast.message}</span>
            <button className="btn btn-sm" onClick={() => setToast(null)}>Dismiss</button>
          </div>
        )}

        {activeTab === 'overview' && (
          <OverviewTab
            metrics={metricsData?.metrics}
            queue={metricsData?.queue}
            routes={routes}
            microservices={metricsData?.microservices || []}
            usersSummary={metricsData?.usersSummary}
            userRole={user?.role}
            onSimulateWebhook={handleSimulateWebhook}
            onConfigureService={handleConfigureService}
            onOpenDlq={() => setActiveTab('dlq')}
            onOpenUsers={() => setActiveTab('users')}
          />
        )}

        {activeTab === 'events' && <EventsTab events={events} routes={routes} />}

        {activeTab === 'dlq' && (
          <DlqTab
            items={dlqItems}
            userRole={user?.role}
            onReplayOne={handleReplayOne}
            onReplayAll={handleReplayAll}
            onResolveOne={handleResolveOne}
          />
        )}

        {activeTab === 'routes' && (
          <RoutesStudioTab
            routes={routes}
            userRole={user?.role}
            onRefreshRoutes={loadAll}
            onNotify={notify}
          />
        )}

        {activeTab === 'security' && (
          <LogsSecurityTab
            logs={logs}
            idempotencyKeys={idempotencyKeys}
            rateLimiter={metricsData?.rateLimiter}
          />
        )}

        {activeTab === 'users' && <UsersTab usersData={usersData} />}
      </main>
    </div>
  );
}
