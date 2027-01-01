import { createClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config';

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

export const supabase = SUPABASE_URL && SUPABASE_ANON_KEY
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      storage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      flowType: 'pkce',
    },
  })
  : null;
