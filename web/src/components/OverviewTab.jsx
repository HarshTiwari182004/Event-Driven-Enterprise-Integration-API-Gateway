import React, { useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Clock, CopyCheck, Play, RefreshCw, ShieldAlert, Users, Zap } from 'lucide-react';
import { StatusPill } from './StatusPill.jsx';

export function OverviewTab({
  metrics,
  queue,
  routes,
  microservices,
  usersSummary,
  userRole,
  onSimulateWebhook,
  onConfigureService,
  onOpenDlq,
  onOpenUsers,
}) {
  const [selectedRouteId, setSelectedRouteId] = useState(routes[0]?.id || 'order-created-erp');
  const [customIdemKey, setCustomIdemKey] = useState('');
  const [sending, setSending] = useState(false);

  const counters = metrics?.counters ?? {};
  const latency = metrics?.latency ?? {};
  const canOperate = userRole === 'admin' || userRole === 'operator';

  const handleFire = async () => {
    setSending(true);
    try {
      await onSimulateWebhook(selectedRouteId, {
        idempotencyKey: customIdemKey.trim() || undefined,
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Webhooks Ingested</span>
            <Activity size={15} color="#60a5fa" />
          </div>
          <div className="kpi-value">{counters.webhooksIngested ?? 0}</div>
          <div className="kpi-sub">Queue Driver: <span className="mono">{queue?.driver ?? 'memory'}</span></div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Delivered</span>
            <CheckCircle2 size={15} color="#10b981" />
          </div>
          <div className="kpi-value" style={{ color: '#10b981' }}>{counters.jobsDelivered ?? 0}</div>
          <div className="kpi-sub">Avg {latency.avgMs ?? 0}ms · p95 {latency.p95Ms ?? 0}ms</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Backoff Retries</span>
            <RefreshCw size={15} color="#f59e0b" />
          </div>
          <div className="kpi-value" style={{ color: '#f59e0b' }}>{counters.retriesScheduled ?? 0}</div>
          <div className="kpi-sub">Active retrying: {queue?.counts?.retrying ?? 0}</div>
        </div>

        <div className="kpi-card" style={{ cursor: 'pointer' }} onClick={onOpenDlq}>
          <div className="kpi-label">
            <span>Dead-Letter Queue</span>
            <AlertTriangle size={15} color="#ef4444" />
          </div>
          <div className="kpi-value" style={{ color: (queue?.counts?.dlq ?? 0) > 0 ? '#ef4444' : 'inherit' }}>
            {queue?.counts?.dlq ?? 0}
          </div>
          <div className="kpi-sub">Replayed: {counters.dlqReplayed ?? 0} · Resolved: {counters.dlqResolved ?? 0}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Idempotency Deduped</span>
            <CopyCheck size={15} color="#8b5cf6" />
          </div>
          <div className="kpi-value">{counters.webhooksDeduplicated ?? 0}</div>
          <div className="kpi-sub">Duplicate deliveries blocked</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Security / Schema Blocks</span>
            <ShieldAlert size={15} color="#94a3b8" />
          </div>
          <div className="kpi-value">
            {(counters.webhooksRejectedSchema ?? 0) + (counters.webhooksRejectedHmac ?? 0) + (counters.rateLimited ?? 0)}
          </div>
          <div className="kpi-sub">
            Schema: {counters.webhooksRejectedSchema ?? 0} · HMAC: {counters.webhooksRejectedHmac ?? 0} · 429: {counters.rateLimited ?? 0}
          </div>
        </div>

        <div className="kpi-card" style={{ cursor: 'pointer' }} onClick={onOpenUsers}>
          <div className="kpi-label">
            <span>Connected Users</span>
            <Users size={15} color="#60a5fa" />
          </div>
          <div className="kpi-value" style={{ color: '#60a5fa' }}>{usersSummary?.onlineNow ?? 0}</div>
          <div className="kpi-sub">
            {usersSummary?.totalUsers ?? 0} registered · {usersSummary?.sseStreams ?? 0} SSE live
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <div className="card-title">
              <Zap size={16} color="#60a5fa" />
              Webhook Traffic Simulator
            </div>
            <span className="pill pill-info">HMAC + Ajv + Idempotency</span>
          </div>
          <p style={{ margin: '0 0 12px', color: 'var(--text-secondary)', fontSize: 13 }}>
            Fire a signed sample webhook into any integration route. Reuse an Idempotency Key to verify duplicate suppression, or set a downstream service to <strong>Flaky / Down</strong> to watch exponential backoff and DLQ capture.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <select
              className="select"
              value={selectedRouteId}
              onChange={(e) => setSelectedRouteId(e.target.value)}
              style={{ flex: '1 1 240px' }}
            >
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} — {r.name}
                </option>
              ))}
            </select>
            <input
              className="input mono"
              placeholder="Optional Idempotency-Key (e.g. req-101)"
              value={customIdemKey}
              onChange={(e) => setCustomIdemKey(e.target.value)}
              style={{ flex: '1 1 200px' }}
            />
            <button
              className="btn btn-primary"
              disabled={!canOperate || sending}
              onClick={handleFire}
              title={!canOperate ? 'Requires operator or admin role' : 'Send signed webhook'}
            >
              <Play size={14} />
              {sending ? 'Sending...' : 'Send Webhook'}
            </button>
          </div>

          <div style={{ marginTop: 18 }}>
            <div className="card-title" style={{ marginBottom: 8, fontSize: 13 }}>
              <Clock size={14} color="#94a3b8" />
              Route Throughput Summary
            </div>
            <table>
              <thead>
                <tr>
                  <th>Route</th>
                  <th>Ingested</th>
                  <th>Delivered</th>
                  <th>Retried</th>
                  <th>DLQ</th>
                  <th>Deduped</th>
                </tr>
              </thead>
              <tbody>
                {(metrics?.routes ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ color: 'var(--text-muted)', textAlign: 'center' }}>
                      No webhook traffic recorded yet. Send a test webhook above!
                    </td>
                  </tr>
                ) : (
                  metrics.routes.map((r) => (
                    <tr key={r.routeId}>
                      <td className="mono">{r.routeId}</td>
                      <td>{r.ingested}</td>
                      <td style={{ color: '#10b981' }}>{r.delivered}</td>
                      <td style={{ color: '#f59e0b' }}>{r.retried}</td>
                      <td style={{ color: r.dlq > 0 ? '#ef4444' : 'inherit' }}>{r.dlq}</td>
                      <td>{r.deduplicated}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div className="card-title">Downstream Microservices (Fault Injection)</div>
            <span className="pill pill-neutral">local:// targets</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {microservices.map((svc) => (
              <div
                key={svc.name}
                style={{
                  background: 'var(--bg-canvas)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 8,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{svc.label}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      local://{svc.name} · Deliveries: {svc.deliveryCount}
                      {svc.mode === 'flaky' ? ` · Fails remaining: ${svc.failRemaining}` : ''}
                    </div>
                  </div>
                  <StatusPill value={svc.mode} />
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    className={`btn btn-sm ${svc.mode === 'healthy' ? 'btn-success' : ''}`}
                    disabled={!canOperate}
                    onClick={() => onConfigureService(svc.name, { mode: 'healthy', failRemaining: 0 })}
                  >
                    Healthy
                  </button>
                  <button
                    className={`btn btn-sm ${svc.mode === 'flaky' ? 'btn-primary' : ''}`}
                    disabled={!canOperate}
                    onClick={() => onConfigureService(svc.name, { mode: 'flaky', failRemaining: 2 })}
                    title="Fail next 2 attempts, then recover on 3rd attempt"
                  >
                    Flaky (2 fails → recover)
                  </button>
                  <button
                    className={`btn btn-sm ${svc.mode === 'down' ? 'btn-danger' : ''}`}
                    disabled={!canOperate}
                    onClick={() => onConfigureService(svc.name, { mode: 'down', statusCode: 503 })}
                    title="Exhaust all retries and send to Dead-Letter Queue"
                  >
                    Down (503 → DLQ)
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
