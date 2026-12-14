import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CustomerMonthlyMilkTotal,
  CustomerWithBalance,
  DairyDailySummary,
  DairySettings,
  MilkFatSnfRate,
  MilkRate,
  MilkRecord,
  MilkSession,
  SettlementRecord,
} from '@hisabai/shared';
import { CardSkeleton } from '../components/Skeleton';
import { ApiClientError, apiClient, triggerBlobDownload } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatInr, getCurrentIstMonthString, getTodayIstDateString } from '../lib/format';
import { useI18n } from '../lib/i18n';

type DairyTab = 'grid' | 'monthly' | 'rates' | 'settlements';

function makeClientKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function DairyPage() {
  const auth = useAuth();
  const { lang } = useI18n();
  const token = auth.accessToken;
  const business = auth.activeMembership?.business;
  const businessId = business?.id;
  const role = auth.role;
  const canManage = role === 'owner' || role === 'manager';

  const [tab, setTab] = useState<DairyTab>('grid');
  const [selectedDate, setSelectedDate] = useState(getTodayIstDateString);
  const [selectedMonth, setSelectedMonth] = useState(getCurrentIstMonthString);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [customers, setCustomers] = useState<CustomerWithBalance[]>([]);
  const [records, setRecords] = useState<MilkRecord[]>([]);
  const [summary, setSummary] = useState<DairyDailySummary | null>(null);
  const [monthlyTotals, setMonthlyTotals] = useState<{
    period_start: string;
    period_end: string;
    customers: CustomerMonthlyMilkTotal[];
  } | null>(null);
  const [rates, setRates] = useState<MilkRate[]>([]);
  const [fatSnfRates, setFatSnfRates] = useState<MilkFatSnfRate[]>([]);
  const [settings, setSettings] = useState<DairySettings | null>(null);
  const [settlements, setSettlements] = useState<SettlementRecord[]>([]);

  // Cell input state keyed by `${customerId}:${session}`
  const [gridQty, setGridQty] = useState<Record<string, string>>({});
  const [gridFat, setGridFat] = useState<Record<string, string>>({});
  const [gridSnf, setGridSnf] = useState<Record<string, string>>({});
  const [savingCell, setSavingCell] = useState<string | null>(null);

  // Rate forms
  const [newRate, setNewRate] = useState('60.00');
  const [newRateEffectiveFrom, setNewRateEffectiveFrom] = useState(getTodayIstDateString);
  const [tierMinFat, setTierMinFat] = useState('4.00');
  const [tierMaxFat, setTierMaxFat] = useState('5.50');
  const [tierRate, setTierRate] = useState('64.00');
  const [tierEffectiveFrom, setTierEffectiveFrom] = useState(getTodayIstDateString);

  // Settlement form
  const [settleCustomerId, setSettleCustomerId] = useState('');
  const [settleStart, setSettleStart] = useState(() => `${getCurrentIstMonthString()}-01`);
  const [settleEnd, setSettleEnd] = useState(getTodayIstDateString);
  const [settleDeductions, setSettleDeductions] = useState('0.00');
  const [submittingSettlement, setSubmittingSettlement] = useState(false);

  const isDairyBusiness = business?.business_type === 'dairy';

  const loadData = useCallback(async () => {
    if (!token || !businessId || !isDairyBusiness) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const [custRes, recRes, sumRes, monthRes, ratesRes, chartRes, settingsRes, settlementsRes] =
        await Promise.all([
          apiClient.getCustomers(token, businessId, { limit: 100 }),
          apiClient.listMilkRecords(token, businessId, { date: selectedDate }),
          apiClient.getDairySummary(token, businessId, selectedDate),
          apiClient.getDairyMonthly(token, businessId, selectedMonth),
          apiClient.listMilkRates(token, businessId),
          apiClient.listFatSnfRates(token, businessId),
          apiClient.getDairySettings(token, businessId),
          apiClient.listSettlements(token, businessId),
        ]);

      setCustomers(custRes.customers);
      if (custRes.customers[0]) {
        setSettleCustomerId((prev) => prev || custRes.customers[0]!.id);
      }
      setRecords(recRes.records);
      setSummary(sumRes.summary);
      setMonthlyTotals({
        period_start: monthRes.period_start,
        period_end: monthRes.period_end,
        customers: monthRes.customers,
      });
      setRates(ratesRes.rates);
      setFatSnfRates(chartRes.rates);
      setSettings(settingsRes.settings);
      setSettlements(settlementsRes.settlements);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Dairy data load karne mein samasya aayi',
      );
    } finally {
      setLoading(false);
    }
  }, [token, businessId, isDairyBusiness, selectedDate, selectedMonth]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const recordsByCell = useMemo(() => {
    const map = new Map<string, MilkRecord[]>();
    for (const rec of records) {
      const key = `${rec.customer_id}:${rec.session}`;
      const existing = map.get(key) ?? [];
      existing.push(rec);
      map.set(key, existing);
    }
    return map;
  }, [records]);

  const activeRateForDate = useMemo(() => {
    return rates.find((r) => r.effective_from <= selectedDate)?.rate ?? null;
  }, [rates, selectedDate]);

  async function handleSaveCell(customerId: string, session: MilkSession) {
    if (!token || !businessId) return;
    const cellKey = `${customerId}:${session}`;
    const qty = gridQty[cellKey]?.trim();
    if (!qty) return;

    setSavingCell(cellKey);
    setError(null);
    setFeedback(null);
    try {
      await apiClient.recordMilkEntry(token, businessId, {
        customer_id: customerId,
        record_date: selectedDate,
        session,
        quantity_litres: qty,
        ...(gridFat[cellKey]?.trim() ? { fat: gridFat[cellKey]!.trim() } : {}),
        ...(gridSnf[cellKey]?.trim() ? { snf: gridSnf[cellKey]!.trim() } : {}),
        idempotency_key: makeClientKey(`milk-${customerId}-${session}`),
      });
      setGridQty((prev) => ({ ...prev, [cellKey]: '' }));
      setGridFat((prev) => ({ ...prev, [cellKey]: '' }));
      setGridSnf((prev) => ({ ...prev, [cellKey]: '' }));
      setFeedback(lang === 'en' ? 'Milk entry saved.' : 'Doodh entry save ho gayi.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Entry save nahi ho saki');
    } finally {
      setSavingCell(null);
    }
  }

  async function handleAddRate(event: React.FormEvent) {
    event.preventDefault();
    if (!token || !businessId) return;
    setError(null);
    setFeedback(null);
    try {
      await apiClient.createMilkRate(token, businessId, {
        rate: newRate,
        effective_from: newRateEffectiveFrom,
      });
      setFeedback(lang === 'en' ? 'Milk rate saved.' : 'Naya milk rate save ho gaya.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Rate save nahi ho saka');
    }
  }

  async function handleAddFatSnfTier(event: React.FormEvent) {
    event.preventDefault();
    if (!token || !businessId) return;
    setError(null);
    setFeedback(null);
    try {
      await apiClient.createFatSnfRate(token, businessId, {
        min_fat: tierMinFat,
        max_fat: tierMaxFat,
        min_snf: '0.00',
        max_snf: '99.99',
        rate: tierRate,
        effective_from: tierEffectiveFrom,
      });
      setFeedback(lang === 'en' ? 'Fat/SNF chart tier added.' : 'Fat/SNF chart rule save ho gaya.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Chart tier save nahi ho saka');
    }
  }

  async function handleToggleMultiEntry() {
    if (!token || !businessId || !settings) return;
    setError(null);
    try {
      await apiClient.updateDairySettings(
        token,
        businessId,
        !settings.allow_multiple_entries_per_session,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Settings update nahi ho saki');
    }
  }

  async function handleGenerateSettlement(event: React.FormEvent) {
    event.preventDefault();
    if (!token || !businessId || !settleCustomerId) return;
    setSubmittingSettlement(true);
    setError(null);
    setFeedback(null);
    try {
      await apiClient.generateSettlement(token, businessId, {
        customer_id: settleCustomerId,
        period_start: settleStart,
        period_end: settleEnd,
        deductions: settleDeductions || '0.00',
        idempotency_key: makeClientKey('settle'),
      });
      setFeedback(lang === 'en' ? 'Settlement generated.' : 'Hisab settlement ban gaya.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Settlement fail hua');
    } finally {
      setSubmittingSettlement(false);
    }
  }

  async function handleReverseSettlement(settlementId: string) {
    if (!token || !businessId) return;
    setError(null);
    setFeedback(null);
    try {
      await apiClient.reverseSettlement(token, businessId, settlementId, {
        reason: 'Dashboard correction',
        idempotency_key: makeClientKey('settle-rev'),
      });
      setFeedback(lang === 'en' ? 'Settlement reversed.' : 'Settlement reverse ho gaya.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Settlement reverse nahi ho saka');
    }
  }

  async function handleDownloadSettlementPdf(settlementId: string) {
    if (!token || !businessId) return;
    try {
      const { blob, filename } = await apiClient.downloadReportPdf(
        token,
        businessId,
        `/api/dairy/settlements/${settlementId}/pdf`,
      );
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'PDF download nahi ho saka');
    }
  }

  if (!isDairyBusiness && !auth.loading) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        {lang === 'en'
          ? 'Dairy features are only available for dairy-type businesses. Switch to a dairy business from the top selector.'
          : 'Yeh page sirf Dairy business ke liye hai. Upar dropdown se apna Dairy business chunein.'}
      </div>
    );
  }

  if (loading && !summary) {
    return <CardSkeleton count={4} />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {lang === 'en' ? 'Dairy Collection & Settlements' : 'Doodh Hisab aur Settlement'}
          </h1>
          <p className="text-xs text-slate-500">
            {activeRateForDate
              ? `${lang === 'en' ? 'Active rate' : 'Aaj ka rate'}: ${formatInr(activeRateForDate)}/L`
              : lang === 'en'
                ? 'Set a milk rate to start recording'
                : 'Doodh likhne ke liye pehle rate set karein'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="dairy-date" className="text-xs font-medium text-slate-600">
            {lang === 'en' ? 'Date' : 'Tarikh'}
          </label>
          <input
            id="dairy-date"
            type="date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          />
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          {feedback}
        </div>
      )}

      {/* Daily Summary KPI Strip */}
      {summary && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">
              {lang === 'en' ? 'Morning Session' : 'Subah (Morning)'}
            </p>
            <p className="mt-1 text-lg font-bold text-slate-900">{summary.morning_litres} L</p>
            <p className="text-xs text-emerald-700">{formatInr(summary.morning_amount)}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">
              {lang === 'en' ? 'Evening Session' : 'Shaam (Evening)'}
            </p>
            <p className="mt-1 text-lg font-bold text-slate-900">{summary.evening_litres} L</p>
            <p className="text-xs text-emerald-700">{formatInr(summary.evening_amount)}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">
              {lang === 'en' ? 'Total Litres Today' : 'Aaj Kul Doodh'}
            </p>
            <p className="mt-1 text-lg font-bold text-slate-900">{summary.total_litres} L</p>
            <p className="text-xs text-slate-500">
              {summary.customer_count} {lang === 'en' ? 'members' : 'members'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">
              {lang === 'en' ? 'Total Value' : 'Kul Rakam'}
            </p>
            <p className="mt-1 text-lg font-bold text-emerald-800">
              {formatInr(summary.total_amount)}
            </p>
            <p className="text-xs text-slate-500">
              {summary.record_count} {lang === 'en' ? 'entries' : 'entries'}
            </p>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {(
          [
            ['grid', lang === 'en' ? 'Entry Grid' : 'Milk Entry Grid'],
            ['monthly', lang === 'en' ? 'Monthly Totals' : 'Mahine Ka Hisab'],
            ['rates', lang === 'en' ? 'Rates & Settings' : 'Rates aur Settings'],
            ['settlements', lang === 'en' ? 'Settlements' : 'Settlement'],
          ] as Array<[DairyTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-sm font-medium transition ${
              tab === key
                ? 'bg-emerald-700 text-white'
                : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Customer x Session Entry Grid */}
      {tab === 'grid' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">{lang === 'en' ? 'Customer' : 'Member / Grahak'}</th>
                <th className="px-4 py-3">{lang === 'en' ? 'Morning (L)' : 'Subah (Morning)'}</th>
                <th className="px-4 py-3">{lang === 'en' ? 'Evening (L)' : 'Shaam (Evening)'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {customers.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-4 py-6 text-center text-slate-500">
                    {lang === 'en'
                      ? 'Add customers first to record daily milk.'
                      : 'Doodh likhne ke liye pehle Grahak/Member jodein.'}
                  </td>
                </tr>
              ) : (
                customers.map((customer) => (
                  <tr key={customer.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{customer.name}</td>
                    {(['morning', 'evening'] as const).map((session) => {
                      const cellKey = `${customer.id}:${session}`;
                      const existing = recordsByCell.get(cellKey) ?? [];
                      const allowMulti = Boolean(settings?.allow_multiple_entries_per_session);
                      const canAddMore = existing.length === 0 || allowMulti;

                      return (
                        <td key={session} className="px-4 py-3 align-top">
                          {existing.length > 0 && (
                            <div className="mb-1.5 space-y-1">
                              {existing.map((rec) => (
                                <div
                                  key={rec.id}
                                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-900"
                                >
                                  <span>{rec.quantity_litres} L</span>
                                  <span>•</span>
                                  <span>{formatInr(rec.total_amount)}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          {canAddMore && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="number"
                                step="0.01"
                                min="0.01"
                                aria-label={`${customer.name} ${session} litres`}
                                placeholder="Litres"
                                value={gridQty[cellKey] ?? ''}
                                onChange={(e) =>
                                  setGridQty((prev) => ({ ...prev, [cellKey]: e.target.value }))
                                }
                                className="w-20 rounded-md border border-slate-300 px-2 py-1 text-xs"
                              />
                              <input
                                type="number"
                                step="0.1"
                                min="0"
                                aria-label={`${customer.name} ${session} fat`}
                                placeholder="Fat"
                                value={gridFat[cellKey] ?? ''}
                                onChange={(e) =>
                                  setGridFat((prev) => ({ ...prev, [cellKey]: e.target.value }))
                                }
                                className="w-16 rounded-md border border-slate-300 px-2 py-1 text-xs"
                              />
                              <button
                                type="button"
                                disabled={savingCell === cellKey || !gridQty[cellKey]?.trim()}
                                onClick={() => void handleSaveCell(customer.id, session)}
                                className="cursor-pointer rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50"
                              >
                                {savingCell === cellKey
                                  ? '...'
                                  : lang === 'en'
                                    ? 'Save'
                                    : 'Likhein'}
                              </button>
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 2: Customer-wise Monthly Totals */}
      {tab === 'monthly' && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <label htmlFor="dairy-month" className="text-sm font-medium text-slate-700">
              {lang === 'en' ? 'Month' : 'Mahina'}
            </label>
            <input
              id="dairy-month"
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
            />
            {monthlyTotals && (
              <span className="text-xs text-slate-500">
                {monthlyTotals.period_start} → {monthlyTotals.period_end}
              </span>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-3">{lang === 'en' ? 'Customer' : 'Member'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Morning (L)' : 'Subah (L)'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Evening (L)' : 'Shaam (L)'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Total (L)' : 'Kul (L)'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Total Amount' : 'Kul Rakam'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {!monthlyTotals || monthlyTotals.customers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      {lang === 'en'
                        ? 'No milk records for this month.'
                        : 'Is mahine koi record nahi hai.'}
                    </td>
                  </tr>
                ) : (
                  monthlyTotals.customers.map((row) => (
                    <tr key={row.customer_id}>
                      <td className="px-4 py-3 font-medium text-slate-900">{row.customer_name}</td>
                      <td className="px-4 py-3">{row.morning_litres}</td>
                      <td className="px-4 py-3">{row.evening_litres}</td>
                      <td className="px-4 py-3 font-semibold">{row.total_litres}</td>
                      <td className="px-4 py-3 font-semibold text-emerald-800">
                        {formatInr(row.total_amount)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Rates & Settings */}
      {tab === 'rates' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="text-base font-bold text-slate-900">
              {lang === 'en' ? 'Flat Rate Schedule' : 'Doodh Rate (Effective Date)'}
            </h2>
            {canManage && (
              <form onSubmit={(e) => void handleAddRate(e)} className="flex flex-wrap gap-2">
                <input
                  type="number"
                  step="0.01"
                  aria-label="Milk rate per litre"
                  value={newRate}
                  onChange={(e) => setNewRate(e.target.value)}
                  placeholder="Rate (₹/L)"
                  className="w-28 rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                />
                <input
                  type="date"
                  aria-label="Effective from"
                  value={newRateEffectiveFrom}
                  onChange={(e) => setNewRateEffectiveFrom(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                />
                <button
                  type="submit"
                  className="cursor-pointer rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white"
                >
                  {lang === 'en' ? 'Set Rate' : 'Rate Save Karein'}
                </button>
              </form>
            )}
            <ul className="divide-y divide-slate-100 text-sm">
              {rates.map((r) => (
                <li key={r.id} className="flex justify-between py-2">
                  <span>{r.effective_from}</span>
                  <span className="font-semibold">{formatInr(r.rate)} / L</span>
                </li>
              ))}
            </ul>

            <div className="border-t border-slate-200 pt-3">
              <label className="flex items-center justify-between text-sm">
                <span>
                  {lang === 'en'
                    ? 'Allow multiple entries per session'
                    : 'Ek session mein multiple entries allow karein'}
                </span>
                <input
                  type="checkbox"
                  disabled={!canManage}
                  checked={Boolean(settings?.allow_multiple_entries_per_session)}
                  onChange={() => void handleToggleMultiEntry()}
                />
              </label>
            </div>
          </div>

          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="text-base font-bold text-slate-900">
              {lang === 'en' ? 'Optional Fat/SNF Rate Chart' : 'Fat/SNF Rate Chart (Optional)'}
            </h2>
            {canManage && (
              <form
                onSubmit={(e) => void handleAddFatSnfTier(e)}
                className="grid grid-cols-2 gap-2"
              >
                <input
                  type="number"
                  step="0.01"
                  placeholder="Min Fat"
                  value={tierMinFat}
                  onChange={(e) => setTierMinFat(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                />
                <input
                  type="number"
                  step="0.01"
                  placeholder="Max Fat"
                  value={tierMaxFat}
                  onChange={(e) => setTierMaxFat(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                />
                <input
                  type="number"
                  step="0.01"
                  placeholder="Rate (₹/L)"
                  value={tierRate}
                  onChange={(e) => setTierRate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                />
                <input
                  type="date"
                  value={tierEffectiveFrom}
                  onChange={(e) => setTierEffectiveFrom(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                />
                <button
                  type="submit"
                  className="col-span-2 cursor-pointer rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white"
                >
                  {lang === 'en' ? 'Add Chart Rule' : 'Chart Rule Jodein'}
                </button>
              </form>
            )}
            <ul className="divide-y divide-slate-100 text-sm">
              {fatSnfRates.map((tier) => (
                <li key={tier.id} className="flex justify-between py-2">
                  <span>
                    Fat {tier.min_fat}–{tier.max_fat}% ({tier.effective_from})
                  </span>
                  <span className="font-semibold">{formatInr(tier.rate)}/L</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Tab 4: Monthly Settlements & PDF */}
      {tab === 'settlements' && (
        <div className="space-y-6">
          {canManage && (
            <form
              onSubmit={(e) => void handleGenerateSettlement(e)}
              className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-5"
            >
              <select
                aria-label="Settlement customer"
                value={settleCustomerId}
                onChange={(e) => setSettleCustomerId(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <input
                type="date"
                aria-label="Period start"
                value={settleStart}
                onChange={(e) => setSettleStart(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
              />
              <input
                type="date"
                aria-label="Period end"
                value={settleEnd}
                onChange={(e) => setSettleEnd(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
              />
              <input
                type="number"
                step="0.01"
                min="0"
                aria-label="Deductions"
                placeholder="Deductions ₹"
                value={settleDeductions}
                onChange={(e) => setSettleDeductions(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
              />
              <button
                type="submit"
                disabled={submittingSettlement || !settleCustomerId}
                className="cursor-pointer rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                {submittingSettlement
                  ? '...'
                  : lang === 'en'
                    ? 'Generate Settlement'
                    : 'Settlement Banayein'}
              </button>
            </form>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-3">{lang === 'en' ? 'Customer' : 'Member'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Period' : 'Avadhi'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Milk' : 'Doodh'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Advances' : 'Advance'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Deductions' : 'Katoti'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Net Payable' : 'Net Hisab'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Status' : 'Status'}</th>
                  <th className="px-4 py-3">{lang === 'en' ? 'Actions' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {settlements.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                      {lang === 'en'
                        ? 'No settlements generated yet.'
                        : 'Abhi koi settlement nahi bana hai.'}
                    </td>
                  </tr>
                ) : (
                  settlements.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-3 font-medium text-slate-900">{s.customer_name}</td>
                      <td className="px-4 py-3 text-xs">
                        {s.period_start} → {s.period_end}
                      </td>
                      <td className="px-4 py-3">{formatInr(s.total_milk_amount)}</td>
                      <td className="px-4 py-3">{formatInr(s.advances)}</td>
                      <td className="px-4 py-3">{formatInr(s.deductions)}</td>
                      <td className="px-4 py-3 font-bold text-emerald-800">
                        {formatInr(s.net_payable)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                            s.status === 'generated'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {s.status}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleDownloadSettlementPdf(s.id)}
                            className="cursor-pointer rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            PDF
                          </button>
                          {canManage && s.status === 'generated' && (
                            <button
                              type="button"
                              onClick={() => void handleReverseSettlement(s.id)}
                              className="cursor-pointer rounded-md border border-rose-300 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                            >
                              {lang === 'en' ? 'Reverse' : 'Reverse'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
