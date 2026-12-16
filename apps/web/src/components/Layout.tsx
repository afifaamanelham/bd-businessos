import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router-dom';
import { useMe } from '../auth.js';
import { Toaster } from './toast.js';
import { api, signOut } from '../lib/api.js';
import { errorText } from '../lib/text.js';

const links = [
  { to: '/', key: 'nav.dashboard', permission: 'dashboard.view' },
  { to: '/pos', key: 'nav.pos', permission: 'sales.create' },
  { to: '/products', key: 'nav.products', permission: 'products.view' },
  { to: '/inventory', key: 'nav.inventory', permission: 'inventory.view' },
  { to: '/sales', key: 'nav.sales', permission: 'sales.view' },
  { to: '/customers', key: 'nav.customers', permission: 'customers.view' },
  { to: '/members', key: 'nav.members', permission: 'members.view' },
  { to: '/summary', key: 'nav.summary', permission: 'reports.view' },
  { to: '/audit', key: 'nav.audit', permission: 'audit.view' },
  { to: '/settings', key: 'nav.settings', permission: 'dashboard.view' },
] as const;

export function Layout() {
  const { t, i18n } = useTranslation();
  const { me, refresh } = useMe();
  const queryClient = useQueryClient();
  const [more, setMore] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const allowed = links.filter((link) => me?.permissions.includes(link.permission));
  const bottom = allowed.filter((link) =>
    ['/', '/pos', '/products', '/customers'].includes(link.to),
  );

  async function switchLanguage() {
    const next = i18n.language.startsWith('en') ? 'bn' : 'en';
    localStorage.setItem('bdbos_locale', next);
    document.documentElement.lang = next;
    await i18n.changeLanguage(next);
    if (me && !me.readOnly) {
      await api('/api/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({ preferredLocale: next }),
      });
    }
  }

  async function switchShop(businessId: string) {
    await api('/api/auth/session/business', {
      method: 'POST',
      body: JSON.stringify({ businessId }),
    });
    await queryClient.invalidateQueries();
    await refresh();
  }

  return (
    <div className="min-h-screen md:grid md:grid-cols-[240px_1fr]">
      <aside className="no-print hidden bg-sea-900 text-white md:block">
        <div className="px-4 py-5 text-lg font-semibold">{t('app.name')}</div>
        <nav className="flex flex-col gap-1 px-2">
          {allowed.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.to === '/'}
              className={({ isActive }) =>
                `rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-brand-700' : 'hover:bg-white/10'}`
              }
            >
              {t(link.key)}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="min-w-0">
        <header className="no-print flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{me?.business?.name}</p>
            {me && me.businesses.length > 1 ? (
              <select
                className="mt-1 max-w-full rounded border border-slate-300 px-2 py-1 text-sm"
                value={me.business?.id ?? ''}
                aria-label={t('nav.more')}
                onChange={(event) => void switchShop(event.target.value)}
              >
                {me.businesses.map((shop) => (
                  <option key={shop.id} value={shop.id}>
                    {shop.name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded-lg border border-slate-300 px-3 py-1 text-sm font-semibold"
              onClick={() => void switchLanguage()}
            >
              {i18n.language.startsWith('en') ? 'বাংলা' : 'English'}
            </button>
            <button
              type="button"
              className="text-sm text-slate-600 underline disabled:opacity-50"
              disabled={leaving}
              onClick={() => {
                if (leaving) return;
                setLeaving(true);
                setLogoutError('');
                void signOut().catch((error: unknown) => {
                  setLogoutError(errorText(error, t));
                  setLeaving(false);
                });
              }}
            >
              {t('nav.logout')}
            </button>
          </div>
        </header>
        {logoutError ? <p className="bg-red-50 px-4 py-2 text-sm text-red-700">{logoutError}</p> : null}
        {me?.readOnly ? (
          <p className="bg-amber-50 px-4 py-2 text-sm text-amber-950">{t('app.demoReadOnly')}</p>
        ) : null}
        <main className="px-4 py-4 pb-24 md:pb-6">
          <Outlet />
        </main>
        <Toaster />
      </div>
      <nav className="no-print fixed inset-x-0 bottom-0 grid grid-cols-5 border-t border-slate-200 bg-white md:hidden">
        {bottom.map((link) => (
          <NavLink
            key={link.to}
            to={link.to}
            end={link.to === '/'}
            className={({ isActive }) =>
              `px-1 py-3 text-center text-xs ${isActive ? 'font-semibold text-brand-700' : 'text-slate-600'}`
            }
          >
            {t(link.key)}
          </NavLink>
        ))}
        <button type="button" className="px-1 py-3 text-xs text-slate-600" onClick={() => setMore(true)}>
          {t('nav.more')}
        </button>
      </nav>
      {more ? (
        <div className="no-print fixed inset-0 z-20 bg-black/40 md:hidden" onClick={() => setMore(false)}>
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl bg-white p-4" onClick={(event) => event.stopPropagation()}>
            {allowed.map((link) => (
              <NavLink key={link.to} to={link.to} className="block py-2" onClick={() => setMore(false)}>
                {t(link.key)}
              </NavLink>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
