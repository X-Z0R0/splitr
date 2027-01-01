import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  API_URL as ENV_API_URL,
  GOOGLE_WEB_CLIENT_ID as ENV_GOOGLE_WEB_CLIENT_ID,
  SUPABASE_ANON_KEY as ENV_SUPABASE_ANON_KEY,
  SUPABASE_URL as ENV_SUPABASE_URL,
} from '../config';

const KEY = 'splitr:cloud-config:v1';

let runtimeConfig = {
  supabaseUrl: ENV_SUPABASE_URL,
  supabaseAnonKey: ENV_SUPABASE_ANON_KEY,
  apiUrl: ENV_API_URL,
  googleWebClientId: ENV_GOOGLE_WEB_CLIENT_ID,
};

const listeners = new Set();

function normalizeUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function buildConfig(overrides = {}) {
  const supabaseUrl = normalizeUrl(overrides.supabaseUrl ?? ENV_SUPABASE_URL);
  const supabaseAnonKey = String(overrides.supabaseAnonKey ?? ENV_SUPABASE_ANON_KEY).trim();
  const apiUrl = normalizeUrl(overrides.apiUrl ?? ENV_API_URL);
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
        apiUrl: saved.apiUrl || ENV_API_URL,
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
