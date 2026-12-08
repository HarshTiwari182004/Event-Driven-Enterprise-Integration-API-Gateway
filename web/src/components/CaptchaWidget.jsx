import React, { useCallback, useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { fetchCaptcha } from '../api.js';

export function CaptchaWidget({ scope = 'public', captcha, onCaptchaLoaded, code, onCodeChange, refreshKey }) {
  const load = useCallback(async () => {
    try {
      const data = await fetchCaptcha(scope);
      onCaptchaLoaded(data);
      onCodeChange('');
    } catch {
      // handled by parent on submit
    }
  }, [scope, onCaptchaLoaded, onCodeChange]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 12 }}>Security CAPTCHA Code</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {captcha?.svg ? (
          <div
            style={{ lineHeight: 0, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-strong)' }}
            dangerouslySetInnerHTML={{ __html: captcha.svg }}
          />
        ) : (
          <div style={{ width: 180, height: 54, background: 'var(--bg-canvas)', borderRadius: 8 }} />
        )}
        <button type="button" className="btn btn-sm" onClick={load} title="Refresh CAPTCHA code">
          <RefreshCw size={13} /> Refresh
        </button>
      </div>
      <input
        className="input mono"
        style={{ width: '100%', letterSpacing: '0.18em', textTransform: 'uppercase' }}
        required
        minLength={4}
        maxLength={12}
        placeholder="Enter characters above"
        value={code}
        onChange={(e) => onCodeChange(e.target.value.toUpperCase())}
      />
    </div>
  );
}
