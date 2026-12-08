import React, { useState } from 'react';
import { AlertTriangle, Check, RotateCcw, X } from 'lucide-react';
import { StatusPill } from './StatusPill.jsx';

export function DlqTab({ items, userRole, onReplayOne, onReplayAll, onResolveOne }) {
  const [inspectItem, setInspectItem] = useState(null);
  const [overrideJson, setOverrideJson] = useState('');
  const [jsonError, setJsonError] = useState('');

  const canOperate = userRole === 'admin' || userRole === 'operator';

  const openInspector = (item) => {
    setInspectItem(item);
    setOverrideJson(JSON.stringify(item.transformedPayload, null, 2));
    setJsonError('');
  };

  const handleReplayWithOverride = async () => {
    try {
      const parsed = JSON.parse(overrideJson);
      setJsonError('');
      await onReplayOne(inspectItem.eventId, parsed);
      setInspectItem(null);
    } catch (err) {
      setJsonError(`Invalid JSON payload: ${err.message}`);
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <div className="card-title">
          <AlertTriangle size={16} color="#ef4444" />
          Dead-Letter Queue (DLQ)
          <span className="pill pill-danger">{items.length} failed</span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className="btn btn-primary"
            disabled={!canOperate || items.length === 0}
            onClick={() => onReplayAll()}
            title={!canOperate ? 'Requires operator or admin role' : 'Replay all DLQ events'}
          >
            <RotateCcw size={14} /> Replay All ({items.length})
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="empty-state">
          Dead-Letter Queue is empty. Exhausted webhook deliveries will appear here for inspection and replay.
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
                <th>Failure Reason</th>
                <th>Failed At</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.eventId} className="clickable" onClick={() => openInspector(item)}>
                  <td className="mono" style={{ fontSize: 12 }}>{item.eventId}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{item.routeId}</td>
                  <td className="mono" style={{ fontSize: 12, color: '#93c5fd' }}>{item.correlationId}</td>
                  <td>{item.attemptCount} / {item.maxAttempts}</td>
                  <td style={{ color: '#fca5a5', maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.reason}
                  </td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {new Date(item.dlqAt).toLocaleTimeString()}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={!canOperate}
                        onClick={() => onReplayOne(item.eventId)}
                      >
                        <RotateCcw size={12} /> Replay
                      </button>
                      <button
                        className="btn btn-sm"
                        disabled={!canOperate}
                        onClick={() => onResolveOne(item.eventId)}
                      >
                        <Check size={12} /> Resolve
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {inspectItem && (
        <div className="drawer-backdrop" onClick={() => setInspectItem(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>Inspect & Replay DLQ Event</div>
                <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>{inspectItem.eventId}</div>
              </div>
              <button className="btn btn-sm" onClick={() => setInspectItem(null)}>
                <X size={14} /> Close
              </button>
            </div>

            <div className="toast-banner" style={{ background: 'var(--danger-soft)', border: '1px solid rgba(239,68,68,0.35)' }}>
              <span><strong>Error:</strong> {inspectItem.reason}</span>
              <StatusPill value="dlq" />
            </div>

            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Failed Attempts ({inspectItem.attempts.length})</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {inspectItem.attempts.map((a) => (
                  <div
                    key={a.attempt}
                    style={{
                      background: 'var(--bg-canvas)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 6,
                      padding: 8,
                      fontSize: 12,
                    }}
                  >
                    <strong>Attempt #{a.attempt}</strong> · HTTP {a.httpStatus} · {a.durationMs}ms —{' '}
                    <span style={{ color: '#fca5a5' }}>{a.error}</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Editable Transformed Payload (for Replay)</div>
              <textarea
                className="textarea"
                rows={12}
                value={overrideJson}
                onChange={(e) => setOverrideJson(e.target.value)}
                disabled={!canOperate}
              />
              {jsonError && <div style={{ color: '#fca5a5', fontSize: 12, marginTop: 4 }}>{jsonError}</div>}
            </div>

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button
                className="btn"
                disabled={!canOperate}
                onClick={async () => {
                  await onResolveOne(inspectItem.eventId);
                  setInspectItem(null);
                }}
              >
                <Check size={14} /> Mark Resolved
              </button>
              <button
                className="btn btn-primary"
                disabled={!canOperate}
                onClick={handleReplayWithOverride}
              >
                <RotateCcw size={14} /> Replay Event Now
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
