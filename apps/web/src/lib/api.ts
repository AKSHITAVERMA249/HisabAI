import type {
  AnalysisPeriod,
  BusinessMembersResponse,
  BusinessRole,
  BusinessSalesAnalysisResponse,
  CreateCustomerBody,
  CreateFatSnfRateBody,
  CreateMilkRateBody,
  CreateTransactionBody,
  CustomerFilter,
  CustomerMonthlyMilkTotal,
  CustomerWithBalance,
  DailySummary,
  DairyDailySummary,
  DairySettings,
  GenerateSettlementBody,
  MeResponse,
  MilkFatSnfRate,
  MilkRate,
  MilkRecord,
  MilkSession,
  MonthlyReport,
  OutstandingReport,
  RecordMilkEntryBody,
  ReverseSettlementBody,
  ReverseTransactionBody,
  SettlementRecord,
  TransactionRecord,
  TransactionType,
  TrendGranularity,
  TrendReport,
  UpdateBusinessBody,
  UpdateCustomerBody,
  UpdateMeBody,
  UserProfile,
} from '@hisabai/shared';
import { webEnv } from '../config/env';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface BusinessSummaryResponse {
  total_outstanding: string;
  customer_count: number;
  today: DailySummary;
}

export interface CustomerListResponse {
  customers: CustomerWithBalance[];
  total: number;
  limit: number;
  offset: number;
}

export interface TransactionListResponse {
  transactions: TransactionRecord[];
  total: number;
  limit: number;
  offset: number;
}

export interface CustomerLedgerStatementResponse {
  customer_id: string;
  from: string | null;
  to: string | null;
  timezone: 'Asia/Kolkata';
  opening_balance: string;
  closing_balance: string;
  current_balance: string;
  entries: Array<{
    id: string;
    transaction_id: string;
    entry_type: 'CREDIT' | 'PAYMENT' | 'ADJUSTMENT' | 'REVERSAL';
    amount: string;
    description: string | null;
    created_at: string;
  }>;
}

export interface TransactionWriteResponse {
  transaction: TransactionRecord;
  ledgerEntry: {
    id: string;
    amount: string;
    entry_type: string;
  } | null;
  balance: string | null;
  deduplicated: boolean;
}

function buildUrl(
  path: string,
  params?: Record<string, string | number | boolean | undefined>,
): string {
  const url = new URL(path, webEnv.VITE_API_BASE_URL);
  if (params) {
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined && val !== '') {
        url.searchParams.set(key, String(val));
      }
    }
  }
  return url.toString();
}

