// The session cookie is only sent when the page and the API use the same host name,
// so the addresses follow the page unless configured
export const API_URL = import.meta.env.VITE_API_URL || `${location.protocol}//${location.hostname}:3001`;
export const WS_URL =
  import.meta.env.VITE_WS_URL || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname}:1234`;

export const SIGNED_OUT_EVENT = 'signed-out';

export async function apiFetch(path, { body, ...options } = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    credentials: 'include',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (response.status === 401 && path !== '/api/auth/login') window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  return response;
}

export async function apiJson(path, options) {
  const response = await apiFetch(path, options);
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.error || 'The request failed');
  return data;
}
