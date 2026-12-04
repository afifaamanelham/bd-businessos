import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useCan } from '../auth.js';
import { Button, Field, Panel, inputClass } from '../components/ui.js';
import { api } from '../lib/api.js';
import { money, when } from '../lib/format.js';
import { takaToPoisha } from '../lib/money.js';
import { errorText } from '../lib/text.js';

interface Customer {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  balancePoisha: number;
}
interface Detail {
  customer: Customer;
  ledger: Array<{ id: string; type: string; amountPoisha: number; createdAt: string; note: string | null }>;
}

export function CustomersPage() {
  const { t, i18n } = useTranslation();
  const canManage = useCan('customers.manage');
  const [dues, setDues] = useState(true);
  const [error, setError] = useState('');
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['customers', dues],
    queryFn: () => api<{ customers: Customer[] }>(`/api/customers${dues ? '?dues=1' : ''}`),
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    setError('');
    try {
      await api('/api/customers', {
        method: 'POST',
        body: JSON.stringify({
          name: form.get('name'),
          phone: String(form.get('phone') ?? '') || undefined,
          address: String(form.get('address') ?? '') || undefined,
        }),
      });
      formEl.reset();
      await queryClient.invalidateQueries({ queryKey: ['customers'] });
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t('customers.title')}</h1>
        <button type="button" className="text-sm text-blue-700 underline" onClick={() => setDues((value) => !value)}>
          {dues ? t('customers.all') : t('customers.duesOnly')}
        </button>
      </div>
      <Panel>
        <ul className="divide-y">
          {(query.data?.customers ?? []).map((customer) => (
            <li key={customer.id} className="flex items-center justify-between py-2">
              <Link className="text-blue-700 underline" to={`/customers/${customer.id}`}>
                {customer.name}
              </Link>
              <span>{money(customer.balancePoisha, i18n.language)}</span>
            </li>
          ))}
        </ul>
        {(query.data?.customers ?? []).length === 0 ? <p className="text-slate-500">{t('common.empty')}</p> : null}
      </Panel>
      {canManage ? (
        <Panel title={t('customers.new')}>
          <form className="grid gap-3 md:grid-cols-3" onSubmit={(event) => void onSubmit(event)}>
            <Field label={t('customers.name')}>
              <input className={inputClass} name="name" required />
            </Field>
            <Field label={t('customers.phone')}>
              <input className={inputClass} name="phone" />
            </Field>
            <Field label={t('customers.address')}>
              <input className={inputClass} name="address" />
            </Field>
            {error ? <p className="text-sm text-red-700 md:col-span-3">{error}</p> : null}
            <Button type="submit">{t('common.save')}</Button>
          </form>
        </Panel>
      ) : null}
    </div>
  );
}

export function CustomerDetailPage() {
  const { id = '' } = useParams();
  const { t, i18n } = useTranslation();
  const canPay = useCan('payments.receive');
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const query = useQuery({
    queryKey: ['customer', id],
    queryFn: () => api<Detail>(`/api/customers/${id}`),
  });
  const customer = query.data?.customer;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const amount = takaToPoisha(String(form.get('amount') ?? ''));
    if (amount === null) {
      setError(t('errors.VALIDATION'));
      return;
    }
    setError('');
    try {
      await api(`/api/customers/${id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amountPoisha: amount,
          method: form.get('method'),
          note: String(form.get('note') ?? '') || undefined,
        }),
      });
      formEl.reset();
      await queryClient.invalidateQueries({ queryKey: ['customer', id] });
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  if (!customer) return <p>{t('common.loading')}</p>;
  return (
    <div className="space-y-4">
      <Link className="text-sm text-blue-700 underline" to="/customers">
        {t('common.back')}
      </Link>
      <h1 className="text-2xl font-semibold">{customer.name}</h1>
      <p>
        {t('customers.due')}: {money(customer.balancePoisha, i18n.language)}
      </p>
      <p className="text-sm text-slate-600">{customer.phone}</p>
      <p className="text-sm text-slate-600">{customer.address}</p>
      {canPay && customer.balancePoisha > 0 ? (
        <Panel title={t('customers.receive')}>
          <form className="grid gap-3 md:grid-cols-3" onSubmit={(event) => void onSubmit(event)}>
            <Field label={t('customers.amount')}>
              <input className={inputClass} name="amount" required inputMode="decimal" />
            </Field>
            <Field label={t('pos.method')}>
              <select className={inputClass} name="method" defaultValue="CASH">
                {(['CASH', 'BKASH', 'NAGAD', 'CARD'] as const).map((method) => (
                  <option key={method} value={method}>
                    {t(`methods.${method}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('common.note')}>
              <input className={inputClass} name="note" />
            </Field>
            {error ? <p className="text-sm text-red-700 md:col-span-3">{error}</p> : null}
            <Button type="submit">{t('common.save')}</Button>
          </form>
        </Panel>
      ) : null}
      <Panel title={t('customers.history')}>
        <ul className="space-y-2 text-sm">
          {(query.data?.ledger ?? []).map((entry) => (
            <li key={entry.id} className="flex justify-between gap-3">
              <span>
                {t(`ledger.${entry.type}`, { defaultValue: entry.type })} · {when(entry.createdAt, i18n.language)}
              </span>
              <span>{money(entry.amountPoisha, i18n.language)}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
