import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useCan, useMe } from '../auth.js';
import { Button, Panel, Status } from '../components/ui.js';
import { api } from '../lib/api.js';
import { money, num, when } from '../lib/format.js';
import { errorText, localName } from '../lib/text.js';

interface SaleListItem {
  id: string;
  invoiceNumber: string;
  totalPoisha: number;
  duePoisha: number;
  createdAt: string;
  customer: { name: string } | null;
}
interface SaleDetail {
  id: string;
  invoiceNumber: string;
  createdAt: string;
  shopName: string;
  shopAddress: string | null;
  shopPhone: string | null;
  shopCity: string | null;
  subtotalPoisha: number;
  discountPoisha: number;
  totalPoisha: number;
  paidPoisha: number;
  duePoisha: number;
  changePoisha: number;
  customer: { name: string; phone: string | null } | null;
  items: Array<{
    id: string;
    productName: string;
    productNameBn: string | null;
    size: string;
    colour: string;
    quantity: number;
    unitPricePoisha: number;
    lineTotalPoisha: number;
  }>;
}

export function SalesPage() {
  const { t, i18n } = useTranslation();
  const query = useQuery({
    queryKey: ['sales'],
    queryFn: () => api<{ sales: SaleListItem[] }>('/api/sales'),
  });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t('sales.title')}</h1>
      {!query.data ? (
        <Status
          state={query.isError ? 'error' : 'loading'}
          loading={t('common.loading')}
          error={t('common.error')}
          empty={t('common.empty')}
          retry={t('common.retry')}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <Panel>
          <ul className="divide-y">
            {query.data.sales.map((sale) => (
              <li key={sale.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <Link className="font-medium text-blue-700 underline" to={`/sales/${sale.id}`}>
                  {sale.invoiceNumber}
                </Link>
                <span>{sale.customer?.name ?? t('sales.walkIn')}</span>
                <span>{money(sale.totalPoisha, i18n.language)}</span>
                <span className="text-sm text-slate-500">{when(sale.createdAt, i18n.language)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

export function InvoicePage() {
  const { id = '' } = useParams();
  const { t, i18n } = useTranslation();
  const { me } = useMe();
  const canReturn = useCan('sales.return');
  const queryClient = useQueryClient();
  const [receipt, setReceipt] = useState(false);
  const [error, setError] = useState('');
  const [qty, setQty] = useState<Record<string, number>>({});
  const query = useQuery({
    queryKey: ['sale', id],
    queryFn: () => api<{ sale: SaleDetail }>(`/api/sales/${id}`),
  });
  if (!query.data) {
    return (
      <Status
        state={query.isError ? 'error' : 'loading'}
        loading={t('common.loading')}
        error={t('common.error')}
        empty={t('common.empty')}
        retry={t('common.retry')}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const sale = query.data.sale;
  const shop = me?.business;

  async function submitReturn() {
    const items = Object.entries(qty)
      .filter(([, quantity]) => quantity > 0)
      .map(([saleItemId, quantity]) => ({ saleItemId, quantity }));
    if (items.length === 0) return;
    setError('');
    try {
      await api(`/api/sales/${sale.id}/returns`, {
        method: 'POST',
        body: JSON.stringify({ items, refundMethod: 'CASH' }),
      });
      setQty({});
      await queryClient.invalidateQueries({ queryKey: ['sale', id] });
    } catch (err) {
      setError(errorText(err, t));
    }
  }

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap gap-2">
        <Link className="text-sm text-blue-700 underline" to="/sales">
          {t('common.back')}
        </Link>
        <Button type="button" onClick={() => { setReceipt(false); window.print(); }}>
          {t('invoice.printA4')}
        </Button>
        <Button
          type="button"
          tone="ghost"
          onClick={() => {
            setReceipt(true);
            window.setTimeout(() => window.print(), 50);
          }}
        >
          {t('invoice.printReceipt')}
        </Button>
      </div>
      <article className={`invoice-sheet mx-auto rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200 ${receipt ? 'receipt' : 'max-w-3xl'}`}>
        <header className="border-b border-slate-200 pb-3">
          <h1 className="text-2xl font-semibold">{sale.shopName || shop?.name}</h1>
          <p className="text-sm text-slate-600">
            {[sale.shopAddress, sale.shopCity, sale.shopPhone].filter(Boolean).join(' · ')}
          </p>
          <p className="mt-2 text-sm">
            {t('invoice.number')}: {sale.invoiceNumber}
          </p>
          <p className="text-sm">{when(sale.createdAt, i18n.language)}</p>
          <p className="text-sm">
            {t('sales.customer')}: {sale.customer?.name ?? t('sales.walkIn')}
          </p>
        </header>
        <table className="mt-4 w-full text-left text-sm">
          <thead>
            <tr className="text-slate-500">
              <th>{t('invoice.item')}</th>
              <th>{t('invoice.qty')}</th>
              <th>{t('invoice.rate')}</th>
              <th>{t('invoice.amount')}</th>
            </tr>
          </thead>
          <tbody>
            {sale.items.map((item) => (
              <tr key={item.id} className="border-t">
                <td className="py-2">
                  {localName(i18n.language, item.productName, item.productNameBn)}
                  <span className="block text-xs text-slate-500">
                    {item.size} / {item.colour}
                  </span>
                </td>
                <td>{num(item.quantity, i18n.language)}</td>
                <td>{money(item.unitPricePoisha, i18n.language)}</td>
                <td>{money(item.lineTotalPoisha, i18n.language)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="mt-4 space-y-1 text-sm">
          <Row label={t('invoice.subtotal')} value={money(sale.subtotalPoisha, i18n.language)} />
          <Row label={t('invoice.discount')} value={money(sale.discountPoisha, i18n.language)} />
          <Row label={t('invoice.total')} value={money(sale.totalPoisha, i18n.language)} />
          <Row label={t('invoice.paid')} value={money(sale.paidPoisha, i18n.language)} />
          <Row label={t('invoice.due')} value={money(sale.duePoisha, i18n.language)} />
          <Row label={t('invoice.change')} value={money(sale.changePoisha, i18n.language)} />
        </dl>
        <p className="mt-6 text-center text-sm">{t('invoice.thanks')}</p>
      </article>
      {canReturn ? (
        <Panel title={t('sales.return')}>
          {sale.items.map((item) => (
            <label key={item.id} className="mb-2 flex items-center justify-between gap-3 text-sm">
              <span>{localName(i18n.language, item.productName, item.productNameBn)}</span>
              <input
                className="w-20 rounded border border-slate-300 px-2 py-1"
                type="number"
                min={0}
                max={item.quantity}
                value={qty[item.id] ?? 0}
                aria-label={t('sales.returnQty')}
                onChange={(event) => setQty((current) => ({ ...current, [item.id]: Number(event.target.value) }))}
              />
            </label>
          ))}
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          <Button type="button" onClick={() => void submitReturn()}>
            {t('sales.submitReturn')}
          </Button>
        </Panel>
      ) : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
