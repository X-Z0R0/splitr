import { createClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { getCloudConfig, subscribeCloudConfig } from './cloudConfig';

// SecureStore does not work on the web (no native module); fall back to
// localStorage so the app can run in a browser during development.
const storage = Platform.OS === 'web'
  ? {
      getItem: async (key) => (typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null),
      setItem: async (key, value) => {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
      },
      removeItem: async (key) => {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
      },
    }
  : {
      getItem: (key) => SecureStore.getItemAsync(key),
      setItem: (key, value) => SecureStore.setItemAsync(key, value),
      removeItem: (key) => SecureStore.deleteItemAsync(key),
    };

let activeKey = '';
export let supabase = null;

function rebuildClient(cfg = getCloudConfig()) {
  const url = cfg?.supabaseUrl || '';
  const anonKey = cfg?.supabaseAnonKey || '';
  const nextKey = url && anonKey ? `${url}::${anonKey}` : '';
  if (nextKey === activeKey) return supabase;
  activeKey = nextKey;
  supabase = url && anonKey
    ? createClient(url, anonKey, {
      auth: {
        storage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
        flowType: 'pkce',
      },
    })
    : null;
  return supabase;
}

rebuildClient();
subscribeCloudConfig((cfg) => {
  rebuildClient(cfg);
});

export function getSupabase() {
  return rebuildClient();
}
