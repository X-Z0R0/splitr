export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || '';
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || '').replace(/\/+$/, '');
// Google Web OAuth client id (same value that is registered in Supabase for
// the Google provider). Enables native one-tap sign-in on Android/iOS builds.
export const GOOGLE_WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || '';

export const isConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && API_URL);
