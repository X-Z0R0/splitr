// Web stub for @react-native-google-signin/google-signin: native sign-in
// is unavailable on web (googleAuth.js guards every call with
// Platform.OS !== 'web' and falls back to browser OAuth).
export const GoogleSignin = {
  configure() {},
  hasPreviousSignIn: async () => false,
  signInSilently: async () => null,
  hasPlayServices: async () => false,
  signIn: async () => { throw new Error('Native Google sign-in is not available on web.'); },
  signOut: async () => {},
};
export const statusCodes = {
  SIGN_IN_CANCELLED: 'SIGN_IN_CANCELLED',
  IN_PROGRESS: 'IN_PROGRESS',
  PLAY_SERVICES_NOT_AVAILABLE: 'PLAY_SERVICES_NOT_AVAILABLE',
};
