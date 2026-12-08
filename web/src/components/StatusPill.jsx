import React from 'react';

const STATUS_STYLE_MAP = {
  delivered: 'pill-success',
  healthy: 'pill-success',
  info: 'pill-info',
  queued: 'pill-info',
  processing: 'pill-purple',
  retrying: 'pill-warning',
  flaky: 'pill-warning',
  warn: 'pill-warning',
  dlq: 'pill-danger',
  down: 'pill-danger',
  error: 'pill-danger',
  failed: 'pill-danger',
  resolved: 'pill-neutral',
  admin: 'pill-purple',
  operator: 'pill-info',
  viewer: 'pill-neutral',
};

export function StatusPill({ value }) {
  const normalized = String(value ?? '').toLowerCase();
  const cls = STATUS_STYLE_MAP[normalized] || 'pill-neutral';
  return <span className={`pill ${cls}`}>{value}</span>;
}
