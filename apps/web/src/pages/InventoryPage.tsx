import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useCan } from '../auth.js';
import { Button, Field, Panel, inputClass } from '../components/ui.js';
import { api } from '../lib/api.js';
import { num } from '../lib/format.js';
import { takaToPoisha } from '../lib/money.js';
import { errorText, localName } from '../lib/text.js';

interface LowRow {
  id: string;
  sku: string;
  size: string;
  colour: string;
  quantityOnHand: number;
  reorderLevel: number;
  productName: string;
  productNameBn: string | null;
}
interface VariantHit {
  id: string;
  sku: string;
  size: string;
  colour: string;
  product: { name: string; nameBn: string | null };
}

export function InventoryPage() {
  const { t, i18n } = useTranslation();
  const canAdjust = useCan('inventory.adjust');
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const low = useQuery({
    queryKey: ['low-stock'],
    queryFn: () => api<{ variants: LowRow[] }>('/api/inventory/low-stock'),
  });
  const found = useQuery({
    queryKey: ['variant-search', q],
    queryFn: () => api<{ variants: VariantHit[] }>(`/api/variants?q=${encodeURIComponent(q)}`),
    enabled: q.trim().length > 0,
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const type = String(form.get('type'));
    const quantity = Number(form.get('quantity'));
    const cost = takaToPoisha(String(form.get('cost') ?? '0'));
    setError('');
    setMessage('');
    try {
      await api('/api/inventory/adjustments', {
        method: 'POST',
        body: JSON.stringify({
          variantId: form.get('variantId'),
          type,
          quantity,
          unitCostPoisha: type === 'ADJUSTMENT' ? undefined : cost ?? undefined,
          reason: form.get('reason'),
        }),
      });
      setMessage(t('inventory.saved'));
      await queryClient.invalidateQueries({ queryKey: ['low-stock'] });
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t('inventory.title')}</h1>
      <Panel title={t('inventory.low')}>
        {(low.data?.variants ?? []).length === 0 ? <p className="text-slate-500">{t('common.empty')}</p> : null}
        <ul className="space-y-2">
          {(low.data?.variants ?? []).map((row) => (
            <li key={row.id} className="flex justify-between gap-3">
              <span>
                {localName(i18n.language, row.productName, row.productNameBn)} · {row.size}/{row.colour}
              </span>
              <span>
                {num(row.quantityOnHand, i18n.language)} / {num(row.reorderLevel, i18n.language)}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
      {canAdjust ? (
        <Panel title={t('inventory.adjust')}>
          <form className="grid gap-3 md:grid-cols-2" onSubmit={(event) => void onSubmit(event)}>
            <Field label={t('common.search')}>
              <input className={inputClass} value={q} onChange={(event) => setQ(event.target.value)} />
            </Field>
            <Field label={t('products.variants')}>
              <select className={inputClass} name="variantId" required>
                {(found.data?.variants ?? []).map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {localName(i18n.language, variant.product.name, variant.product.nameBn)} {variant.size} {variant.colour}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('inventory.type')}>
              <select className={inputClass} name="type" defaultValue="ADJUSTMENT">
                <option value="OPENING">{t('inventory.opening')}</option>
                <option value="PURCHASE_IN">{t('inventory.purchase')}</option>
                <option value="ADJUSTMENT">{t('inventory.adjustment')}</option>
              </select>
            </Field>
            <Field label={t('common.quantity')}>
              <input className={inputClass} name="quantity" type="number" required />
            </Field>
            <Field label={t('inventory.cost')}>
              <input className={inputClass} name="cost" inputMode="decimal" defaultValue="0" />
            </Field>
            <Field label={t('common.reason')}>
              <input className={inputClass} name="reason" required minLength={3} />
            </Field>
            <p className="text-sm text-slate-500 md:col-span-2">{t('inventory.quantityHelp')}</p>
            {error ? <p className="text-sm text-red-700">{error}</p> : null}
            {message ? <p className="text-sm text-brand-800">{message}</p> : null}
            <Button type="submit">{t('common.save')}</Button>
          </form>
        </Panel>
      ) : null}
    </div>
  );
}
