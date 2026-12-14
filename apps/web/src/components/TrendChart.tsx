import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TrendPoint } from '@hisabai/shared';
import { formatInr } from '../lib/format';
import { useI18n } from '../lib/i18n';

interface TrendChartProps {
  points: TrendPoint[];
}

export default function TrendChart({ points }: TrendChartProps) {
  const { t } = useI18n();

  const data = points.map((p) => ({
    label: p.label,
    sales: Number(p.total_sales),
    credit: Number(p.credit_added),
    payments: Number(p.payments_collected),
  }));

  if (data.length === 0) {
    return <p className="py-12 text-center text-sm text-slate-500">{t.common.noData}</p>;
  }

  return (
    <div className="h-64 w-full" data-testid="trend-chart-container">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} />
          <YAxis
            tick={{ fontSize: 11, fill: '#475569' }}
            tickFormatter={(val: number) => `₹${val}`}
            width={64}
          />
          <Tooltip
            formatter={(value: unknown) => formatInr(Number(value ?? 0))}
            contentStyle={{
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              fontSize: '12px',
            }}
          />
          <Legend wrapperStyle={{ fontSize: '12px' }} />
          <Bar
            dataKey="sales"
            name={t.transactions.types.SALE}
            fill="#047857"
            radius={[4, 4, 0, 0]}
          />
          <Bar
            dataKey="credit"
            name={t.transactions.types.CREDIT}
            fill="#d97706"
            radius={[4, 4, 0, 0]}
          />
          <Bar
            dataKey="payments"
            name={t.transactions.types.PAYMENT}
            fill="#0284c7"
            radius={[4, 4, 0, 0]}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
