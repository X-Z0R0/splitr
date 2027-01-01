import { getCloudConfig } from '../lib/cloudConfig';
import { getSupabase } from '../lib/supabase';
import { getLocalSession } from '../lib/localSession';

/**
 * Resolve the active API base URL + access token.
 * Local (hotspot) session wins when present; otherwise the Supabase
 * session + configured API URL are used.
 */
export async function resolveApiAuth() {
  const local = await getLocalSession().catch(() => null);
  if (local?.token) {
    return { baseUrl: local.hostUrl, token: local.token, isLocal: true };
  }
  const { apiUrl } = getCloudConfig();
  const client = getSupabase();
  if (client) {
    const { data } = await client.auth.getSession();
    const token = data?.session?.access_token;
    if (token) return { baseUrl: apiUrl, token, isLocal: false };
  }
  return { baseUrl: apiUrl, token: null, isLocal: false };
}

export async function api(path, { method = 'GET', body } = {}) {
  const { baseUrl, token } = await resolveApiAuth();
  if (!token) throw new Error('Please sign in again.');
  if (!baseUrl) throw new Error('No API host configured. Configure Cloud Settings or connect to a hotspot host.');

  const response = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (response.status === 204) return null;
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    // ignore empty / non-JSON responses
  }
  if (!response.ok) {
    throw new Error(payload.error || `Request failed (${response.status})`);
  }
  return payload;
}

export const apiGet = (path) => api(path);
export const apiPost = (path, body) => api(path, { method: 'POST', body });
export const apiPatch = (path, body) => api(path, { method: 'PATCH', body });
export const apiDelete = (path) => api(path, { method: 'DELETE' });
