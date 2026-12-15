import {
  formatPaiseToDecimal,
  parseDecimalToPaise,
  type AnalysisPeriod,
  type BusinessSalesAnalysisResponse,
  type BusinessType,
  type SalesAnalysisAIResult,
  type SalesAnalysisMetrics,
} from '@hisabai/shared';
import type { Logger } from '../../lib/logger.js';
import type { DbPoolLike } from '../../services/auditLog.js';
import { runWithAIBusinessContext } from '../ai/aiLogService.js';
import type { AIProvider, AnonymizedSaleItem } from '../ai/types.js';
import { getIstDayRangeUtc, getRecentIstDates } from '../khata/normalize.js';

export interface SalesAnalysisServiceDeps {
  pool: DbPoolLike;
  aiProvider: AIProvider;
  logger?: Logger;
  now?: () => Date;
}

const PERIOD_DAYS: Record<AnalysisPeriod, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

function sumPaiseStrings(a: string, b: string): string {
  const paiseA = parseDecimalToPaise(a, { allowNegative: true }) ?? 0n;
  const paiseB = parseDecimalToPaise(b, { allowNegative: true }) ?? 0n;
  return formatPaiseToDecimal(paiseA + paiseB);
}

function computePercentChange(currentStr: string, previousStr: string): number | null {
  const current = parseDecimalToPaise(currentStr, { allowNegative: false }) ?? 0n;
  const previous = parseDecimalToPaise(previousStr, { allowNegative: false }) ?? 0n;
  if (previous <= 0n) {
    return null;
  }
  const scaled = ((current - previous) * 1000n) / previous;
  return Number(scaled) / 10;
}

function formatInrCompact(amountStr: string): string {
  const paise = parseDecimalToPaise(amountStr, { allowNegative: true }) ?? 0n;
  const whole = paise / 100n;
  return `₹${new Intl.NumberFormat('en-IN').format(whole)}`;
}

function buildDeterministicFallback(
  metrics: SalesAnalysisMetrics,
  businessType: BusinessType,
): SalesAnalysisAIResult {
  const periodLabel =
    metrics.period === '7d'
      ? 'Pichle 7 din'
      : metrics.period === '30d'
        ? 'Pichle 30 din'
        : 'Pichle 90 din';

  const tips: string[] = [];
  if (metrics.transaction_count === 0) {
    tips.push('Rozana ki bikri aur udhaar entries WhatsApp ya dashboard par daalna shuru karein.');
  } else {
    if (metrics.described_transaction_count < Math.ceil(metrics.transaction_count / 2)) {
      tips.push(
        'Udhaar ya bikri likhte waqt item ka naam zaroor daalein (jaise "Chini 2kg") taaki high-demand products track ho sakein.',
      );
    }
    const outstandingPaise = parseDecimalToPaise(metrics.total_outstanding) ?? 0n;
    if (outstandingPaise > 0n) {
      tips.push(
        `${metrics.overdue_customer_count} customers par ${formatInrCompact(metrics.total_outstanding)} baaki hai — payment reminder bhej kar cashflow tez karein.`,
      );
    }
    if (metrics.busiest_day_label) {
      tips.push(
        `${metrics.busiest_day_label} aapka sabse busy din raha (${formatInrCompact(metrics.busiest_day_volume ?? '0.00')}) — is din ke liye fast-moving stock ready rakhein.`,
      );
    }
  }
  if (tips.length === 0) {
    tips.push('Regular customers ko WhatsApp par instant bill aur payment link bhejte rahein.');
  }

  return {
    summary_headline: `${periodLabel} mein kul bikri + udhaar ${formatInrCompact(metrics.gross_business_volume)} aur vasooli ${formatInrCompact(metrics.payments_collected)} rahi.`,
    top_products: [],
    demand_trend_note:
      metrics.volume_change_percent !== null
        ? `Pichle period ke muqable business volume mein ${metrics.volume_change_percent >= 0 ? '+' : ''}${metrics.volume_change_percent}% badlav raha.`
        : businessType === 'dairy' && metrics.total_milk_litres
          ? `Kul ${metrics.total_milk_litres} L doodh collection (${formatInrCompact(metrics.total_milk_amount ?? '0.00')}) darj hua.`
          : 'Trend comparison ke liye pichle period ka data kam tha.',
    sales_improvement_tips: tips.slice(0, 4),
    khata_health_note: `Kul baaki udhaar ${formatInrCompact(metrics.total_outstanding)} (${metrics.overdue_customer_count} customers).`,
    data_quality_note:
      metrics.described_transaction_count === 0
        ? 'Entries mein product naam na hone ke karan item-wise demand nahi nikali ja saki.'
        : null,
  };
}

