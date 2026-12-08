import React from 'react';
import { Radio, Users } from 'lucide-react';
import { StatusPill } from './StatusPill.jsx';

export function UsersTab({ usersData }) {
  const users = usersData?.users ?? [];
  const summary = usersData?.summary ?? { totalUsers: 0, onlineNow: 0, sseStreams: 0 };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Registered Accounts</span>
            <Users size={15} color="#60a5fa" />
          </div>
          <div className="kpi-value">{summary.totalUsers}</div>
          <div className="kpi-sub">Admin, Operator &amp; Public Sign-Ups</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Active Connected Users</span>
            <Radio size={15} color="#10b981" />
          </div>
          <div className="kpi-value" style={{ color: '#10b981' }}>{summary.onlineNow}</div>
          <div className="kpi-sub">Seen within the last 60 seconds</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Live SSE Streams</span>
            <Radio size={15} color="#a78bfa" />
          </div>
          <div className="kpi-value">{summary.sseStreams}</div>
          <div className="kpi-sub">Open real-time dashboard sockets</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="card-title">
            <Users size={16} color="#60a5fa" />
            Connected &amp; Registered Users
          </div>
          <span className="pill pill-info">{summary.onlineNow} online / {summary.totalUsers} total</span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Status</th>
                <th>Logins</th>
                <th>Last Active</th>
                <th>Registered</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td style={{ fontWeight: 500 }}>{u.name}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{u.email}</td>
                  <td><StatusPill value={u.role} /></td>
                  <td>
                    <span className={`pill ${u.online ? 'pill-success' : 'pill-neutral'}`}>
                      {u.online ? 'Active Now' : 'Offline'}
                    </span>
                  </td>
                  <td>{u.loginCount}</td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {u.lastSeenAt ? new Date(u.lastSeenAt).toLocaleTimeString() : 'Never'}
                  </td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {new Date(u.createdAt).toLocaleTimeString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
