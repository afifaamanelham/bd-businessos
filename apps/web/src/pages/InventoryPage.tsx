import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { STOCK_ADJUST_MAX_QUANTITY } from '@bd/shared';
import { useCan } from '../auth.js';
import { Button, Field, Panel, inputClass } from '../components/ui.js';
import { api } from '../lib/api.js';
import { num } from '../lib/format.js';
import { nextSaleKey } from '../lib/idempotency.js';
import {
  STOCK_QUERY_OPTIONS,
  inventoryErrorKey,
  refreshStockViews,
  validateStockForm,
  type StockAdjustForm,
  type StockAdjustType,
} from '../lib/stock.js';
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
  quantityOnHand: number;
  product: { name: string; nameBn: string | null };
}
interface AdjustResult {
  movementId: string;
  variantId: string;
  quantityOnHand: number;
  replayed: boolean;
}

const EMPTY_FORM: StockAdjustForm = {
  variantId: '',
  type: 'ADJUSTMENT',
  quantity: '',
  cost: '0',
  reason: '',
};

export function InventoryPage() {
  const { t, i18n } = useTranslation();
  const canAdjust = useCan('inventory.adjust');
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [form, setForm] = useState<StockAdjustForm>(EMPTY_FORM);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  // The button is disabled while saving, but a fast double click or Enter can
  // still reach the handler before React re-renders. This ref is the real guard.
  const inFlight = useRef(false);
  // One key per adjustment. A retry of the same details reuses it, so the
  // server never adds the same stock twice. Changed details get a new key.
  const keyRef = useRef<{ signature: string; key: string }>({ signature: '', key: '' });

  const low = useQuery({
    queryKey: ['low-stock'],
    queryFn: () => api<{ variants: LowRow[] }>('/api/inventory/low-stock'),
    ...STOCK_QUERY_OPTIONS,
  });
  const found = useQuery({
    queryKey: ['variant-search', q],
    queryFn: () => api<{ variants: VariantHit[] }>(`/api/variants?q=${encodeURIComponent(q)}`),
    enabled: q.trim().length > 0,
    ...STOCK_QUERY_OPTIONS,
  });
  const hits = found.data?.variants ?? [];
  const selected = hits.find((variant) => variant.id === form.variantId) ?? null;
  const comesIn = form.type !== 'ADJUSTMENT';

  function update<K extends keyof StockAdjustForm>(field: K, value: StockAdjustForm[K]) {
    setForm((current) => ({ ...current, [field]: value }));
    setError('');
  }

  function variantLabel(variant: VariantHit): string {
    return `${localName(i18n.language, variant.product.name, variant.product.nameBn)} · ${variant.size} / ${variant.colour}`;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setMessage('');
    const checked = validateStockForm(form);
    if (!checked.ok) {
      setError(t(`inventory.errors.${checked.error}`, { max: num(STOCK_ADJUST_MAX_QUANTITY, i18n.language) }));
      return;
    }
    const signature = JSON.stringify(checked.payload);
    keyRef.current = nextSaleKey(keyRef.current.signature, signature, keyRef.current.key, () =>
      crypto.randomUUID(),
    );
    const name = selected ? variantLabel(selected) : '';
    inFlight.current = true;
    setSaving(true);
    setError('');
    try {
      const result = await api<AdjustResult>('/api/inventory/adjustments', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: keyRef.current.key, ...checked.payload }),
      });
      const qty = num(result.quantityOnHand, i18n.language);
      setMessage(
        result.replayed
          ? t('inventory.alreadySaved', { name, qty })
          : t('inventory.savedDetail', { name, qty }),
      );
      // Done: the next adjustment, even with the same numbers, is a new one.
      keyRef.current = { signature: '', key: '' };
      setForm((current) => ({ ...current, quantity: '', reason: '' }));
      await refreshStockViews(queryClient);
    } catch (err) {
      // Keep the key. Pressing Save again sends the same key, so if the first
      // request did reach the server, the stock is not added a second time.
      const key = inventoryErrorKey(err);
      setError(key ? t(key) : errorText(err, t));
    } finally {
      inFlight.current = false;
      setSaving(false);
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
          <form className="grid gap-3 md:grid-cols-2" noValidate onSubmit={(event) => void onSubmit(event)}>
            <Field label={t('common.search')}>
              <input
                className={inputClass}
                value={q}
                placeholder={t('inventory.searchHelp')}
                onChange={(event) => setQ(event.target.value)}
              />
            </Field>
            <Field label={t('products.variants')}>
              <select
                className={inputClass}
                name="variantId"
                value={form.variantId}
                disabled={saving}
                onChange={(event) => update('variantId', event.target.value)}
              >
                <option value="">{t('inventory.chooseVariant')}</option>
                {hits.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {variantLabel(variant)} · {variant.sku}
                  </option>
                ))}
              </select>
            </Field>
            {selected ? (
              <dl
                className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-slate-50 p-3 text-sm md:col-span-2 md:grid-cols-4"
                aria-label={t('inventory.selected')}
              >
                <div>
                  <dt className="text-slate-500">{t('inventory.product')}</dt>
                  <dd>{localName(i18n.language, selected.product.name, selected.product.nameBn)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">{t('inventory.variant')}</dt>
                  <dd>
                    {selected.size} / {selected.colour}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">{t('products.sku')}</dt>
                  <dd>{selected.sku}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">{t('inventory.currentStock')}</dt>
                  <dd data-testid="current-stock" className="font-semibold">
                    {num(selected.quantityOnHand, i18n.language)}
                  </dd>
                </div>
              </dl>
            ) : null}
            <Field label={t('inventory.type')}>
              <select
                className={inputClass}
                name="type"
                value={form.type}
                disabled={saving}
                onChange={(event) => update('type', event.target.value as StockAdjustType)}
              >
                <option value="OPENING">{t('inventory.opening')}</option>
                <option value="PURCHASE_IN">{t('inventory.purchase')}</option>
                <option value="ADJUSTMENT">{t('inventory.adjustment')}</option>
              </select>
            </Field>
            <Field label={t('common.quantity')}>
              <input
                className={inputClass}
                name="quantity"
                type="number"
                step={1}
                min={comesIn ? 1 : -STOCK_ADJUST_MAX_QUANTITY}
                max={STOCK_ADJUST_MAX_QUANTITY}
                value={form.quantity}
                disabled={saving}
                onChange={(event) => update('quantity', event.target.value)}
              />
            </Field>
            {comesIn ? (
              <Field label={t('inventory.cost')}>
                <input
                  className={inputClass}
                  name="cost"
                  inputMode="decimal"
                  value={form.cost}
                  disabled={saving}
                  onChange={(event) => update('cost', event.target.value)}
                />
              </Field>
            ) : null}
            <Field label={t('common.reason')}>
              <input
                className={inputClass}
                name="reason"
                value={form.reason}
                disabled={saving}
                onChange={(event) => update('reason', event.target.value)}
              />
            </Field>
            <p className="text-sm text-slate-500 md:col-span-2">
              {comesIn ? t('inventory.quantityHelpIn') : t('inventory.quantityHelp')}
            </p>
            {error ? (
              <p role="alert" className="text-sm text-red-700 md:col-span-2">
                {error}
              </p>
            ) : null}
            {message ? (
              <p role="status" className="text-sm text-brand-800 md:col-span-2">
                {message}
              </p>
            ) : null}
            <Button type="submit" disabled={saving} aria-busy={saving}>
              {saving ? t('inventory.saving') : t('common.save')}
            </Button>
          </form>
        </Panel>
      ) : null}
    </div>
  );
}
