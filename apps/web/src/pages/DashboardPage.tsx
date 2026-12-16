import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Panel, Status } from '../components/ui.js';
import { api } from '../lib/api.js';
import { money, num, when } from '../lib/format.js';
import { STOCK_QUERY_OPTIONS } from '../lib/stock.js';
import { localName } from '../lib/text.js';

interface Dashboard {
  today: {
    salesTotalPoisha: number;
    grossProfitPoisha?: number;
    salesCount: number;
    itemsSold: number;
  };
  chart: Array<{ date: string; salesTotalPoisha: number }>;
  topProducts: Array<{ id: string; name: string; nameBn: string | null; quantity: number }>;
  lowStock: Array<{ id: string; productName: string; productNameBn: string | null; sku: string; quantityOnHand: number }>;
  lowStockCount: number;
  customerDuesPoisha: number;
  recentSales: Array<{
    id: string;
    invoiceNumber: string;
    totalPoisha: number;
    createdAt: string;
    customerName: string | null;
  }>;
}

export function DashboardPage() {
  const { t, i18n } = useTranslation();
  const query = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api<Dashboard>('/api/dashboard'),
    ...STOCK_QUERY_OPTIONS,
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
  const data = query.data;
  const max = Math.max(...data.chart.map((point) => point.salesTotalPoisha), 1);
  const cards = [
    [t('dashboard.sales'), money(data.today.salesTotalPoisha, i18n.language)],
    [t('dashboard.count'), num(data.today.salesCount, i18n.language)],
    [t('dashboard.items'), num(data.today.itemsSold, i18n.language)],
    ...(data.today.grossProfitPoisha === undefined
      ? []
      : [[t('dashboard.profit'), money(data.today.grossProfitPoisha, i18n.language)]]),
    [t('dashboard.dues'), money(data.customerDuesPoisha, i18n.language)],
    [t('dashboard.lowStock'), num(data.lowStockCount, i18n.language)],
  ];
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t('dashboard.title')}</h1>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map(([label, value]) => (
          <Panel key={label}>
            <p className="text-sm text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-semibold">{value}</p>
          </Panel>
        ))}
      </div>
      <Panel title={t('dashboard.chart')}>
        <div className="flex h-40 items-end gap-1" role="img" aria-label={t('dashboard.chart')}>
          {data.chart.map((point) => (
            <div
              key={point.date}
              title={`${point.date} ${money(point.salesTotalPoisha, i18n.language)}`}
              className="flex-1 rounded-t bg-brand-600"
              style={{ height: `${Math.max(2, (point.salesTotalPoisha / max) * 100)}%` }}
            />
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500">{t('dashboard.returnsNote')}</p>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={t('dashboard.top')}>
          {data.topProducts.length === 0 ? <p className="text-slate-500">{t('common.empty')}</p> : null}
          <ul className="space-y-2">
            {data.topProducts.map((product) => (
              <li key={product.id} className="flex justify-between gap-3">
                <span>{localName(i18n.language, product.name, product.nameBn)}</span>
                <span>{num(product.quantity, i18n.language)}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title={t('dashboard.lowStock')}>
          {data.lowStock.length === 0 ? <p className="text-slate-500">{t('common.empty')}</p> : null}
          <ul className="space-y-2">
            {data.lowStock.map((row) => (
              <li key={row.id} className="flex justify-between gap-3">
                <span>
                  {localName(i18n.language, row.productName, row.productNameBn)} · {row.sku}
                </span>
                <span>{num(row.quantityOnHand, i18n.language)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <Panel title={t('dashboard.recent')}>
        <ul className="divide-y">
          {data.recentSales.map((sale) => (
            <li key={sale.id} className="flex items-center justify-between gap-3 py-2">
              <Link className="text-blue-700 underline" to={`/sales/${sale.id}`}>
                {sale.invoiceNumber}
              </Link>
              <span>{sale.customerName ?? t('sales.walkIn')}</span>
              <span>{money(sale.totalPoisha, i18n.language)}</span>
              <span className="text-sm text-slate-500">{when(sale.createdAt, i18n.language)}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
