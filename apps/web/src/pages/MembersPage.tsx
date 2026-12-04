import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useCan } from '../auth.js';
import { Button, Field, Panel, Status, inputClass } from '../components/ui.js';
import { api } from '../lib/api.js';
import { errorText } from '../lib/text.js';

interface Member {
  id: string;
  name: string;
  phone: string;
  role: 'OWNER' | 'MANAGER' | 'STAFF' | 'ACCOUNTANT';
  active: boolean;
}

export function MembersPage() {
  const { t } = useTranslation();
  const canManage = useCan('members.manage');
  const canReset = useCan('members.resetPassword');
  const queryClient = useQueryClient();
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const query = useQuery({
    queryKey: ['members'],
    queryFn: () => api<{ members: Member[] }>('/api/members'),
  });

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    setError('');
    try {
      const result = await api<{ created: boolean; temporaryPassword: string | null }>('/api/members', {
        method: 'POST',
        body: JSON.stringify({
          name: form.get('name'),
          phone: form.get('phone'),
          role: form.get('role'),
        }),
      });
      setSecret(
        result.created && result.temporaryPassword
          ? `${t('members.temp')}: ${result.temporaryPassword}`
          : t('members.existing'),
      );
      formEl.reset();
      await queryClient.invalidateQueries({ queryKey: ['members'] });
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t('members.title')}</h1>
      {secret ? <p className="rounded-lg bg-amber-50 p-3 text-sm">{secret}</p> : null}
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
          <ul className="divide-y">
          {(query.isError ? [] : (query.data?.members ?? [])).map((member) => (
            <li key={member.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span>
                {member.name} · {member.phone}
                <span className="block text-sm text-slate-500">
                  {t(`roles.${member.role}`)} · {member.active ? t('common.active') : t('common.archived')}
                </span>
              </span>
              <span className="flex gap-2">
                {canManage ? (
                  <Button
                    type="button"
                    tone="ghost"
                    onClick={() => {
                      void api(`/api/members/${member.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ active: !member.active }),
                      }).then(() => queryClient.invalidateQueries({ queryKey: ['members'] }));
                    }}
                  >
                    {member.active ? t('members.deactivate') : t('members.activate')}
                  </Button>
                ) : null}
                {canReset ? (
                  <Button
                    type="button"
                    tone="ghost"
                    onClick={() => {
                      void api<{ resetUrl: string }>(`/api/members/${member.id}/reset-password`, {
                        method: 'POST',
                      }).then((result) => setSecret(`${t('members.resetLink')}: ${result.resetUrl}`));
                    }}
                  >
                    {t('members.reset')}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
      {canManage ? (
        <Panel title={t('members.add')}>
          <form className="grid gap-3 md:grid-cols-3" onSubmit={(event) => void add(event)}>
            <Field label={t('auth.name')}>
              <input className={inputClass} name="name" required />
            </Field>
            <Field label={t('auth.phone')}>
              <input className={inputClass} name="phone" required />
            </Field>
            <Field label={t('members.role')}>
              <select className={inputClass} name="role" defaultValue="STAFF">
                {(['STAFF', 'MANAGER', 'ACCOUNTANT', 'OWNER'] as const).map((role) => (
                  <option key={role} value={role}>
                    {t(`roles.${role}`)}
                  </option>
                ))}
              </select>
            </Field>
            {error ? <p className="text-sm text-red-700 md:col-span-3">{error}</p> : null}
            <Button type="submit">{t('common.save')}</Button>
          </form>
        </Panel>
      ) : null}
    </div>
  );
}
