import { createContext, useContext } from 'react';
import type { AuthContextType } from './AuthContext';

// The context object lives in its own module, separate from the AuthProvider component.
// React Fast Refresh treats AuthContext.tsx as a refresh boundary (it exports a component),
// so a hot update there re-executes the module. If this object were declared in that file, the
// update would create a new context object while already-loaded consumers (e.g. the lazy-loaded
// Auth screen) kept the old one, making useContext return undefined and throwing
// "useAuth must be used within an AuthProvider" in development.
export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