export function createSalesAnalysisService(deps: SalesAnalysisServiceDeps) {
  const { pool, aiProvider, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());

  return {
    async analyzeBusinessSales(params: {
      businessId: string;
      businessType: BusinessType;
      period?: AnalysisPeriod;
    }): Promise<BusinessSalesAnalysisResponse> {
      const period: AnalysisPeriod = params.period ?? '7d';
      const days = PERIOD_DAYS[period];
      const now = nowFn();

      const allDates = getRecentIstDates(days * 2, now);
      const prevDates = allDates.slice(0, days);
      const currDates = allDates.slice(days);
      const periodStart = currDates[0]!;
      const periodEnd = currDates[currDates.length - 1]!;
      const prevStart = prevDates[0]!;

      const prevStartUtc = getIstDayRangeUtc(prevStart).startUtc;
      const currStartUtc = getIstDayRangeUtc(periodStart).startUtc;
      const currEndUtc = getIstDayRangeUtc(periodEnd).endUtc;

      const [currAggRes, prevAggRes, outstandingRes, dailyRes, itemsRes, dairyRes] =
        await Promise.all([
          pool.query<{
            total_sales: string;
            credit_added: string;
            payments_collected: string;
            transaction_count: string;
            described_count: string;
          }>(
            `SELECT
               COALESCE(SUM(CASE WHEN t.transaction_type = 'SALE' THEN t.amount ELSE 0 END), 0)::numeric(14,2)::text AS total_sales,
               COALESCE(SUM(CASE WHEN t.transaction_type = 'CREDIT' THEN t.amount ELSE 0 END), 0)::numeric(14,2)::text AS credit_added,
               COALESCE(SUM(CASE WHEN t.transaction_type = 'PAYMENT' THEN t.amount ELSE 0 END), 0)::numeric(14,2)::text AS payments_collected,
               COUNT(t.id)::text AS transaction_count,
               COUNT(t.id) FILTER (
                 WHERE t.transaction_type IN ('SALE', 'CREDIT')
                   AND t.description IS NOT NULL
                   AND length(btrim(t.description)) > 0
               )::text AS described_count
             FROM public.transactions t
             WHERE t.business_id = $1
               AND t.created_at >= $2
               AND t.created_at < $3
               AND t.reverses_transaction_id IS NULL
               AND NOT EXISTS (
                 SELECT 1 FROM public.transactions rev
                 WHERE rev.business_id = t.business_id
                   AND rev.reverses_transaction_id = t.id
               )`,
            [params.businessId, currStartUtc, currEndUtc],
          ),
          pool.query<{ prev_volume: string }>(
            `SELECT
               COALESCE(SUM(CASE WHEN t.transaction_type IN ('SALE', 'CREDIT') THEN t.amount ELSE 0 END), 0)::numeric(14,2)::text AS prev_volume
             FROM public.transactions t
             WHERE t.business_id = $1
               AND t.created_at >= $2
               AND t.created_at < $3
               AND t.reverses_transaction_id IS NULL
               AND NOT EXISTS (
                 SELECT 1 FROM public.transactions rev
                 WHERE rev.business_id = t.business_id
                   AND rev.reverses_transaction_id = t.id
               )`,
            [params.businessId, prevStartUtc, currStartUtc],
          ),
          pool.query<{ total_outstanding: string; overdue_count: string }>(
            `SELECT
               COALESCE(SUM(cb.balance), 0)::numeric(14,2)::text AS total_outstanding,
               COUNT(*) FILTER (WHERE cb.balance > 0 AND c.archived_at IS NULL)::text AS overdue_count
             FROM public.customer_balances cb
             INNER JOIN public.customers c
               ON c.business_id = cb.business_id
              AND c.id = cb.customer_id
             WHERE cb.business_id = $1`,
            [params.businessId],
          ),
          pool.query<{ ist_date: string; day_name: string; volume: string }>(
            `SELECT
               to_char((t.created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS ist_date,
               trim(to_char(t.created_at AT TIME ZONE 'Asia/Kolkata', 'Day')) AS day_name,
               COALESCE(SUM(t.amount), 0)::numeric(14,2)::text AS volume
             FROM public.transactions t
             WHERE t.business_id = $1
               AND t.created_at >= $2
               AND t.created_at < $3
               AND t.transaction_type IN ('SALE', 'CREDIT')
               AND t.reverses_transaction_id IS NULL
               AND NOT EXISTS (
                 SELECT 1 FROM public.transactions rev
                 WHERE rev.business_id = t.business_id
                   AND rev.reverses_transaction_id = t.id
               )
             GROUP BY 1, 2
             ORDER BY SUM(t.amount) DESC, ist_date DESC
             LIMIT 1`,
            [params.businessId, currStartUtc, currEndUtc],
          ),
          // Strictly anonymized item descriptions only: NO customer_id, customer_name, phone, or business_id.
          pool.query<AnonymizedSaleItem>(
            `SELECT
               t.transaction_type::text AS transaction_type,
               t.amount::numeric(14,2)::text AS amount,
               NULLIF(btrim(t.description), '') AS description,
               to_char((t.created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS ist_date,
               trim(to_char(t.created_at AT TIME ZONE 'Asia/Kolkata', 'Day')) AS day_of_week
             FROM public.transactions t
             WHERE t.business_id = $1
               AND t.created_at >= $2
               AND t.created_at < $3
               AND t.transaction_type IN ('SALE', 'CREDIT')
               AND t.reverses_transaction_id IS NULL
               AND NOT EXISTS (
                 SELECT 1 FROM public.transactions rev
                 WHERE rev.business_id = t.business_id
                   AND rev.reverses_transaction_id = t.id
               )
             ORDER BY t.created_at DESC
             LIMIT 200`,
            [params.businessId, currStartUtc, currEndUtc],
          ),
          params.businessType === 'dairy'
            ? pool.query<{ total_litres: string; total_amount: string }>(
                `SELECT
                   COALESCE(SUM(quantity_litres), 0)::numeric(10,2)::text AS total_litres,
                   COALESCE(SUM(total_amount), 0)::numeric(14,2)::text AS total_amount
                 FROM public.milk_records
                 WHERE business_id = $1
                   AND record_date >= $2::date
                   AND record_date <= $3::date`,
                [params.businessId, periodStart, periodEnd],
              )
            : Promise.resolve({
                rows: [] as Array<{ total_litres: string; total_amount: string }>,
              }),
        ]);

      const currAgg = currAggRes.rows[0];
      const totalSales = currAgg?.total_sales ?? '0.00';
      const creditAdded = currAgg?.credit_added ?? '0.00';
      const paymentsCollected = currAgg?.payments_collected ?? '0.00';
      const grossBusinessVolume = sumPaiseStrings(totalSales, creditAdded);
      const previousPeriodVolume = prevAggRes.rows[0]?.prev_volume ?? '0.00';
      const busiest = dailyRes.rows[0];
      const dairyAgg = dairyRes.rows[0];

      const metrics: SalesAnalysisMetrics = {
        period,
        period_start: periodStart,
        period_end: periodEnd,
        timezone: 'Asia/Kolkata',
        total_sales: totalSales,
        credit_added: creditAdded,
        payments_collected: paymentsCollected,
        gross_business_volume: grossBusinessVolume,
        total_outstanding: outstandingRes.rows[0]?.total_outstanding ?? '0.00',
        overdue_customer_count: Number(outstandingRes.rows[0]?.overdue_count ?? '0'),
        transaction_count: Number(currAgg?.transaction_count ?? '0'),
        described_transaction_count: Number(currAgg?.described_count ?? '0'),
        previous_period_volume: previousPeriodVolume,
        volume_change_percent: computePercentChange(grossBusinessVolume, previousPeriodVolume),
        busiest_day_label: busiest ? `${busiest.day_name} (${busiest.ist_date})` : null,
        busiest_day_volume: busiest?.volume ?? null,
        total_milk_litres: dairyAgg?.total_litres ?? null,
        total_milk_amount: dairyAgg?.total_amount ?? null,
      };

      if (!aiProvider.analyzeBusinessSales) {
        return {
          business_id: params.businessId,
          business_type: params.businessType,
          metrics,
          insights: buildDeterministicFallback(metrics, params.businessType),
          ai_status: 'fallback',
        };
      }

      try {
        const aiInsights = await runWithAIBusinessContext(params.businessId, () =>
          aiProvider.analyzeBusinessSales!({
            businessType: params.businessType,
            period,
            metrics,
            anonymizedItems: itemsRes.rows,
          }),
        );
        return {
          business_id: params.businessId,
          business_type: params.businessType,
          metrics,
          insights: aiInsights,
          ai_status: 'ai',
        };
      } catch (err) {
        logger?.warn(
          { err, businessId: params.businessId },
          'AI sales analysis failed; returning deterministic metrics summary',
        );
        return {
          business_id: params.businessId,
          business_type: params.businessType,
          metrics,
          insights: buildDeterministicFallback(metrics, params.businessType),
          ai_status: 'fallback',
        };
      }
    },
  };
}
