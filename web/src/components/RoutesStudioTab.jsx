import React, { useEffect, useState } from 'react';
import { Code2, Play, Plus, Save, ShieldCheck, ToggleLeft, ToggleRight } from 'lucide-react';
import { apiRequest } from '../api.js';

export function RoutesStudioTab({ routes, userRole, onRefreshRoutes, onNotify }) {
  const [selectedId, setSelectedId] = useState(routes[0]?.id || '');
  const [sampleJson, setSampleJson] = useState('');
  const [schemaJson, setSchemaJson] = useState('');
  const [mappingJson, setMappingJson] = useState('');
  const [previewResult, setPreviewResult] = useState(null);
  const [showNewModal, setShowNewModal] = useState(false);

  const [newRoute, setNewRoute] = useState({
    id: '',
    name: '',
    sourceSystem: 'custom-webhook',
    targetService: 'erp-service',
    targetUrl: 'local://erp',
    requireHmac: false,
    hmacSecret: '',
    maxRequests: 60,
    maxAttempts: 4,
    baseDelayMs: 250,
  });

  const isAdmin = userRole === 'admin';
  const canOperate = userRole === 'admin' || userRole === 'operator';
  const selectedRoute = routes.find((r) => r.id === selectedId) || routes[0];

  useEffect(() => {
    if (selectedRoute) {
      setSelectedId(selectedRoute.id);
      setSampleJson(JSON.stringify(selectedRoute.samplePayload ?? {}, null, 2));
      setSchemaJson(JSON.stringify(selectedRoute.schema ?? {}, null, 2));
      setMappingJson(JSON.stringify(selectedRoute.mapping ?? {}, null, 2));
      setPreviewResult(null);
    }
  }, [selectedRoute?.id]);

  const handlePreview = async () => {
    try {
      const payload = JSON.parse(sampleJson);
      const schema = JSON.parse(schemaJson);
      const mapping = JSON.parse(mappingJson);
      const res = await apiRequest('/api/v1/transform/preview', {
        method: 'POST',
        body: { payload, schema, mapping },
      });
      setPreviewResult(res);
    } catch (err) {
      onNotify(err.message, 'error');
    }
  };

  const handleSaveRules = async () => {
    if (!selectedRoute) return;
    try {
      const schema = JSON.parse(schemaJson);
      const mapping = JSON.parse(mappingJson);
      const samplePayload = JSON.parse(sampleJson);
      await apiRequest(`/api/v1/routes/${selectedRoute.id}`, {
        method: 'PATCH',
        body: { schema, mapping, samplePayload },
      });
      onNotify(`Saved schema & mapping rules for '${selectedRoute.id}'`, 'success');
      await onRefreshRoutes();
    } catch (err) {
      onNotify(err.message, 'error');
    }
  };

  const handleToggleEnabled = async (route) => {
    try {
      await apiRequest(`/api/v1/routes/${route.id}`, {
        method: 'PATCH',
        body: { enabled: !route.enabled },
      });
      onNotify(`Route '${route.id}' ${!route.enabled ? 'enabled' : 'disabled'}`, 'success');
      await onRefreshRoutes();
    } catch (err) {
      onNotify(err.message, 'error');
    }
  };

  const handleCreateRoute = async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/api/v1/routes', {
        method: 'POST',
        body: {
          id: newRoute.id,
          name: newRoute.name,
          sourceSystem: newRoute.sourceSystem,
          targetService: newRoute.targetService,
          targetUrl: newRoute.targetUrl,
          requireHmac: newRoute.requireHmac,
          hmacSecret: newRoute.hmacSecret || null,
          rateLimit: { windowMs: 60_000, maxRequests: Number(newRoute.maxRequests) },
          retryPolicy: {
            maxAttempts: Number(newRoute.maxAttempts),
            baseDelayMs: Number(newRoute.baseDelayMs),
            backoffFactor: 2,
            maxDelayMs: 10_000,
          },
          schema: { type: 'object', required: ['eventType'], properties: { eventType: { type: 'string' } } },
          mapping: { template: { event: '$eventType', correlationId: '$ctx.correlationId', receivedAt: { $now: true } } },
          samplePayload: { eventType: 'custom.ping', data: { ok: true } },
        },
      });
      onNotify(`Created route '${newRoute.id}'`, 'success');
      setShowNewModal(false);
      await onRefreshRoutes();
      setSelectedId(newRoute.id);
    } catch (err) {
      onNotify(err.message, 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card">
        <div className="card-header">
          <div className="card-title">Configured Integration Routes</div>
          <button
            className="btn btn-primary btn-sm"
            disabled={!isAdmin}
            onClick={() => setShowNewModal(true)}
            title={!isAdmin ? 'Admin role required to create routes' : 'Create integration route'}
          >
            <Plus size={14} /> New Route
          </button>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Route ID</th>
                <th>Name</th>
                <th>Target</th>
                <th>Security</th>
                <th>Retry Policy</th>
                <th>Rate Limit</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {routes.map((r) => (
                <tr
                  key={r.id}
                  className="clickable"
                  style={{ background: r.id === selectedRoute?.id ? 'var(--bg-elevated)' : undefined }}
                  onClick={() => setSelectedId(r.id)}
                >
                  <td className="mono" style={{ fontSize: 12 }}>{r.id}</td>
                  <td>{r.name}</td>
                  <td className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{r.targetUrl}</td>
                  <td>
                    {r.requireHmac ? (
                      <span className="pill pill-success"><ShieldCheck size={11} /> HMAC-SHA256</span>
                    ) : (
                      <span className="pill pill-neutral">Open</span>
                    )}
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {r.retryPolicy?.maxAttempts}x · {r.retryPolicy?.baseDelayMs}ms×{r.retryPolicy?.backoffFactor}
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {r.rateLimit?.maxRequests}/min
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button
                      className="btn btn-sm"
                      disabled={!isAdmin}
                      onClick={() => handleToggleEnabled(r)}
                    >
                      {r.enabled ? (
                        <>
                          <ToggleRight size={15} color="#10b981" /> Enabled
                        </>
                      ) : (
                        <>
                          <ToggleLeft size={15} color="#94a3b8" /> Disabled
                        </>
                      )}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {selectedRoute && (
        <div className="card">
          <div className="card-header">
            <div className="card-title">
              <Code2 size={16} color="#a78bfa" />
              Ajv Schema & JSON-to-JSON Mapping Studio: <span className="mono">{selectedRoute.id}</span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-sm" disabled={!canOperate} onClick={handlePreview}>
                <Play size={13} /> Validate & Transform Preview
              </button>
              <button
                className="btn btn-sm btn-primary"
                disabled={!isAdmin}
                onClick={handleSaveRules}
                title={!isAdmin ? 'Admin role required to save route changes' : 'Persist schema and mapping'}
              >
                <Save size={13} /> Save Rules
              </button>
            </div>
          </div>

          <div className="grid-equal">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Sample Ingress Payload (JSON)</div>
                <textarea className="textarea" rows={10} value={sampleJson} onChange={(e) => setSampleJson(e.target.value)} />
              </div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Ajv Runtime JSON Schema</div>
                <textarea className="textarea" rows={10} value={schemaJson} onChange={(e) => setSchemaJson(e.target.value)} />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Dynamic JSON Mapping Specification</div>
                <textarea className="textarea" rows={10} value={mappingJson} onChange={(e) => setMappingJson(e.target.value)} />
              </div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                  Live Transformation & Validation Output
                  {previewResult && (
                    <span className={`pill ${previewResult.schemaValid ? 'pill-success' : 'pill-danger'}`}>
                      {previewResult.schemaValid ? 'Schema Valid' : 'Schema Invalid'}
                    </span>
                  )}
                </div>
                <pre className="json-box" style={{ minHeight: 195 }}>
                  {previewResult
                    ? JSON.stringify(
                        previewResult.schemaValid ? previewResult.transformedPayload : previewResult.schemaErrors,
                        null,
                        2,
                      )
                    : '// Click "Validate & Transform Preview" to test Ajv validation + JSON mapping'}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {showNewModal && (
        <div className="drawer-backdrop" onClick={() => setShowNewModal(false)}>
          <form
            className="drawer-panel"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateRoute}
          >
            <div style={{ fontWeight: 700, fontSize: 16 }}>Create Integration Route</div>
            <label>
              <div style={{ fontSize: 12, marginBottom: 4 }}>Route ID (URL slug)</div>
              <input
                className="input mono"
                required
                style={{ width: '100%' }}
                placeholder="billing-invoice-paid"
                value={newRoute.id}
                onChange={(e) => setNewRoute({ ...newRoute, id: e.target.value })}
              />
            </label>
            <label>
              <div style={{ fontSize: 12, marginBottom: 4 }}>Display Name</div>
              <input
                className="input"
                required
                style={{ width: '100%' }}
                placeholder="Billing Invoice Paid → Ledger"
                value={newRoute.name}
                onChange={(e) => setNewRoute({ ...newRoute, name: e.target.value })}
              />
            </label>
            <div className="grid-equal">
              <label>
                <div style={{ fontSize: 12, marginBottom: 4 }}>Source System</div>
                <input
                  className="input"
                  style={{ width: '100%' }}
                  value={newRoute.sourceSystem}
                  onChange={(e) => setNewRoute({ ...newRoute, sourceSystem: e.target.value })}
                />
              </label>
              <label>
                <div style={{ fontSize: 12, marginBottom: 4 }}>Target Service</div>
                <input
                  className="input"
                  style={{ width: '100%' }}
                  value={newRoute.targetService}
                  onChange={(e) => setNewRoute({ ...newRoute, targetService: e.target.value })}
                />
              </label>
            </div>
            <label>
              <div style={{ fontSize: 12, marginBottom: 4 }}>Target URL (local://erp or http://...)</div>
              <input
                className="input mono"
                required
                style={{ width: '100%' }}
                value={newRoute.targetUrl}
                onChange={(e) => setNewRoute({ ...newRoute, targetUrl: e.target.value })}
              />
            </label>
            <div className="grid-equal">
              <label>
                <div style={{ fontSize: 12, marginBottom: 4 }}>Max Retry Attempts</div>
                <input
                  type="number"
                  className="input"
                  style={{ width: '100%' }}
                  value={newRoute.maxAttempts}
                  onChange={(e) => setNewRoute({ ...newRoute, maxAttempts: e.target.value })}
                />
              </label>
              <label>
                <div style={{ fontSize: 12, marginBottom: 4 }}>Rate Limit (req / min)</div>
                <input
                  type="number"
                  className="input"
                  style={{ width: '100%' }}
                  value={newRoute.maxRequests}
                  onChange={(e) => setNewRoute({ ...newRoute, maxRequests: e.target.value })}
                />
              </label>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={newRoute.requireHmac}
                onChange={(e) => setNewRoute({ ...newRoute, requireHmac: e.target.checked })}
              />
              Require HMAC-SHA256 Webhook Signature
            </label>
            {newRoute.requireHmac && (
              <label>
                <div style={{ fontSize: 12, marginBottom: 4 }}>HMAC Shared Secret</div>
                <input
                  className="input mono"
                  style={{ width: '100%' }}
                  placeholder="whsec_..."
                  value={newRoute.hmacSecret}
                  onChange={(e) => setNewRoute({ ...newRoute, hmacSecret: e.target.value })}
                />
              </label>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
              <button type="button" className="btn" onClick={() => setShowNewModal(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary">Create Route</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
