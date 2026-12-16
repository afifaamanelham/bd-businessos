import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useCan, useMe } from '../auth.js';
import { Button, Field, Panel, Status, inputClass } from '../components/ui.js';
import { api } from '../lib/api.js';
import { forceSignOut } from '../lib/session.js';
import { money, when } from '../lib/format.js';
import { errorText, localName } from '../lib/text.js';

export function SummaryPage() {
  const { t, i18n } = useTranslation();
  const [date, setDate] = useState('');
  const query = useQuery({
    queryKey: ['summary', date],
    queryFn: () => api<{
      date: string;
      salesTotalPoisha: number;
      salesCount: number;
      itemsSold: number;
      grossProfitPoisha?: number;
      customerDuesPoisha: number;
      note: string;
      topProducts: Array<{ id: string; name: string; nameBn: string | null; quantity: number }>;
      lowStock: Array<{ id: string; productName: string; sku: string; quantityOnHand: number }>;
    }>(`/api/summary${date ? `?date=${date}` : ''}`),
  });
  const data = query.data;
  return (
    <div className="space-y-4">
      <div className="no-print flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t('summary.title')}</h1>
        <Button type="button" onClick={() => window.print()}>
          {t('summary.print')}
        </Button>
      </div>
      <input className={`${inputClass} no-print max-w-xs`} type="date" value={date} onChange={(event) => setDate(event.target.value)} />
      <Panel>
        <p>{t('summary.intro')}</p>
        {data ? (
          <dl className="mt-3 space-y-1">
            <div className="flex justify-between"><dt>{t('common.date')}</dt><dd>{data.date}</dd></div>
            <div className="flex justify-between"><dt>{t('dashboard.sales')}</dt><dd>{money(data.salesTotalPoisha, i18n.language)}</dd></div>
            <div className="flex justify-between"><dt>{t('dashboard.count')}</dt><dd>{data.salesCount}</dd></div>
            <div className="flex justify-between"><dt>{t('dashboard.items')}</dt><dd>{data.itemsSold}</dd></div>
            {data.grossProfitPoisha === undefined ? null : (
              <div className="flex justify-between"><dt>{t('dashboard.profit')}</dt><dd>{money(data.grossProfitPoisha, i18n.language)}</dd></div>
            )}
            <div className="flex justify-between"><dt>{t('dashboard.dues')}</dt><dd>{money(data.customerDuesPoisha, i18n.language)}</dd></div>
          </dl>
        ) : (
          <p>{t('common.loading')}</p>
        )}
        <p className="mt-3 text-sm text-slate-600">{t('summary.returnsNote')}</p>
        <h2 className="mt-4 font-semibold">{t('dashboard.top')}</h2>
        <ul>
          {(data?.topProducts ?? []).map((product) => (
            <li key={product.id}>
              {localName(i18n.language, product.name, product.nameBn)} · {product.quantity}
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const { me, refresh } = useMe();
  const canEdit = useCan('settings.manage');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const shop = me?.business;

  async function onPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPasswordError('');
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: form.get('currentPassword'),
          newPassword: form.get('newPassword'),
        }),
      });
      sessionStorage.setItem('bdbos_password_changed', '1');
      forceSignOut();
    } catch (err) {
      setPasswordError(errorText(err, t));
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    try {
      await api('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name: form.get('name'),
          address: String(form.get('address') ?? ''),
          phone: String(form.get('phone') ?? ''),
          city: String(form.get('city') ?? ''),
          blockNegativeStock: form.get('blockNegative') === 'on',
        }),
      });
      setMessage(t('settings.saved'));
      await refresh();
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  if (!shop) return <p>{t('common.loading')}</p>;
  return (
    <Panel title={t('settings.title')}>
      <form className="grid gap-3 md:grid-cols-2" onSubmit={(event) => void onSubmit(event)}>
        <Field label={t('settings.name')}>
          <input className={inputClass} name="name" defaultValue={shop.name} disabled={!canEdit} required />
        </Field>
        <Field label={t('settings.city')}>
          <input className={inputClass} name="city" defaultValue={shop.city ?? ''} disabled={!canEdit} />
        </Field>
        <Field label={t('settings.address')}>
          <input className={inputClass} name="address" defaultValue={shop.address ?? ''} disabled={!canEdit} />
        </Field>
        <Field label={t('settings.phone')}>
          <input className={inputClass} name="phone" defaultValue={shop.phone ?? ''} disabled={!canEdit} />
        </Field>
        <label className="flex items-center gap-2 text-sm md:col-span-2">
          <input name="blockNegative" type="checkbox" defaultChecked={shop.blockNegativeStock} disabled={!canEdit} />
          {t('settings.blockNegative')}
        </label>
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
        {message ? <p className="text-sm text-brand-800">{message}</p> : null}
        {canEdit ? <Button type="submit">{t('common.save')}</Button> : null}
      </form>
      {me?.readOnly ? null : (
      <form className="mt-6 grid gap-3 border-t pt-4" onSubmit={(event) => void onPassword(event)}>
        <h2 className="font-semibold">{t('settings.changePassword')}</h2>
        <p className="text-sm text-slate-600">{t('settings.passwordHint')}</p>
        <Field label={t('settings.currentPassword')}>
          <input className={inputClass} name="currentPassword" type="password" autoComplete="current-password" required />
        </Field>
        <Field label={t('settings.newPassword')}>
          <input className={inputClass} name="newPassword" type="password" autoComplete="new-password" minLength={8} maxLength={128} required />
        </Field>
        {passwordError ? <p className="text-sm text-red-700">{passwordError}</p> : null}
        <Button type="submit">{t('settings.changePassword')}</Button>
      </form>
      )}
    </Panel>
  );
}

export function AuditPage() {
  const { t, i18n } = useTranslation();
  const query = useQuery({
    queryKey: ['audit'],
    queryFn: () =>
      api<{ entries: Array<{ id: string; action: string; entityType: string; createdAt: string; user: { name: string } | null }> }>(
        '/api/audit',
      ),
  });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t('audit.title')}</h1>
      {query.isError ? (
        <Status
          state="error"
          error={errorText(query.error, t)}
          loading={t('common.loading')}
          empty={t('common.empty')}
          retry={t('common.retry')}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      <Panel>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-slate-500">
              <th>{t('audit.when')}</th>
              <th>{t('audit.who')}</th>
              <th>{t('audit.action')}</th>
              <th>{t('audit.what')}</th>
            </tr>
          </thead>
          <tbody>
            {(query.isError ? [] : (query.data?.entries ?? [])).map((entry) => (
              <tr key={entry.id} className="border-t">
                <td className="py-2">{when(entry.createdAt, i18n.language)}</td>
                <td>{entry.user?.name ?? ''}</td>
                <td>{entry.action}</td>
                <td>{entry.entityType}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}
