import React, { useMemo, useState } from 'react';
import { KeyRound, Lock, Search, Terminal } from 'lucide-react';
import { StatusPill } from './StatusPill.jsx';

export function LogsSecurityTab({ logs, idempotencyKeys, rateLimiter }) {
  const [levelFilter, setLevelFilter] = useState('');
  const [search, setSearch] = useState('');

  const filteredLogs = useMemo(() => {
    return logs.filter((l) => {
      if (levelFilter && l.level !== levelFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        const match =
          l.msg?.toLowerCase().includes(q) ||
          l.correlationId?.toLowerCase().includes(q) ||
          l.routeId?.toLowerCase().includes(q) ||
          l.eventId?.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [logs, levelFilter, search]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="grid-equal">
        <div className="card">
          <div className="card-header">
            <div className="card-title">
              <KeyRound size={15} color="#8b5cf6" />
              Idempotency Key Ledger ({idempotencyKeys.length})
            </div>
          </div>
          {idempotencyKeys.length === 0 ? (
            <div className="empty-state" style={{ padding: 20 }}>
              No idempotency keys recorded yet. Pass an <code>X-Idempotency-Key</code> in the Simulator to test deduplication.
            </div>
          ) : (
            <div style={{ maxHeight: 240, overflow: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>Route</th>
                    <th>Event ID</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {idempotencyKeys.map((k) => (
                    <tr key={`${k.routeId}:${k.key}`}>
                      <td className="mono" style={{ fontSize: 12 }}>{k.key}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{k.routeId}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{k.eventId}</td>
                      <td><StatusPill value={k.status === 'accepted' ? 'delivered' : k.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <div className="card-title">
              <Lock size={15} color="#f59e0b" />
              Rate Limiter & Security Telemetry
            </div>
            <span className="pill pill-info">{rateLimiter?.activeBuckets ?? 0} active buckets</span>
          </div>
          {(rateLimiter?.recentBlocks ?? []).length === 0 ? (
            <div className="empty-state" style={{ padding: 20 }}>
              No 429 rate-limit blocks recorded in the current window.
            </div>
          ) : (
            <div style={{ maxHeight: 240, overflow: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Bucket Key</th>
                    <th>Limit</th>
                    <th>Retry-After</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {rateLimiter.recentBlocks.map((b, idx) => (
                    <tr key={`${b.key}-${idx}`}>
                      <td className="mono" style={{ fontSize: 12 }}>{b.key}</td>
                      <td>{b.limit}</td>
                      <td>{b.retryAfterSeconds}s</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{new Date(b.timestamp).toLocaleTimeString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header" style={{ flexWrap: 'wrap' }}>
          <div className="card-title">
            <Terminal size={16} color="#60a5fa" />
            Structured Correlation Logs
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search size={14} style={{ position: 'absolute', left: 10, color: 'var(--text-muted)' }} />
              <input
                className="input mono"
                placeholder="Search correlationId or message..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ paddingLeft: 30, width: 250 }}
              />
            </div>
            <select className="select" value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)}>
              <option value="">All Levels</option>
              <option value="info">info</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
          </div>
        </div>

        <div style={{ maxHeight: 420, overflow: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Level</th>
                <th>Correlation ID</th>
                <th>Route</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.map((l) => (
                <tr key={l.id}>
                  <td className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    {new Date(l.timestamp).toLocaleTimeString()}
                  </td>
                  <td><StatusPill value={l.level} /></td>
                  <td className="mono" style={{ fontSize: 11.5, color: '#93c5fd' }}>{l.correlationId || '—'}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{l.routeId || '—'}</td>
                  <td style={{ fontSize: 12.5 }}>{l.msg}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
