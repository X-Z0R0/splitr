import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Hotspot/local-mode session.
 *
 * When the phone connects to a host running the backend with
 * SPLITR_MODE=local, there is no Supabase: the host mints a token via
 * POST /api/auth/local-register. This module persists that token plus the
 * host's LAN URL so the app can run fully offline on the hotspot.
 *
 * Shape: { hostUrl, token, user: { id, email, user_metadata } }
 */
const KEY = 'splitr:local-session:v1';

export function normalizeHostUrl(url) {
  let value = String(url || '').trim().replace(/\/+$/, '');
  if (value && !/^https?:\/\//i.test(value)) value = `http://${value}`;
  return value;
}

export async function getLocalSession() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.token || !parsed.hostUrl || !parsed.user?.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function setLocalSession(session) {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(session));
  } catch {}
}

export async function clearLocalSession() {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {}
}
