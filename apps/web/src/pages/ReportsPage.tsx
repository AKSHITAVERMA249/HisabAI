import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  AnalysisPeriod,
  BusinessSalesAnalysisResponse,
  CustomerWithBalance,
  DailySummary,
  MonthlyReport,
  OutstandingReport,
} from '@hisabai/shared';
import { CardSkeleton, ListSkeleton } from '../components/Skeleton';
import { apiClient, triggerBlobDownload, type CustomerLedgerStatementResponse } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  formatInr,
  formatIstDateTime,
  getCurrentIstMonthString,
  getTodayIstDateString,
} from '../lib/format';
import { useI18n } from '../lib/i18n';

type ReportTab = 'daily' | 'monthly' | 'outstanding' | 'statement' | 'ai';

export function ReportsPage() {
  const { accessToken, activeBusinessId } = useAuth();
  const { t } = useI18n();

  const [tab, setTab] = useState<ReportTab>('daily');
  const [date, setDate] = useState(() => getTodayIstDateString());
  const [month, setMonth] = useState(() => getCurrentIstMonthString());
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [stmtFrom, setStmtFrom] = useState('');
  const [stmtTo, setStmtTo] = useState('');

  const [customers, setCustomers] = useState<CustomerWithBalance[]>([]);
  const [dailyReport, setDailyReport] = useState<DailySummary | null>(null);
  const [monthlyReport, setMonthlyReport] = useState<MonthlyReport | null>(null);
  const [outstandingReport, setOutstandingReport] = useState<OutstandingReport | null>(null);
  const [statement, setStatement] = useState<CustomerLedgerStatementResponse | null>(null);
  const [aiPeriod, setAiPeriod] = useState<AnalysisPeriod>('7d');
  const [aiAnalysis, setAiAnalysis] = useState<BusinessSalesAnalysisResponse | null>(null);

  const [loading, setLoading] = useState(true);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    void apiClient
      .getCustomers(accessToken, activeBusinessId, { limit: 100, offset: 0 })
      .then((res) => {
        setCustomers(res.customers);
        setSelectedCustomerId((prev) => prev || res.customers[0]?.id || '');
      })
      .catch(() => {
        // Handled by main tab fetch if critical
      });
  }, [accessToken, activeBusinessId]);

  const loadActiveTab = useCallback(async () => {
    if (!accessToken || !activeBusinessId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      if (tab === 'daily') {
        const res = await apiClient.getDailyReport(accessToken, activeBusinessId, date);
        setDailyReport(res);
      } else if (tab === 'monthly') {
        const res = await apiClient.getMonthlyReport(accessToken, activeBusinessId, month);
        setMonthlyReport(res);
      } else if (tab === 'outstanding') {
        const res = await apiClient.getOutstandingReport(accessToken, activeBusinessId);
        setOutstandingReport(res);
      } else if (tab === 'statement' && selectedCustomerId) {
        const res = await apiClient.getCustomerLedger(
          accessToken,
          activeBusinessId,
          selectedCustomerId,
          { from: stmtFrom || undefined, to: stmtTo || undefined },
        );
        setStatement(res);
      } else if (tab === 'ai') {
        const res = await apiClient.getAiSalesAnalysis(accessToken, activeBusinessId, aiPeriod);
        setAiAnalysis(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load report');
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    activeBusinessId,
    tab,
    date,
    month,
    selectedCustomerId,
    stmtFrom,
    stmtTo,
    aiPeriod,
  ]);

  useEffect(() => {
    void loadActiveTab();
  }, [loadActiveTab]);

  async function handleExportPdf() {
    if (!accessToken || !activeBusinessId) {
      return;
    }
    setDownloadingPdf(true);
    setError(null);
    try {
      let path = '/api/reports/daily.pdf';
      let params: Record<string, string | undefined> = {};

      if (tab === 'daily') {
        path = '/api/reports/daily.pdf';
        params = { date };
      } else if (tab === 'monthly') {
        path = '/api/reports/monthly.pdf';
        params = { month };
      } else if (tab === 'outstanding') {
        path = '/api/reports/outstanding.pdf';
      } else if (tab === 'statement' && selectedCustomerId) {
        path = '/api/reports/statement.pdf';
        params = {
          customer_id: selectedCustomerId,
          from: stmtFrom || undefined,
          to: stmtTo || undefined,
        };
      }

      const { blob, filename } = await apiClient.downloadReportPdf(
        accessToken,
        activeBusinessId,
        path,
        params,
      );
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF download failed');
    } finally {
      setDownloadingPdf(false);
    }
  }

  const tabs: Array<{ id: ReportTab; label: string }> = [
    { id: 'daily', label: t.reports.dailyTab },
    { id: 'monthly', label: t.reports.monthlyTab },
    { id: 'outstanding', label: t.reports.outstandingTab },
    { id: 'statement', label: t.reports.statementTab },
    { id: 'ai', label: t.reports.aiTab },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">{t.reports.title}</h1>
        {tab !== 'ai' && (
          <button
            type="button"
            disabled={downloadingPdf || (tab === 'statement' && !selectedCustomerId)}
            onClick={() => void handleExportPdf()}
            className="cursor-pointer rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 sm:text-sm"
          >
            {downloadingPdf ? t.common.downloadingPdf : t.common.downloadPdf}
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-white p-2 shadow-xs">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`cursor-pointer rounded-lg px-3.5 py-2 text-xs font-semibold transition sm:text-sm ${
              tab === item.id ? 'bg-emerald-700 text-white' : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          {error}
        </p>
      )}

      {tab === 'daily' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <label htmlFor="report-date" className="block text-xs font-medium text-slate-600">
              {t.reports.selectDate}
            </label>
            <input
              id="report-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          {loading ? (
            <CardSkeleton count={4} />
          ) : dailyReport ? (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-600">{t.dashboard.todaySales}</p>
                <p className="mt-1 text-lg font-bold text-emerald-800">
                  {formatInr(dailyReport.total_sales)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-600">{t.dashboard.todayCredit}</p>
                <p className="mt-1 text-lg font-bold text-amber-800">
                  {formatInr(dailyReport.credit_added)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-600">{t.dashboard.todayCollections}</p>
                <p className="mt-1 text-lg font-bold text-sky-800">
                  {formatInr(dailyReport.payments_collected)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-600">{t.dashboard.totalOutstanding}</p>
                <p className="mt-1 text-lg font-bold text-slate-900">
                  {formatInr(dailyReport.total_outstanding)}
                </p>
              </div>
              <div className="col-span-2 rounded-xl border border-slate-200 bg-white p-4 lg:col-span-1">
                <p className="text-xs text-slate-600">{t.reports.txCount}</p>
                <p className="mt-1 text-lg font-bold text-slate-900">
                  {dailyReport.transaction_count}
                </p>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {tab === 'monthly' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <label htmlFor="report-month" className="block text-xs font-medium text-slate-600">
              {t.reports.selectMonth}
            </label>
            <input
              id="report-month"
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          {loading ? (
            <CardSkeleton count={4} />
          ) : monthlyReport ? (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.transactions.types.SALE}</p>
                  <p className="mt-1 text-lg font-bold text-emerald-800">
                    {formatInr(monthlyReport.total_sales)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.transactions.types.CREDIT}</p>
                  <p className="mt-1 text-lg font-bold text-amber-800">
                    {formatInr(monthlyReport.credit_added)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.transactions.types.PAYMENT}</p>
                  <p className="mt-1 text-lg font-bold text-sky-800">
                    {formatInr(monthlyReport.payments_collected)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.reports.netAdjustments}</p>
                  <p className="mt-1 text-lg font-bold text-slate-900">
                    {formatInr(monthlyReport.net_adjustments)}
                  </p>
                </div>
                <div className="col-span-2 rounded-xl border border-slate-200 bg-white p-4 lg:col-span-1">
                  <p className="text-xs text-slate-600">{t.reports.txCount}</p>
                  <p className="mt-1 text-lg font-bold text-slate-900">
                    {monthlyReport.transaction_count}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <h2 className="text-sm font-bold text-slate-900">{t.reports.activeDayBreakdown}</h2>
                {monthlyReport.days.filter((d) => d.transaction_count > 0).length === 0 ? (
                  <p className="py-6 text-center text-sm text-slate-600">{t.common.noData}</p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100 text-xs sm:text-sm">
                    {monthlyReport.days
                      .filter((d) => d.transaction_count > 0)
                      .map((day) => (
                        <li
                          key={day.date}
                          className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                        >
                          <span className="font-semibold text-slate-900">{day.date}</span>
                          <span className="text-slate-700">
                            {t.transactions.types.SALE}: {formatInr(day.total_sales)} •{' '}
                            {t.transactions.types.CREDIT}: {formatInr(day.credit_added)} •{' '}
                            {t.transactions.types.PAYMENT}: {formatInr(day.payments_collected)} (
                            {day.transaction_count})
                          </span>
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            </>
          ) : null}
        </div>
      )}

      {tab === 'outstanding' && (
        <div className="space-y-4">
          {loading ? (
            <ListSkeleton rows={5} />
          ) : outstandingReport ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.dashboard.totalOutstanding}</p>
                  <p className="mt-1 text-xl font-bold text-amber-800">
                    {formatInr(outstandingReport.total_outstanding)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.reports.totalAdvance}</p>
                  <p className="mt-1 text-xl font-bold text-emerald-800">
                    {formatInr(outstandingReport.total_advance)}
                  </p>
                </div>
              </div>

              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                {outstandingReport.customers.length === 0 ? (
                  <p className="p-6 text-center text-sm text-slate-600">{t.common.noData}</p>
                ) : (
                  outstandingReport.customers.map((c) => (
                    <div key={c.id} className="flex items-center justify-between px-4 py-3">
                      <div>
                        <Link
                          to={`/customers/${c.id}`}
                          className="text-sm font-bold text-slate-900 hover:text-emerald-800 hover:underline"
                        >
                          {c.name}
                        </Link>
                        <p className="text-xs text-slate-600">{c.phone ?? 'No phone'}</p>
                      </div>
                      <span
                        className={`text-sm font-bold ${
                          Number(c.balance) > 0 ? 'text-amber-800' : 'text-emerald-800'
                        }`}
                      >
                        {formatInr(c.balance)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : null}
        </div>
      )}

      {tab === 'statement' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-3">
            <div>
              <label htmlFor="report-customer" className="block text-xs font-medium text-slate-600">
                {t.reports.selectCustomer}
              </label>
              <select
                id="report-customer"
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900"
              >
                <option value="">{t.transactions.selectCustomer}</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({formatInr(c.balance)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="report-from" className="block text-xs font-medium text-slate-600">
                {t.customerProfile.fromDate}
              </label>
              <input
                id="report-from"
                type="date"
                value={stmtFrom}
                onChange={(e) => setStmtFrom(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="report-to" className="block text-xs font-medium text-slate-600">
                {t.customerProfile.toDate}
              </label>
              <input
                id="report-to"
                type="date"
                value={stmtTo}
                onChange={(e) => setStmtTo(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm text-slate-900"
              />
            </div>
          </div>

          {loading ? (
            <ListSkeleton rows={4} />
          ) : statement ? (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="grid grid-cols-3 gap-3 rounded-lg bg-slate-50 p-3 text-xs sm:text-sm">
                <div>
                  <span className="block text-slate-600">{t.customerProfile.openingBalance}</span>
                  <span className="font-bold text-slate-900">
                    {formatInr(statement.opening_balance)}
                  </span>
                </div>
                <div>
                  <span className="block text-slate-600">{t.customerProfile.closingBalance}</span>
                  <span className="font-bold text-slate-900">
                    {formatInr(statement.closing_balance)}
                  </span>
                </div>
                <div>
                  <span className="block text-slate-600">{t.customerProfile.currentBalance}</span>
                  <span className="font-bold text-amber-800">
                    {formatInr(statement.current_balance)}
                  </span>
                </div>
              </div>

              {statement.entries.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-600">
                  {t.customerProfile.noEntries}
                </p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100">
                  {statement.entries.map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between py-2.5 text-sm">
                      <div>
                        <p className="font-semibold text-slate-900">
                          {t.transactions.types[entry.entry_type]}
                        </p>
                        <p className="text-xs text-slate-600">
                          {formatIstDateTime(entry.created_at)}
                          {entry.description ? ` • ${entry.description}` : ''}
                        </p>
                      </div>
                      <span
                        className={`font-bold ${
                          entry.amount.startsWith('-') ? 'text-emerald-800' : 'text-amber-800'
                        }`}
                      >
                        {formatInr(entry.amount, { showPlus: true })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      )}

      {tab === 'ai' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div>
              <label htmlFor="ai-period" className="block text-xs font-medium text-slate-600">
                {t.reports.aiPeriodLabel}
              </label>
              <select
                id="ai-period"
                value={aiPeriod}
                onChange={(e) => setAiPeriod(e.target.value as AnalysisPeriod)}
                className="mt-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              >
                <option value="7d">{t.reports.aiLast7d}</option>
                <option value="30d">{t.reports.aiLast30d}</option>
                <option value="90d">{t.reports.aiLast90d}</option>
              </select>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadActiveTab()}
              className="cursor-pointer rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 sm:text-sm"
            >
              {t.reports.aiAnalyzeBtn}
            </button>
          </div>

          {loading ? (
            <CardSkeleton count={4} />
          ) : aiAnalysis ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                <p className="text-sm font-semibold text-emerald-950">
                  {aiAnalysis.insights.summary_headline}
                </p>
                <p className="mt-1 text-xs text-emerald-800">
                  {aiAnalysis.metrics.period_start} → {aiAnalysis.metrics.period_end} (IST) •{' '}
                  {aiAnalysis.insights.demand_trend_note}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.dashboard.todaySales}</p>
                  <p className="mt-1 text-lg font-bold text-emerald-800">
                    {formatInr(aiAnalysis.metrics.total_sales)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.dashboard.todayCredit}</p>
                  <p className="mt-1 text-lg font-bold text-amber-800">
                    {formatInr(aiAnalysis.metrics.credit_added)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.dashboard.todayCollections}</p>
                  <p className="mt-1 text-lg font-bold text-sky-800">
                    {formatInr(aiAnalysis.metrics.payments_collected)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-600">{t.dashboard.totalOutstanding}</p>
                  <p className="mt-1 text-lg font-bold text-slate-900">
                    {formatInr(aiAnalysis.metrics.total_outstanding)}
                  </p>
                </div>
                <div className="col-span-2 rounded-xl border border-slate-200 bg-white p-4 lg:col-span-1">
                  <p className="text-xs text-slate-600">{t.reports.aiBusiestDay}</p>
                  <p className="mt-1 text-sm font-bold text-slate-900">
                    {aiAnalysis.metrics.busiest_day_label ?? '—'}
                  </p>
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <h2 className="text-sm font-bold text-slate-900">{t.reports.aiTopProducts}</h2>
                  {aiAnalysis.insights.top_products.length === 0 ? (
                    <p className="mt-2 text-sm text-slate-600">
                      {aiAnalysis.insights.data_quality_note ?? t.reports.aiNoProducts}
                    </p>
                  ) : (
                    <ul className="mt-3 space-y-2.5">
                      {aiAnalysis.insights.top_products.map((prod) => (
                        <li
                          key={prod.product_name}
                          className="flex items-start justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 p-2.5"
                        >
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              {prod.product_name}
                            </p>
                            <p className="text-xs text-slate-600">{prod.approx_sales_note}</p>
                          </div>
                          <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 uppercase">
                            {prod.demand_level} • {prod.mention_count}x
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <h2 className="text-sm font-bold text-slate-900">{t.reports.aiTipsTitle}</h2>
                  <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-slate-800">
                    {aiAnalysis.insights.sales_improvement_tips.map((tip, idx) => (
                      <li key={idx}>{tip}</li>
                    ))}
                  </ul>
                  <p className="mt-4 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900">
                    {aiAnalysis.insights.khata_health_note}
                  </p>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default ReportsPage;
