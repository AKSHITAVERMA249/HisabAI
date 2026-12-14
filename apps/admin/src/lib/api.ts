import type {
  BusinessStatus,
  BusinessType,
  CreateSupportGrantBody,
  CustomerWithBalance,
  DbStatus,
  PlatformAdminProfile,
  PlatformAdminRole,
  SupportAccessGrant,
  TransactionRecord,
} from '@hisabai/shared';
import { adminEnv } from '../config/env';

export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface AdminOverviewResponse {
  businesses: { total: number; active: number; trial: number; suspended: number };
  users: { total: number; disabled: number };
  transactions: { total: number; last_24h: number };
  whatsapp: { total: number; received: number; processing: number; done: number; failed: number };
  ai: {
    total_calls: number;
    failed_calls: number;
    total_input_tokens: number;
    total_output_tokens: number;
    estimated_cost_usd: number;
  };
  health: DbStatus;
}

export interface AdminTenantItem {
  id: string;
  name: string;
  business_type: BusinessType;
  status: BusinessStatus;
  created_at: string;
  owner_name: string | null;
  owner_phone: string | null;
  onboarding_state: string;
  customer_count: number;
  transaction_count: number;
  whatsapp_message_count: number;
  ai_tokens_used: number;
}

export interface AdminUserItem {
  id: string;
  phone_e164: string;
  name: string | null;
  language: string;
  disabled_at: string | null;
  created_at: string;
  business_count: number;
}

export interface AdminAiLogItem {
  id: string;
  business_id: string;
  business_name: string | null;
  intent: string | null;
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  status: string;
  latency_ms: number;
  created_at: string;
}

export interface AdminWhatsAppMessageItem {
  id: string;
  business_id: string | null;
  business_name: string | null;
  sender_phone: string;
  message_id: string;
  message_type: string;
  processing_status: string;
  error: string | null;
  created_at: string;
}

export interface AdminAuditLogItem {
  id: string;
  business_id: string | null;
  business_name: string | null;
  actor_id: string | null;
  actor_phone: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AdminListMember {
  id: string;
  user_id: string;
  role: PlatformAdminRole;
  is_active: boolean;
  created_at: string;
  name: string | null;
  phone_e164: string | null;
}

function buildUrl(path: string, params?: Record<string, string | number | undefined>): string {
  const url = new URL(path, adminEnv.VITE_API_BASE_URL);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }
  return url.toString();
}

async function adminRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    token: string;
    body?: unknown;
    params?: Record<string, string | number | undefined>;
  },
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token}`,
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(buildUrl(path, options.params), {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    let code = 'HTTP_ERROR';
    let message = `Request failed (${res.status})`;
    try {
      const parsed = (await res.json()) as { error?: { code?: string; message?: string } };
      if (parsed.error?.code) code = parsed.error.code;
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      // Ignore invalid error JSON
    }
    throw new AdminApiError(res.status, code, message);
  }

  return (await res.json()) as T;
}

export const adminApi = {
  getMe(token: string): Promise<{
    admin: PlatformAdminProfile;
    user: { id: string; email: string | null; phone: string | null };
  }> {
    return adminRequest('/api/admin/me', { token });
  },

  getOverview(token: string): Promise<AdminOverviewResponse> {
    return adminRequest('/api/admin/overview', { token });
  },

  getTenants(
    token: string,
    query: {
      q?: string;
      status?: BusinessStatus;
      business_type?: BusinessType;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<{ tenants: AdminTenantItem[]; total: number; limit: number; offset: number }> {
    return adminRequest('/api/admin/tenants', { token, params: query });
  },

  suspendTenant(
    token: string,
    businessId: string,
    reason?: string,
  ): Promise<{ business: unknown }> {
    return adminRequest(`/api/admin/tenants/${businessId}/suspend`, {
      method: 'POST',
      token,
      body: reason ? { reason } : {},
    });
  },

  activateTenant(
    token: string,
    businessId: string,
    reason?: string,
  ): Promise<{ business: unknown }> {
    return adminRequest(`/api/admin/tenants/${businessId}/activate`, {
      method: 'POST',
      token,
      body: reason ? { reason } : {},
    });
  },

  inspectTenantCustomers(
    token: string,
    businessId: string,
    query: { q?: string; limit?: number; offset?: number } = {},
  ): Promise<{
    business_name: string;
    grant: SupportAccessGrant;
    customers: CustomerWithBalance[];
    total: number;
  }> {
    return adminRequest(`/api/admin/tenants/${businessId}/customers`, { token, params: query });
  },

  inspectTenantLedger(
    token: string,
    businessId: string,
    query: { customer_id?: string; limit?: number; offset?: number } = {},
  ): Promise<{
    business_name: string;
    grant: SupportAccessGrant;
    transactions: TransactionRecord[];
    total: number;
  }> {
    return adminRequest(`/api/admin/tenants/${businessId}/ledger`, { token, params: query });
  },

  getUsers(
    token: string,
    query: { q?: string; limit?: number; offset?: number } = {},
  ): Promise<{ users: AdminUserItem[]; total: number; limit: number; offset: number }> {
    return adminRequest('/api/admin/users', { token, params: query });
  },

  disableUser(token: string, userId: string, reason: string): Promise<{ user: AdminUserItem }> {
    return adminRequest(`/api/admin/users/${userId}/disable`, {
      method: 'POST',
      token,
      body: { reason },
    });
  },

  enableUser(token: string, userId: string, reason?: string): Promise<{ user: AdminUserItem }> {
    return adminRequest(`/api/admin/users/${userId}/enable`, {
      method: 'POST',
      token,
      body: reason ? { reason } : {},
    });
  },

  getAiMonitoring(
    token: string,
    query: { status?: string; limit?: number; offset?: number } = {},
  ): Promise<{
    summary: AdminOverviewResponse['ai'] & { validation_failed_calls: number };
    logs: AdminAiLogItem[];
    total: number;
  }> {
    return adminRequest('/api/admin/ai', { token, params: query });
  },

  getWhatsAppMonitoring(
    token: string,
    query: { status?: string; q?: string; limit?: number; offset?: number } = {},
  ): Promise<{
    stats: AdminOverviewResponse['whatsapp'];
    messages: AdminWhatsAppMessageItem[];
    total: number;
  }> {
    return adminRequest('/api/admin/whatsapp', { token, params: query });
  },

  getAuditLogs(
    token: string,
    query: {
      business_id?: string;
      action?: string;
      resource_type?: string;
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<{ logs: AdminAuditLogItem[]; total: number }> {
    return adminRequest('/api/admin/audit-logs', { token, params: query });
  },

  getPlatformAdmins(token: string): Promise<{ admins: AdminListMember[] }> {
    return adminRequest('/api/admin/admins', { token });
  },

  getGrants(token: string): Promise<{ grants: SupportAccessGrant[] }> {
    return adminRequest('/api/admin/grants', { token });
  },

  createGrant(token: string, body: CreateSupportGrantBody): Promise<{ grant: SupportAccessGrant }> {
    return adminRequest('/api/admin/grants', { method: 'POST', token, body });
  },

  revokeGrant(token: string, grantId: string): Promise<{ grant: SupportAccessGrant }> {
    return adminRequest(`/api/admin/grants/${grantId}/revoke`, { method: 'POST', token, body: {} });
  },
};
