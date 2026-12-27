import { createContext, useContext } from 'react';

export const AuthContext = createContext({ user: null, profile: null });
export const useAuth = () => useContext(AuthContext);
