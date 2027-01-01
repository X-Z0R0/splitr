import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  API_URL as ENV_API_URL,
  GOOGLE_WEB_CLIENT_ID as ENV_GOOGLE_WEB_CLIENT_ID,
  SUPABASE_ANON_KEY as ENV_SUPABASE_ANON_KEY,
  SUPABASE_URL as ENV_SUPABASE_URL,
} from '../config';

const KEY = 'splitr:cloud-config:v1';

// On web, when no API URL was baked in at build time, default to the
// page's own origin — the LAN test setup serves the web build from the
// backend itself (backend serves mobile/dist), so API = same origin.
// A saved/entered config in Cloud Settings always wins over this.
function defaultApiUrl() {
  if (ENV_API_URL) return ENV_API_URL;
  try {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin;
    }
  } catch {}
  return '';
}

let runtimeConfig = {
  supabaseUrl: ENV_SUPABASE_URL,
  supabaseAnonKey: ENV_SUPABASE_ANON_KEY,
  apiUrl: defaultApiUrl(),
  googleWebClientId: ENV_GOOGLE_WEB_CLIENT_ID,
};

const listeners = new Set();

function normalizeUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function buildConfig(overrides = {}) {
  const supabaseUrl = normalizeUrl(overrides.supabaseUrl ?? ENV_SUPABASE_URL);
  const supabaseAnonKey = String(overrides.supabaseAnonKey ?? ENV_SUPABASE_ANON_KEY).trim();
  const apiUrl = normalizeUrl(overrides.apiUrl ?? defaultApiUrl());
  const googleWebClientId = String(overrides.googleWebClientId ?? ENV_GOOGLE_WEB_CLIENT_ID).trim();
  return {
    supabaseUrl,
    supabaseAnonKey,
    apiUrl,
    googleWebClientId,
  };
}

export function getCloudConfig() {
  return runtimeConfig;
}

export function isCloudConfigured(cfg = runtimeConfig) {
  return Boolean(cfg?.supabaseUrl && cfg?.supabaseAnonKey && cfg?.apiUrl);
}

export function subscribeCloudConfig(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of [...listeners]) {
    try { fn(runtimeConfig); } catch {}
  }
}

export async function loadCloudConfig() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      runtimeConfig = buildConfig({
        supabaseUrl: saved.supabaseUrl || ENV_SUPABASE_URL,
        supabaseAnonKey: saved.supabaseAnonKey || ENV_SUPABASE_ANON_KEY,
        apiUrl: saved.apiUrl || defaultApiUrl(),
        googleWebClientId: saved.googleWebClientId || ENV_GOOGLE_WEB_CLIENT_ID,
      });
    } else {
      runtimeConfig = buildConfig();
    }
  } catch {
    runtimeConfig = buildConfig();
  }
  emit();
  return runtimeConfig;
}

export async function saveCloudConfig({ supabaseUrl, supabaseAnonKey, apiUrl, googleWebClientId }) {
  const next = buildConfig({ supabaseUrl, supabaseAnonKey, apiUrl, googleWebClientId });
  await AsyncStorage.setItem(KEY, JSON.stringify(next));
  runtimeConfig = next;
  emit();
  return runtimeConfig;
}

export async function clearCloudConfig() {
  await AsyncStorage.removeItem(KEY).catch(() => {});
  runtimeConfig = buildConfig();
  emit();
  return runtimeConfig;
}
