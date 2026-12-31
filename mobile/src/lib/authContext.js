import { createContext, useContext } from 'react';

export const AuthContext = createContext({
  user: null,
  profile: null,
  localSession: null,
  loginLocal: async () => {},
  logout: async () => {},
  enterOffline: () => {},
  exitOffline: () => {},
});
export const useAuth = () => useContext(AuthContext);
