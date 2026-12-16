import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from './lib/api.js';
import { allowSignIn, isSignedOut, subscribeSignedOut } from './lib/session.js';

export interface Me {
  user: { id: string; name: string; phone: string; preferredLocale: 'bn' | 'en' };
  business: {
    id: string;
    name: string;
    role: 'OWNER' | 'MANAGER' | 'STAFF' | 'ACCOUNTANT';
    city: string | null;
    address: string | null;
    phone: string | null;
    blockNegativeStock: boolean;
  } | null;
  businesses: Array<{ id: string; name: string; role: string; city: string | null }>;
  permissions: string[];
  readOnly?: boolean;
}

const MeContext = createContext<{ me: Me | null; loading: boolean; refresh: () => Promise<void> }>({
  me: null,
  loading: true,
  refresh: async () => undefined,
});

export function MeProvider({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [signedOut, setSignedOut] = useState(isSignedOut);
  useEffect(() => subscribeSignedOut(() => setSignedOut(isSignedOut())), []);
  const query = useQuery({
    queryKey: ['me'],
    retry: false,
    queryFn: async () => {
      if (isSignedOut()) return null;
      try {
        return await api<Me>('/api/auth/me');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
  });

  // Apply the saved profile language when the profile arrives.
  // Leave i18n out of the dependency list. The Settings language button updates
  // i18n itself; running this again would put the old profile language back
  // and the form would not switch until a reload.
  useEffect(() => {
    if (query.data?.readOnly) return;
    const locale = query.data?.user.preferredLocale;
    if (!isSignedOut() && locale && i18n.language !== locale) {
      void i18n.changeLanguage(locale);
      localStorage.setItem('bdbos_locale', locale);
      document.documentElement.lang = locale;
    }
  }, [query.data]);

  const me = signedOut ? null : (query.data ?? null);

  return (
    <MeContext.Provider
      value={{
        me,
        loading: signedOut ? false : query.isLoading,
        refresh: async () => {
          allowSignIn();
          setSignedOut(false);
          await queryClient.invalidateQueries({ queryKey: ['me'] });
        },
      }}
    >
      {children}
    </MeContext.Provider>
  );
}

export function useMe() {
  return useContext(MeContext);
}

export function useCan(permission: string): boolean {
  return useMe().me?.permissions.includes(permission) ?? false;
}
