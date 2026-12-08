const TOKEN_STORAGE_KEY = 'gatewayshield_jwt_token';

export function getStoredToken() {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export async function apiRequest(path, { method = 'GET', body, token = getStoredToken() } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.details = data.details;
    err.payload = data;
    throw err;
  }
  return data;
}

export async function demoLogin(role = 'admin') {
  const data = await apiRequest('/api/v1/auth/demo', {
    method: 'POST',
    body: { role },
    token: null,
  });
  setStoredToken(data.token);
  return data;
}

export async function passwordLogin(email, password) {
  const data = await apiRequest('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password },
    token: null,
  });
  setStoredToken(data.token);
  return data;
}

export async function fetchCaptcha(scope = 'public') {
  return apiRequest(`/api/v1/auth/captcha?scope=${encodeURIComponent(scope)}`, { token: null });
}

export async function registerUser({ name, email, password, captchaId, captchaCode }) {
  const data = await apiRequest('/api/v1/auth/register', {
    method: 'POST',
    body: { name, email, password, captchaId, captchaCode },
    token: null,
  });
  setStoredToken(data.token);
  return data;
}

export async function adminCaptchaLogin({ email, password, captchaId, captchaCode }) {
  const data = await apiRequest('/api/v1/auth/admin/login', {
    method: 'POST',
    body: { email, password, captchaId, captchaCode },
    token: null,
  });
  setStoredToken(data.token);
  return data;
}