async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH';
    token: string;
    businessId?: string | null;
    body?: unknown;
    params?: Record<string, string | number | boolean | undefined>;
  },
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token}`,
  };
  if (options.businessId) {
    headers['X-Business-Id'] = options.businessId;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(buildUrl(path, options.params), {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (!response.ok) {
    let errCode = 'HTTP_ERROR';
    let errMsg = `Request failed (${response.status})`;
    try {
      const parsed = (await response.json()) as { error?: { code?: string; message?: string } };
      if (parsed.error?.code) {
        errCode = parsed.error.code;
      }
      if (parsed.error?.message) {
        errMsg = parsed.error.message;
      }
    } catch {
      // Ignore JSON parse failures on error responses
    }
    throw new ApiClientError(response.status, errCode, errMsg);
  }

  return (await response.json()) as T;
}

export const apiClient = {
  getMe(token: string): Promise<MeResponse> {
    return apiRequest<MeResponse>('/api/me', { token });
  },

  updateMe(token: string, body: UpdateMeBody): Promise<{ profile: UserProfile }> {
    return apiRequest<{ profile: UserProfile }>('/api/me', {
      method: 'PATCH',
      token,
      body,
    });
  },

  updateBusiness(
    token: string,
    businessId: string,
    body: UpdateBusinessBody,
  ): Promise<{ business: MeResponse['memberships'][number]['business']; role: BusinessRole }> {
    return apiRequest(`/api/businesses/${businessId}`, {
      method: 'PATCH',
      token,
      businessId,
      body,
    });
  },

  getBusinessMembers(token: string, businessId: string): Promise<BusinessMembersResponse> {
    return apiRequest<BusinessMembersResponse>(`/api/businesses/${businessId}/members`, {
      token,
      businessId,
    });
  },

  getBusinessSummary(token: string, businessId: string): Promise<BusinessSummaryResponse> {
    return apiRequest<BusinessSummaryResponse>('/api/ledger/summary', {
      token,
      businessId,
    });
  },

  getCustomers(
    token: string,
    businessId: string,
    query: {
      q?: string;
      include_archived?: boolean;
      filter?: CustomerFilter;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<CustomerListResponse> {
    return apiRequest<CustomerListResponse>('/api/customers', {
      token,
      businessId,
      params: {
        q: query.q,
        include_archived: query.include_archived ? 'true' : undefined,
        filter: query.filter,
        limit: query.limit,
        offset: query.offset,
      },
    });
  },

  getCustomer(
    token: string,
    businessId: string,
    customerId: string,
  ): Promise<{ customer: CustomerWithBalance }> {
    return apiRequest(`/api/customers/${customerId}`, {
      token,
      businessId,
    });
  },

  createCustomer(
    token: string,
    businessId: string,
    body: CreateCustomerBody,
  ): Promise<{ customer: CustomerWithBalance }> {
    return apiRequest('/api/customers', {
      method: 'POST',
      token,
      businessId,
      body,
    });
  },

  updateCustomer(
    token: string,
    businessId: string,
    customerId: string,
    body: UpdateCustomerBody,
  ): Promise<{ customer: CustomerWithBalance }> {
    return apiRequest(`/api/customers/${customerId}`, {
      method: 'PATCH',
      token,
      businessId,
      body,
    });
  },

  getTransactions(
    token: string,
    businessId: string,
    query: {
      customer_id?: string;
      type?: TransactionType;
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<TransactionListResponse> {
    return apiRequest<TransactionListResponse>('/api/transactions', {
      token,
      businessId,
      params: query,
    });
  },

  createTransaction(
    token: string,
    businessId: string,
    body: CreateTransactionBody,
  ): Promise<TransactionWriteResponse> {
    return apiRequest<TransactionWriteResponse>('/api/transactions', {
      method: 'POST',
      token,
      businessId,
      body,
    });
  },

  reverseTransaction(
    token: string,
    businessId: string,
    transactionId: string,
    body: ReverseTransactionBody,
  ): Promise<TransactionWriteResponse> {
    return apiRequest<TransactionWriteResponse>(`/api/transactions/${transactionId}/reverse`, {
      method: 'POST',
      token,
      businessId,
      body,
    });
  },

  getCustomerLedger(
    token: string,
    businessId: string,
    customerId: string,
    query: { from?: string; to?: string } = {},
  ): Promise<CustomerLedgerStatementResponse> {
    return apiRequest<CustomerLedgerStatementResponse>(`/api/ledger/${customerId}`, {
      token,
      businessId,
      params: query,
    });
  },

  getDailyReport(token: string, businessId: string, date?: string): Promise<DailySummary> {
    return apiRequest<DailySummary>('/api/reports/daily', {
      token,
      businessId,
      params: { date },
    });
  },

  getMonthlyReport(token: string, businessId: string, month?: string): Promise<MonthlyReport> {
    return apiRequest<MonthlyReport>('/api/reports/monthly', {
      token,
      businessId,
      params: { month },
    });
  },

  getTrendReport(
    token: string,
    businessId: string,
    granularity: TrendGranularity,
  ): Promise<TrendReport> {
    return apiRequest<TrendReport>('/api/reports/trend', {
      token,
      businessId,
      params: { granularity },
    });
  },

  getOutstandingReport(token: string, businessId: string): Promise<OutstandingReport> {
    return apiRequest<OutstandingReport>('/api/reports/outstanding', {
      token,
      businessId,
    });
  },

  getAiSalesAnalysis(
    token: string,
    businessId: string,
    period: AnalysisPeriod = '7d',
  ): Promise<BusinessSalesAnalysisResponse> {
    return apiRequest<BusinessSalesAnalysisResponse>('/api/reports/ai-analysis', {
      token,
      businessId,
      params: { period },
    });
  },

  async downloadReportPdf(
    token: string,
    businessId: string,
    path: string,
    params?: Record<string, string | undefined>,
  ): Promise<{ blob: Blob; filename: string }> {
    const response = await fetch(buildUrl(path, params), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Business-Id': businessId,
      },
    });
    if (!response.ok) {
      throw new ApiClientError(response.status, 'PDF_ERROR', 'Unable to download PDF report');
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/.exec(disposition);
    const filename = match?.[1] ?? 'hisabai-report.pdf';
    const blob = await response.blob();
    return { blob, filename };
  },

  getDairySettings(token: string, businessId: string): Promise<{ settings: DairySettings }> {
    return apiRequest<{ settings: DairySettings }>('/api/dairy/settings', { token, businessId });
  },

  updateDairySettings(
    token: string,
    businessId: string,
    allowMultipleEntriesPerSession: boolean,
  ): Promise<{ settings: DairySettings }> {
    return apiRequest<{ settings: DairySettings }>('/api/dairy/settings', {
      method: 'PATCH',
      token,
      businessId,
      body: { allow_multiple_entries_per_session: allowMultipleEntriesPerSession },
    });
  },

  listMilkRates(token: string, businessId: string): Promise<{ rates: MilkRate[] }> {
    return apiRequest<{ rates: MilkRate[] }>('/api/dairy/rates', { token, businessId });
  },

  createMilkRate(
    token: string,
    businessId: string,
    body: CreateMilkRateBody,
  ): Promise<{ rate: MilkRate }> {
    return apiRequest<{ rate: MilkRate }>('/api/dairy/rates', {
      method: 'POST',
      token,
      businessId,
      body,
    });
  },

  listFatSnfRates(token: string, businessId: string): Promise<{ rates: MilkFatSnfRate[] }> {
    return apiRequest<{ rates: MilkFatSnfRate[] }>('/api/dairy/rate-chart', { token, businessId });
  },

  createFatSnfRate(
    token: string,
    businessId: string,
    body: CreateFatSnfRateBody,
  ): Promise<{ rate: MilkFatSnfRate }> {
    return apiRequest<{ rate: MilkFatSnfRate }>('/api/dairy/rate-chart', {
      method: 'POST',
      token,
      businessId,
      body,
    });
  },

  listMilkRecords(
    token: string,
    businessId: string,
    query?: {
      date?: string;
      from?: string;
      to?: string;
      session?: MilkSession;
      customer_id?: string;
    },
  ): Promise<{ records: MilkRecord[] }> {
    return apiRequest<{ records: MilkRecord[] }>('/api/dairy/records', {
      token,
      businessId,
      params: query,
    });
  },

  recordMilkEntry(
    token: string,
    businessId: string,
    body: RecordMilkEntryBody,
  ): Promise<{ record: MilkRecord; deduplicated: boolean }> {
    return apiRequest<{ record: MilkRecord; deduplicated: boolean }>('/api/dairy/records', {
      method: 'POST',
      token,
      businessId,
      body,
    });
  },

  getDairySummary(
    token: string,
    businessId: string,
    date?: string,
  ): Promise<{ summary: DairyDailySummary }> {
    return apiRequest<{ summary: DairyDailySummary }>('/api/dairy/summary', {
      token,
      businessId,
      params: { date },
    });
  },

  getDairyMonthly(
    token: string,
    businessId: string,
    month?: string,
  ): Promise<{
    month: string;
    period_start: string;
    period_end: string;
    customers: CustomerMonthlyMilkTotal[];
  }> {
    return apiRequest('/api/dairy/monthly', {
      token,
      businessId,
      params: { month },
    });
  },

  listSettlements(
    token: string,
    businessId: string,
    customerId?: string,
  ): Promise<{ settlements: SettlementRecord[] }> {
    return apiRequest<{ settlements: SettlementRecord[] }>('/api/dairy/settlements', {
      token,
      businessId,
      params: { customer_id: customerId },
    });
  },

  generateSettlement(
    token: string,
    businessId: string,
    body: GenerateSettlementBody,
  ): Promise<{ settlement: SettlementRecord; deduplicated: boolean }> {
    return apiRequest<{ settlement: SettlementRecord; deduplicated: boolean }>(
      '/api/dairy/settlements',
      {
        method: 'POST',
        token,
        businessId,
        body,
      },
    );
  },

  reverseSettlement(
    token: string,
    businessId: string,
    settlementId: string,
    body: ReverseSettlementBody,
  ): Promise<{ settlement: SettlementRecord }> {
    return apiRequest<{ settlement: SettlementRecord }>(
      `/api/dairy/settlements/${settlementId}/reverse`,
      {
        method: 'POST',
        token,
        businessId,
        body,
      },
    );
  },
};

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
