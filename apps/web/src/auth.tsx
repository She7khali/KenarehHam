import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, type ReactNode } from 'react';
import { setAppVersion } from './diagnostics';
import { api, ApiError, type PublicConfig, type User } from './api';
import { forgetAllDeviceKeys } from './e2ee/keystore';
import { clearMessageCache } from './chat/useMessages';

interface AuthState {
  user: User | null;
  loading: boolean;
  config: PublicConfig | undefined;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ['public-config'], queryFn: () => api.get<PublicConfig>('/api/public-config'), staleTime: 30_000 });
  const me = useQuery({
    queryKey: ['me'],
    retry: false,
    queryFn: async () => {
      try {
        return (await api.get<{ user: User }>('/api/auth/me')).user;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
  });

  if (config.data?.version) setAppVersion(config.data.version); // problem reports say which version they come from
  const value: AuthState = {
    user: me.data ?? null,
    loading: me.isLoading || config.isLoading,
    config: config.data,
    refresh: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['me'] }), qc.invalidateQueries({ queryKey: ['public-config'] })]);
    },
    logout: async () => {
      await api.post('/api/auth/logout');
      await forgetAllDeviceKeys(); // end-to-end keys do not stay behind on this device
      clearMessageCache();
      // Drop everything that belonged to the signed-in user, but keep the observed queries alive:
      // clearing the whole cache would leave `me` holding stale data and bounce /login back to /.
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' && q.queryKey[0] !== 'public-config' });
      qc.setQueryData(['me'], null);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}

export const isAdmin = (u: User | null) => u?.role === 'admin' || u?.role === 'owner';
