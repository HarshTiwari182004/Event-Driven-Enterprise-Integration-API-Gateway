import React, { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { StatusPill } from './StatusPill.jsx';

export function EventsTab({ events, routes }) {
  const [statusFilter, setStatusFilter] = useState('');
  const [routeFilter, setRouteFilter] = useState('');
  const [searchText, setSearchText] = useState('');
  const [selectedEvent, setSelectedEvent] = useState(null);

  const filtered = useMemo(() => {
    return events.filter((e) => {
      if (statusFilter && e.status !== statusFilter) return false;
      if (routeFilter && e.routeId !== routeFilter) return false;
      if (searchText) {
        const q = searchText.toLowerCase();
        const match =
          e.eventId?.toLowerCase().includes(q) ||
          e.correlationId?.toLowerCase().includes(q) ||
          e.idempotencyKey?.toLowerCase().includes(q) ||
          e.routeId?.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [events, statusFilter, routeFilter, searchText]);

  return (
    <div className="card">
      <div className="card-header" style={{ flexWrap: 'wrap' }}>
        <div className="card-title">Event Pipeline & Delivery Traces</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, color: 'var(--text-muted)' }} />
            <input
              className="input mono"
              placeholder="Filter correlationId / eventId..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              style={{ paddingLeft: 30, width: 240 }}
            />
          </div>
          <select className="select" value={routeFilter} onChange={(e) => setRouteFilter(e.target.value)}>
            <option value="">All Routes</option>
            {routes.map((r) => (
              <option key={r.id} value={r.id}>{r.id}</option>
            ))}
          </select>
          <select className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="queued">queued</option>
            <option value="processing">processing</option>
            <option value="retrying">retrying</option>
            <option value="delivered">delivered</option>
            <option value="dlq">dlq</option>
            <option value="resolved">resolved</option>
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state">No events match the current filters.</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Event ID</th>
                <th>Correlation ID</th>
                <th>Route</th>
                <th>Target</th>
                <th>Attempts</th>
                <th>Status</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((evt) => (
                <tr key={evt.eventId} className="clickable" onClick={() => setSelectedEvent(evt)}>
                  <td className="mono" style={{ fontSize: 12 }}>{evt.eventId}</td>
                  <td className="mono" style={{ fontSize: 12, color: '#93c5fd' }}>{evt.correlationId}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{evt.routeId}</td>
                  <td className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{evt.targetUrl}</td>
                  <td>{evt.attemptCount} / {evt.maxAttempts}</td>
                  <td><StatusPill value={evt.status} /></td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {new Date(evt.updatedAt).toLocaleTimeString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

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
              {selectedEvent.idempotencyKey && (
                <span className="pill pill-purple mono">idem: {selectedEvent.idempotencyKey}</span>
              )}
            </div>

            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Attempt History (Exponential Backoff)</div>
              {selectedEvent.attempts.length === 0 ? (
                <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Queued for initial delivery...</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {selectedEvent.attempts.map((a) => (
                    <div
                      key={a.attempt}
                      style={{
                        background: 'var(--bg-canvas)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 7,
                        padding: 10,
                        fontSize: 12,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>
                          <strong>Attempt #{a.attempt}</strong> · HTTP {a.httpStatus} · {a.durationMs}ms
                        </span>
                        <StatusPill value={a.status} />
                      </div>
                      {a.error && <div style={{ color: '#fca5a5', marginTop: 4 }}>{a.error}</div>}
                    </div>
                  ))}
                </div>
              )}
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
  );
}
