import { useQuery, useQueryClient } from '@tanstack/react-query';
import { computeCart } from '@bd/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { toast } from '../components/toast.js';
import { Button, Field, Panel, inputClass } from '../components/ui.js';
import { api } from '../lib/api.js';
import { nextSaleKey } from '../lib/idempotency.js';
import { money, num } from '../lib/format.js';
import { takaToPoisha } from '../lib/money.js';
import { STOCK_QUERY_OPTIONS, refreshStockViews } from '../lib/stock.js';
import { errorText, localName } from '../lib/text.js';

interface VariantHit {
  id: string;
  sku: string;
  size: string;
  colour: string;
  sellingPricePoisha: number;
  quantityOnHand: number;
  product: { name: string; nameBn: string | null };
}
interface Customer {
  id: string;
  name: string;
  phone: string | null;
}
interface CartLine {
  variant: VariantHit;
  quantity: number;
  discount: string;
}

export function PosPage() {
  const { t, i18n } = useTranslation();
  const [q, setQ] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [orderDiscount, setOrderDiscount] = useState('0');
  const [paid, setPaid] = useState('');
  const [method, setMethod] = useState<'CASH' | 'BKASH' | 'NAGAD' | 'CARD'>('CASH');
  const [customerId, setCustomerId] = useState('');
  const [key, setKey] = useState<string>(() => crypto.randomUUID());
  const cartSignature = JSON.stringify({
    lines: cart.map((line) => ({
      id: line.variant.id,
      quantity: line.quantity,
      discount: line.discount,
    })),
    orderDiscount,
    paid,
    method,
    customerId,
  });
  const signatureRef = useRef(cartSignature);
  // A new cart gets a new key. The same cart keeps its key, so a retry is safe.
  useEffect(() => {
    const next = nextSaleKey(signatureRef.current, cartSignature, key, () => crypto.randomUUID());
    signatureRef.current = next.signature;
    if (next.key !== key) setKey(next.key);
  }, [cartSignature, key]);
  const [error, setError] = useState('');
  const [saleId, setSaleId] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const variants = useQuery({
    queryKey: ['variants', q],
    queryFn: () => api<{ variants: VariantHit[] }>(`/api/variants?q=${encodeURIComponent(q)}`),
    ...STOCK_QUERY_OPTIONS,
  });
  const customers = useQuery({
    queryKey: ['customers'],
    queryFn: () => api<{ customers: Customer[] }>('/api/customers'),
  });

  const totals = useMemo(() => {
    if (cart.length === 0) return null;
    const orderDiscountPoisha = takaToPoisha(orderDiscount || '0');
    const paidPoisha = takaToPoisha(paid || '0');
    if (orderDiscountPoisha === null || paidPoisha === null) return null;
    try {
      return computeCart(
        cart.map((line) => ({
          quantity: line.quantity,
          unitPricePoisha: line.variant.sellingPricePoisha,
          unitCostPoisha: 0,
          discountPoisha: takaToPoisha(line.discount || '0') ?? -1,
        })),
        orderDiscountPoisha,
        paidPoisha,
      );
    } catch {
      return null;
    }
  }, [cart, orderDiscount, paid]);

  function add(variant: VariantHit) {
    setSaleId(null);
    setCart((current) => {
      const found = current.find((line) => line.variant.id === variant.id);
      if (found) {
        return current.map((line) =>
          line.variant.id === variant.id ? { ...line, quantity: line.quantity + 1 } : line,
        );
      }
      return [...current, { variant, quantity: 1, discount: '0' }];
    });
  }

  async function checkout() {
    if (!totals) return;
    setError('');
    try {
      const result = await api<{ sale: { id: string } }>('/api/sales', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: key,
          customerId: customerId || null,
          items: cart.map((line) => ({
            variantId: line.variant.id,
            quantity: line.quantity,
            discountPoisha: takaToPoisha(line.discount || '0'),
          })),
          orderDiscountPoisha: takaToPoisha(orderDiscount || '0'),
          paymentMethod: method,
          paidPoisha: takaToPoisha(paid || '0'),
        }),
      });
      setSaleId(result.sale.id);
      toast(t('pos.done'));
      setCart([]);
      setPaid('');
      setOrderDiscount('0');
      setKey(crypto.randomUUID());
      await refreshStockViews(queryClient);
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
      <Panel title={t('pos.title')}>
        <input
          className={inputClass}
          placeholder={t('pos.search')}
          value={q}
          onChange={(event) => setQ(event.target.value)}
        />
        <ul className="mt-3 divide-y">
          {(variants.data?.variants ?? []).map((variant) => (
            <li key={variant.id}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 py-3 text-left disabled:opacity-40"
                disabled={variant.quantityOnHand <= 0}
                onClick={() => add(variant)}
              >
                <span>
                  <span className="font-medium">
                    {localName(i18n.language, variant.product.name, variant.product.nameBn)}
                  </span>
                  <span className="block text-sm text-slate-500">
                    {variant.size} · {variant.colour} · {variant.sku}
                  </span>
                </span>
                <span className="text-right">
                  <span className="block">{money(variant.sellingPricePoisha, i18n.language)}</span>
                  <span className="text-xs text-slate-500">
                    {t('pos.stock')}: {num(variant.quantityOnHand, i18n.language)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={t('pos.cart')}>
        {cart.length === 0 ? <p className="text-slate-500">{t('pos.empty')}</p> : null}
        <ul className="space-y-3">
          {cart.map((line) => (
            <li key={line.variant.id} className="rounded-lg bg-slate-50 p-2">
              <p className="font-medium">
                {localName(i18n.language, line.variant.product.name, line.variant.product.nameBn)}
                <span className="block text-sm font-normal text-slate-500">
                  {line.variant.size} / {line.variant.colour}
                </span>
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Field label={t('common.quantity')}>
                  <input
                    className={inputClass}
                    type="number"
                    min={1}
                    value={line.quantity}
                    onChange={(event) =>
                      setCart((current) =>
                        current.map((item) =>
                          item.variant.id === line.variant.id
                            ? { ...item, quantity: Number(event.target.value) }
                            : item,
                        ),
                      )
                    }
                  />
                </Field>
                <Field label={t('pos.discount')}>
                  <input
                    className={inputClass}
                    value={line.discount}
                    onChange={(event) =>
                      setCart((current) =>
                        current.map((item) =>
                          item.variant.id === line.variant.id
                            ? { ...item, discount: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </Field>
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-3 space-y-3">
          <Field label={t('pos.customer')}>
            <select className={inputClass} value={customerId} onChange={(event) => setCustomerId(event.target.value)}>
              <option value="">{t('pos.customerNone')}</option>
              {(customers.data?.customers ?? []).map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('pos.orderDiscount')}>
            <input className={inputClass} value={orderDiscount} onChange={(event) => setOrderDiscount(event.target.value)} />
          </Field>
          <Field label={t('pos.method')}>
            <select className={inputClass} value={method} onChange={(event) => setMethod(event.target.value as typeof method)}>
              {(['CASH', 'BKASH', 'NAGAD', 'CARD'] as const).map((item) => (
                <option key={item} value={item}>
                  {t(`methods.${item}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('pos.paid')}>
            <input className={inputClass} value={paid} onChange={(event) => setPaid(event.target.value)} />
          </Field>
          {totals ? (
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt>{t('pos.total')}</dt>
                <dd>{money(totals.totalPoisha, i18n.language)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>{t('pos.due')}</dt>
                <dd>{money(totals.duePoisha, i18n.language)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>{t('pos.change')}</dt>
                <dd>{money(totals.changePoisha, i18n.language)}</dd>
              </div>
            </dl>
          ) : null}
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          {saleId ? (
            <p className="text-sm text-brand-800">
              {t('pos.done')}{' '}
              <Link className="underline" to={`/sales/${saleId}`}>
                {t('pos.viewInvoice')}
              </Link>
            </p>
          ) : null}
          <Button type="button" className="w-full" disabled={!totals} onClick={() => void checkout()}>
            {t('pos.checkout')}
          </Button>
        </div>
      </Panel>
    </div>
  );
}
