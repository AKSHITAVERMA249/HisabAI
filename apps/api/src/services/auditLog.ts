import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

export interface DbQueryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

export interface DbPoolLike extends DbQueryable {
  connect(): Promise<PoolClient>;
}

export interface AuditLogInput {
  businessId?: string | null;
  actorId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditLogRow {
  id: string;
  business_id: string | null;
  actor_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export async function writeAuditLog(
  executor: DbQueryable,
  input: AuditLogInput,
): Promise<AuditLogRow> {
  const result = await executor.query<AuditLogRow>(
    `INSERT INTO public.audit_logs (
      business_id,
      actor_id,
      action,
      resource_type,
      resource_id,
      metadata
    )
    VALUES ($1, $2, $3, $4, $5, $6::jsonb)
    RETURNING
      id,
      business_id,
      actor_id,
      action,
      resource_type,
      resource_id,
      metadata,
      created_at::text AS created_at`,
    [
      input.businessId ?? null,
      input.actorId ?? null,
      input.action,
      input.resourceType,
      input.resourceId ?? null,
      JSON.stringify(input.metadata ?? {}),
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to persist audit log entry');
  }

  return row;
}

/**
 * Bound helper matching `auditLog(action, resourceType)` for recording audit rows
 * inside or outside an explicit transaction.
 */
export function auditLog(executor: DbQueryable | Pool) {
  return (
    action: string,
    resourceType: string,
    options: Omit<AuditLogInput, 'action' | 'resourceType'> = {},
  ): Promise<AuditLogRow> =>
    writeAuditLog(executor, {
      action,
      resourceType,
      ...options,
    });
}
