import React, { useEffect, useState } from 'react';
import { Activity, ArrowRight, CheckCircle2, Lock, LogOut, Play, ShieldCheck, UserPlus, Workflow, X, Zap } from 'lucide-react';
import { apiRequest, passwordLogin, registerUser } from '../api.js';
import { StatusPill } from './StatusPill.jsx';
import { CaptchaWidget } from './CaptchaWidget.jsx';

export function PublicPortal({ user, onAuthenticated, onNavigateAdmin, onLogout }) {
  const [overview, setOverview] = useState(null);
  const [recentEvents, setRecentEvents] = useState([]);
  const [selectedEvent, setSelectedEvent] = useState(null);

  // Interactive Public Sandbox state
  const [sandboxRouteId, setSandboxRouteId] = useState('order-created-erp');
  const [sandboxPayloadText, setSandboxPayloadText] = useState('');
  const [sandboxIdemKey, setSandboxIdemKey] = useState('');
  const [sandboxResult, setSandboxResult] = useState(null);
  const [sandboxError, setSandboxError] = useState('');
  const [sendingSandbox, setSendingSandbox] = useState(false);

  // Auth form state
  const [authTab, setAuthTab] = useState('signup');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState(null);
  const [captchaCode, setCaptchaCode] = useState('');
  const [captchaRefreshKey, setCaptchaRefreshKey] = useState(0);
  const [authError, setAuthError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fetchOverview = async () => {
    try {
      const data = await apiRequest('/api/v1/public/overview', { token: null });
      setOverview(data);
      if (user) {
        const evData = await apiRequest('/api/v1/events?limit=15');
        setRecentEvents(evData.events || []);
      }
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    fetchOverview();
    const timer = setInterval(fetchOverview, 4000);
    return () => clearInterval(timer);
  }, [user]);

  useEffect(() => {
    const routes = overview?.routes ?? [];
    const activeRoute = routes.find((r) => r.id === sandboxRouteId) || routes[0];
    if (activeRoute && !sandboxPayloadText) {
      setSandboxRouteId(activeRoute.id);
      setSandboxPayloadText(JSON.stringify(activeRoute.samplePayload ?? {}, null, 2));
    }
  }, [overview?.routes]);

  const handleRouteChange = (newRouteId) => {
    setSandboxRouteId(newRouteId);
    setSandboxResult(null);
    setSandboxError('');
    const found = (overview?.routes ?? []).find((r) => r.id === newRouteId);
    if (found) {
      setSandboxPayloadText(JSON.stringify(found.samplePayload ?? {}, null, 2));
    }
  };

  const handleSendSandbox = async (e) => {
    e.preventDefault();
    setSandboxError('');
    setSandboxResult(null);
    setSendingSandbox(true);
    try {
      const parsedPayload = JSON.parse(sandboxPayloadText);
      const res = await apiRequest('/api/v1/public/sandbox/send', {
        method: 'POST',
        body: {
          routeId: sandboxRouteId,
          payload: parsedPayload,
          idempotencyKey: sandboxIdemKey.trim() || undefined,
        },
      });
      setSandboxResult(res);
      setTimeout(fetchOverview, 250);
    } catch (err) {
      setSandboxError(err.details ? `${err.message}: ${JSON.stringify(err.details)}` : err.message);
    } finally {
      setSendingSandbox(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    setSubmitting(true);
    try {
      if (authTab === 'signup') {
        const res = await registerUser({
          name,
          email,
          password,
          captchaId: captcha?.captchaId || '',
          captchaCode,
        });
        setPassword('');
        setCaptchaCode('');
        onAuthenticated(res.user);
      } else {
        const res = await passwordLogin(email, password);
        setPassword('');
        onAuthenticated(res.user);
      }
    } catch (err) {
      setAuthError(err.message || 'Authentication failed');
      if (authTab === 'signup') {
        setCaptchaRefreshKey((k) => k + 1);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const overviewAndCatalog = (
    <>
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <span className="pill pill-info">Event-Driven Enterprise Gateway</span>
          <span className="pill pill-neutral mono">Driver: {overview?.queueDriver ?? 'memory'}</span>
        </div>
        <h1 style={{ margin: '6px 0 8px', fontSize: 24, letterSpacing: '-0.02em' }}>
          Webhook Ingestion, Schema Validation &amp; Microservice Routing
        </h1>
        <p style={{ margin: '0 0 16px', color: 'var(--text-secondary)' }}>
          GatewayShield ingests signed webhooks, validates payloads at runtime with Ajv &amp; Zod, applies dynamic JSON-to-JSON mappings, deduplicates with idempotency keys, and guarantees delivery using exponential backoff retries and Dead-Letter Queues.
        </p>

        <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
          <div className="kpi-card">
            <div className="kpi-label">
              <span>Active Routes</span>
              <Zap size={14} color="#60a5fa" />
            </div>
            <div className="kpi-value">{overview?.stats?.activeRoutes ?? 0}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">
              <span>Webhooks Ingested</span>
              <Activity size={14} color="#a78bfa" />
            </div>
            <div className="kpi-value">{overview?.stats?.webhooksIngested ?? 0}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">
              <span>Events Delivered</span>
              <CheckCircle2 size={14} color="#10b981" />
            </div>
            <div className="kpi-value" style={{ color: '#10b981' }}>
              {overview?.stats?.jobsDelivered ?? 0}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="card-title">Public Webhook Endpoints &amp; Integration Catalog</div>
          <span className="pill pill-neutral">POST /api/v1/webhooks/:routeId</span>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Route ID</th>
                <th>Integration</th>
                <th>Security</th>
                <th>Rate Limit</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {(overview?.routes ?? []).map((r) => (
                <tr key={r.id}>
                  <td className="mono" style={{ fontSize: 12 }}>{r.id}</td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{r.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{r.description}</div>
                  </td>
                  <td>
                    {r.requireHmac ? (
                      <span className="pill pill-success"><ShieldCheck size={11} /> HMAC-SHA256</span>
                    ) : (
                      <span className="pill pill-neutral">Standard</span>
                    )}
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>{r.rateLimit?.maxRequests ?? 120}/min</td>
                  <td>
                    <span className={`pill ${r.enabled ? 'pill-success' : 'pill-neutral'}`}>
                      {r.enabled ? 'Active' : 'Paused'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Workflow size={18} />
          </div>
          <div>
            <div>GatewayShield</div>
            <div className="brand-sub">Public Integration Portal &amp; Gateway Status</div>
          </div>
        </div>

        <div className="topbar-right">
          <span className="pill pill-success">
            <span className="dot-live" />
            {overview?.status === 'ok' ? 'Gateway Online' : 'Connecting...'}
          </span>
          {user && (
            <>
              <StatusPill value={user.role} />
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {user.email}
              </span>
              {overview?.isPrivateNetwork !== false && (user.role === 'admin' || user.role === 'operator') && (
                <button className="btn btn-primary btn-sm" onClick={onNavigateAdmin}>
                  <Lock size={13} /> Admin Console
                </button>
              )}
              <button className="btn btn-sm" onClick={onLogout}>
                <LogOut size={13} /> Logout
              </button>
            </>
          )}
          {!user && overview?.isPrivateNetwork !== false && (
            <button className="btn btn-primary btn-sm" onClick={onNavigateAdmin}>
              <Lock size={13} /> Admin Portal (/admin)
            </button>
          )}
        </div>
      </header>

      <main className="main-content">
        {user ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, width: '100%' }}>
            <div
              className="card"
              style={{
                background: 'linear-gradient(135deg, rgba(37, 99, 235, 0.16), rgba(124, 58, 237, 0.14))',
                borderColor: 'rgba(59, 130, 246, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <CheckCircle2 size={18} color="#10b981" />
                  <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>
                    Welcome to GatewayShield, {user.name}!
                  </span>
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  Signed in as <span className="mono">{user.email}</span> · Role: <StatusPill value={user.role} /> · Send test webhooks below to see live Ajv schema validation, JSON mapping, idempotency, and downstream delivery in action.
                </div>
              </div>
              {overview?.isPrivateNetwork !== false && (user.role === 'admin' || user.role === 'operator') && (
                <button className="btn btn-primary" onClick={onNavigateAdmin}>
                  Open Admin Console (/admin) <ArrowRight size={14} />
                </button>
              )}
            </div>

            {overviewAndCatalog}

            <div className="card">
              <div className="card-header">
                <div className="card-title">
                  <Zap size={16} color="#60a5fa" />
                  Interactive Webhook &amp; Payload Transformation Sandbox
                </div>
                <span className="pill pill-info">Live Pipeline Test</span>
              </div>
              <form onSubmit={handleSendSandbox} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <select
                    className="select"
                    value={sandboxRouteId}
                    onChange={(e) => handleRouteChange(e.target.value)}
                    style={{ flex: '1 1 260px' }}
                  >
                    {(overview?.routes ?? []).map((r) => (
                      <option key={r.id} value={r.id}>{r.id} — {r.name}</option>
                    ))}
                  </select>
                  <input
                    className="input mono"
                    placeholder="Optional Idempotency-Key (send twice to test dedup)"
                    value={sandboxIdemKey}
                    onChange={(e) => setSandboxIdemKey(e.target.value)}
                    style={{ flex: '1 1 240px' }}
                  />
                  <button type="submit" className="btn btn-primary" disabled={sendingSandbox}>
                    <Play size={14} /> {sendingSandbox ? 'Processing...' : 'Send Live Event'}
                  </button>
                </div>

                {sandboxError && <div className="pill pill-danger">{sandboxError}</div>}

                <div className="grid-equal">
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                      Incoming Webhook JSON Payload (Editable — validated by Ajv)
                    </div>
                    <textarea
                      className="textarea"
                      rows={10}
                      value={sandboxPayloadText}
                      onChange={(e) => setSandboxPayloadText(e.target.value)}
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                      Gateway Response &amp; Transformed Downstream JSON
                    </div>
                    <pre className="json-box" style={{ minHeight: 205 }}>
                      {sandboxResult
                        ? JSON.stringify(sandboxResult, null, 2)
                        : '// Click "Send Live Event" to validate, transform, and route this webhook through GatewayShield'}
                    </pre>
                  </div>
                </div>
              </form>
            </div>

            <div className="card">
              <div className="card-header">
                <div className="card-title">Live Event Feed (Click any row to inspect trace)</div>
                <span className="pill pill-success">{recentEvents.length} recent</span>
              </div>
              {recentEvents.length === 0 ? (
                <div className="empty-state" style={{ padding: 20 }}>
                  No events yet. Use the Interactive Webhook Sandbox above to send your first event!
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Event ID</th>
                        <th>Route</th>
                        <th>Correlation ID</th>
                        <th>Attempts</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentEvents.map((evt) => (
                        <tr key={evt.eventId} className="clickable" onClick={() => setSelectedEvent(evt)}>
                          <td className="mono" style={{ fontSize: 12 }}>{evt.eventId}</td>
                          <td className="mono" style={{ fontSize: 12 }}>{evt.routeId}</td>
                          <td className="mono" style={{ fontSize: 12, color: '#93c5fd' }}>{evt.correlationId}</td>
                          <td>{evt.attemptCount} / {evt.maxAttempts}</td>
                          <td><StatusPill value={evt.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {selectedEvent && (
              <div className="drawer-backdrop" onClick={() => setSelectedEvent(null)}>
                <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>Event Trace Details</div>
                      <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>{selectedEvent.eventId}</div>
                    </div>
                    <button className="btn btn-sm" onClick={() => setSelectedEvent(null)}>
                      <X size={14} /> Close
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <StatusPill value={selectedEvent.status} />
                    <span className="pill pill-info mono">corr: {selectedEvent.correlationId}</span>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, marginBottom: 6 }}>Raw Ingress Payload</div>
                    <pre className="json-box">{JSON.stringify(selectedEvent.rawPayload, null, 2)}</pre>
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, marginBottom: 6 }}>Transformed Downstream Payload</div>
                    <pre className="json-box">{JSON.stringify(selectedEvent.transformedPayload, null, 2)}</pre>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="grid-2" style={{ alignItems: 'start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {overviewAndCatalog}
            </div>

            <div className="card">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className={`btn ${authTab === 'signup' ? 'btn-primary' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => {
                      setAuthTab('signup');
                      setAuthError('');
                    }}
                  >
                    <UserPlus size={14} /> Sign Up (CAPTCHA)
                  </button>
                  <button
                    type="button"
                    className={`btn ${authTab === 'signin' ? 'btn-primary' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => {
                      setAuthTab('signin');
                      setAuthError('');
                    }}
                  >
                    <Lock size={14} /> Public Sign In
                  </button>
                </div>

                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {authTab === 'signup'
                    ? 'Create a public account by solving the CAPTCHA code below to unlock the full-page portal and live webhook tester.'
                    : 'Sign in with your registered email and password. Administrators should use /admin.'}
                </p>

                {authError && <div className="pill pill-danger">{authError}</div>}

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {authTab === 'signup' && (
                    <label>
                      <div style={{ fontSize: 12, marginBottom: 4 }}>Full Name</div>
                      <input
                        className="input"
                        style={{ width: '100%' }}
                        required
                        minLength={2}
                        placeholder="Alex Rivera"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </label>
                  )}
                  <label>
                    <div style={{ fontSize: 12, marginBottom: 4 }}>Email Address</div>
                    <input
                      className="input"
                      style={{ width: '100%' }}
                      type="email"
                      required
                      placeholder="you@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                  <label>
                    <div style={{ fontSize: 12, marginBottom: 4 }}>Password (min 8 chars)</div>
                    <input
                      className="input"
                      style={{ width: '100%' }}
                      type="password"
                      required
                      minLength={8}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>

                  {authTab === 'signup' && (
                    <CaptchaWidget
                      scope="public"
                      captcha={captcha}
                      onCaptchaLoaded={setCaptcha}
                      code={captchaCode}
                      onCodeChange={setCaptchaCode}
                      refreshKey={captchaRefreshKey}
                    />
                  )}

                  <button type="submit" className="btn btn-primary" disabled={submitting}>
                    {submitting
                      ? 'Verifying...'
                      : authTab === 'signup'
                        ? 'Verify CAPTCHA & Create Account'
                        : 'Sign In'}
                  </button>
                </form>

                {overview?.isPrivateNetwork !== false ? (
                  <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Gateway Administrator?</span>
                    <button type="button" className="btn btn-sm" onClick={onNavigateAdmin}>
                      Go to /admin Login <ArrowRight size={12} />
                    </button>
                  </div>
                ) : (
                  <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12, fontSize: 12, color: 'var(--text-muted)' }}>
                    Admin console access is restricted to the private network host.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
