import crypto from 'node:crypto';
import {
  formatPaiseToDecimal,
  parseDecimalToPaise,
  type PaymentRequestStatus,
} from '@hisabai/shared';
import type { Logger } from '../../lib/logger.js';
import { AppError } from '../../middleware/errorHandler.js';
import { writeAuditLog, type DbPoolLike } from '../../services/auditLog.js';
import type { createLedgerService } from '../khata/ledgerService.js';
import type { PaymentProvider } from './types.js';

export interface PaymentServiceDeps {
  pool: DbPoolLike;
  paymentProvider: PaymentProvider;
  checkoutEnabled?: boolean;
  ledgerService: ReturnType<typeof createLedgerService>;
  logger?: Logger;
  now?: () => Date;
}

export interface MerchantPaymentAccountRow {
  id: string;
  business_id: string;
  provider: string;
  provider_account_id: string;
  kyc_status: 'pending' | 'verified' | 'rejected';
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PaymentRequestRow {
  id: string;
  business_id: string;
  customer_id: string;
  merchant_account_id: string;
  provider: string;
  provider_link_id: string | null;
  payment_url: string | null;
  amount_requested: string;
  amount_paid: string;
  currency: string;
  status: PaymentRequestStatus;
  idempotency_key: string;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export function createPaymentService(deps: PaymentServiceDeps) {
  const { pool, paymentProvider, ledgerService, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());

  return {
    checkoutEnabled: deps.checkoutEnabled !== false,

    async getMerchantAccount(businessId: string): Promise<MerchantPaymentAccountRow | null> {
      const res = await pool.query<MerchantPaymentAccountRow>(
        `SELECT
           id,
           business_id,
           provider,
           provider_account_id,
           kyc_status,
           is_active,
           created_at::text AS created_at,
           updated_at::text AS updated_at
         FROM public.merchant_payment_accounts
         WHERE business_id = $1
         LIMIT 1`,
        [businessId],
      );
      return res.rows[0] ?? null;
    },

    async upsertMerchantAccount(params: {
      businessId: string;
      actorId: string;
      provider: string;
      providerAccountId: string;
      kycStatus: 'pending' | 'verified' | 'rejected';
      isActive: boolean;
    }): Promise<MerchantPaymentAccountRow> {
      const nowIso = nowFn().toISOString();
      const res = await pool.query<MerchantPaymentAccountRow>(
        `INSERT INTO public.merchant_payment_accounts (
           business_id,
           provider,
           provider_account_id,
           kyc_status,
           is_active,
           created_at,
           updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         ON CONFLICT (business_id) DO UPDATE
         SET
           provider = EXCLUDED.provider,
           provider_account_id = EXCLUDED.provider_account_id,
           kyc_status = EXCLUDED.kyc_status,
           is_active = EXCLUDED.is_active,
           updated_at = EXCLUDED.updated_at
         RETURNING
           id,
           business_id,
           provider,
           provider_account_id,
           kyc_status,
           is_active,
           created_at::text AS created_at,
           updated_at::text AS updated_at`,
        [
          params.businessId,
          params.provider,
          params.providerAccountId,
          params.kycStatus,
          params.isActive,
          nowIso,
        ],
      );

      const account = res.rows[0]!;
      await writeAuditLog(pool, {
        businessId: params.businessId,
        actorId: params.actorId,
        action: 'payment.merchant_account_updated',
        resourceType: 'merchant_payment_account',
        resourceId: account.id,
        metadata: {
          provider: account.provider,
          providerAccountId: account.provider_account_id,
          kycStatus: account.kyc_status,
          isActive: account.is_active,
        },
      });

      return account;
    },

    async createPaymentRequest(params: {
      businessId: string;
      customerId: string;
      actorId?: string | null;
      amount?: string;
      idempotencyKey: string;
    }): Promise<PaymentRequestRow> {
      if (!this.checkoutEnabled) {
        throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Payment checkout is unavailable');
      }
      const existing = await pool.query<PaymentRequestRow>(
        `SELECT
           id, business_id, customer_id, merchant_account_id, provider,
           provider_link_id, payment_url,
           amount_requested::numeric(14,2)::text AS amount_requested,
           amount_paid::numeric(14,2)::text AS amount_paid,
           currency, status, idempotency_key,
           expires_at::text AS expires_at,
           created_at::text AS created_at,
           updated_at::text AS updated_at
         FROM public.payment_requests
         WHERE business_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [params.businessId, params.idempotencyKey],
      );
      if (existing.rows[0]) {
        return existing.rows[0];
      }

      const [account, balanceRes, custRes] = await Promise.all([
        this.getMerchantAccount(params.businessId),
        ledgerService.getBalance(params.businessId, params.customerId),
        pool.query<{ name: string; phone: string | null }>(
          `SELECT name, phone FROM public.customers WHERE business_id = $1 AND id = $2 LIMIT 1`,
          [params.businessId, params.customerId],
        ),
      ]);

      if (!account || !account.is_active || account.kyc_status !== 'verified') {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Verified active merchant payment account is required',
        );
      }

      const customer = custRes.rows[0];
      if (!customer) {
        throw new AppError(404, 'NOT_FOUND', 'Customer not found in this business');
      }

      const duePaise = parseDecimalToPaise(balanceRes.balance, { allowNegative: true }) ?? 0n;
      if (duePaise <= 0n) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Customer has no positive outstanding balance');
      }

      const requestedPaise = params.amount
        ? (parseDecimalToPaise(params.amount, { allowNegative: false }) ?? 0n)
        : duePaise;
      if (requestedPaise <= 0n || requestedPaise > duePaise) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Payment request amount must be > 0 and cannot exceed outstanding balance',
        );
      }

      const formattedAmount = formatPaiseToDecimal(requestedPaise);
      const createdLink = await paymentProvider.createPaymentLink({
        businessId: params.businessId,
        customerId: params.customerId,
        customerName: customer.name,
        customerPhone: customer.phone,
        providerAccountId: account.provider_account_id,
        amount: formattedAmount,
        currency: 'INR',
        idempotencyKey: params.idempotencyKey,
        description: `HisabAI khata payment for ${customer.name}`,
      });

      const nowIso = nowFn().toISOString();
      const inserted = await pool.query<PaymentRequestRow>(
        `INSERT INTO public.payment_requests (
           business_id,
           customer_id,
           merchant_account_id,
           provider,
           provider_link_id,
           payment_url,
           amount_requested,
           amount_paid,
           currency,
           status,
           idempotency_key,
           expires_at,
           created_at,
           updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'INR', 'PENDING', $8, $9, $10, $10)
         ON CONFLICT (business_id, idempotency_key) DO NOTHING
         RETURNING
           id, business_id, customer_id, merchant_account_id, provider,
           provider_link_id, payment_url,
           amount_requested::numeric(14,2)::text AS amount_requested,
           amount_paid::numeric(14,2)::text AS amount_paid,
           currency, status, idempotency_key,
           expires_at::text AS expires_at,
           created_at::text AS created_at,
           updated_at::text AS updated_at`,
        [
          params.businessId,
          params.customerId,
          account.id,
          paymentProvider.name,
          createdLink.providerLinkId,
          createdLink.paymentUrl,
          formattedAmount,
          params.idempotencyKey,
          createdLink.expiresAt.toISOString(),
          nowIso,
        ],
      );

      if (inserted.rows[0]) {
        return inserted.rows[0];
      }

      const retryLookup = await pool.query<PaymentRequestRow>(
        `SELECT
           id, business_id, customer_id, merchant_account_id, provider,
           provider_link_id, payment_url,
           amount_requested::numeric(14,2)::text AS amount_requested,
           amount_paid::numeric(14,2)::text AS amount_paid,
           currency, status, idempotency_key,
           expires_at::text AS expires_at,
           created_at::text AS created_at,
           updated_at::text AS updated_at
         FROM public.payment_requests
         WHERE business_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [params.businessId, params.idempotencyKey],
      );
      return retryLookup.rows[0]!;
    },

    async listPaymentRequests(
      businessId: string,
      customerId?: string,
    ): Promise<PaymentRequestRow[]> {
      const res = await pool.query<PaymentRequestRow>(
        `SELECT
           id, business_id, customer_id, merchant_account_id, provider,
           provider_link_id, payment_url,
           amount_requested::numeric(14,2)::text AS amount_requested,
           amount_paid::numeric(14,2)::text AS amount_paid,
           currency, status, idempotency_key,
           expires_at::text AS expires_at,
           created_at::text AS created_at,
           updated_at::text AS updated_at
         FROM public.payment_requests
         WHERE business_id = $1
           AND ($2::uuid IS NULL OR customer_id = $2)
         ORDER BY created_at DESC`,
        [businessId, customerId ?? null],
      );
      return res.rows;
    },

    async handleWebhook(params: {
      providerName: string;
      rawBody: Buffer | undefined;
      signatureHeader: string | undefined;
      body: unknown;
    }): Promise<{ status: 'processed' | 'duplicate' | 'flagged' | 'ignored'; reason?: string }> {
      if (!this.checkoutEnabled) {
        throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Payment checkout is unavailable');
      }
      if (params.providerName !== paymentProvider.name) {
        throw new AppError(404, 'NOT_FOUND', 'Unsupported payment provider');
      }

      if (!paymentProvider.verifyWebhookSignature(params.rawBody, params.signatureHeader)) {
        const digestHash = params.rawBody
          ? crypto.createHash('sha256').update(params.rawBody).digest('hex').slice(0, 12)
          : 'empty';
        const badEventId = `bad_sig_${digestHash}_${crypto.randomBytes(4).toString('hex')}`;
        await pool.query(
          `INSERT INTO public.provider_webhook_events (
             provider,
             provider_event_id,
             event_type,
             signature_valid,
             processing_status,
             mismatch_reason,
             payload
           )
           VALUES ($1, $2, 'invalid_signature', false, 'flagged', 'INVALID_SIGNATURE', '{}'::jsonb)`,
          [params.providerName, badEventId],
        );
        logger?.warn(
          { provider: params.providerName },
          'Rejected payment webhook with bad signature',
        );
        throw new AppError(401, 'UNAUTHORIZED', 'Invalid payment webhook signature');
      }

      const event = paymentProvider.parseWebhookEvent(params.body);
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const eventInsert = await client.query<{ id: string }>(
          `INSERT INTO public.provider_webhook_events (
             provider,
             provider_event_id,
             event_type,
             signature_valid,
             processing_status,
             payload
           )
           VALUES ($1, $2, $3, true, 'received', $4::jsonb)
           ON CONFLICT (provider, provider_event_id) DO NOTHING
           RETURNING id`,
          [
            params.providerName,
            event.providerEventId,
            event.eventType,
            JSON.stringify(params.body),
          ],
        );

        const webhookRowId = eventInsert.rows[0]?.id;
        if (!webhookRowId) {
          await client.query('COMMIT');
          return { status: 'duplicate' };
        }

        const prRes = await client.query<PaymentRequestRow>(
          `SELECT
             id, business_id, customer_id, merchant_account_id, provider,
             provider_link_id, payment_url,
             amount_requested::numeric(14,2)::text AS amount_requested,
             amount_paid::numeric(14,2)::text AS amount_paid,
             currency, status, idempotency_key,
             expires_at::text AS expires_at,
             created_at::text AS created_at,
             updated_at::text AS updated_at
           FROM public.payment_requests
           WHERE provider = $1
             AND provider_link_id = $2
           FOR UPDATE`,
          [params.providerName, event.providerLinkId],
        );
        const pr = prRes.rows[0];
        if (!pr) {
          await client.query(
            `UPDATE public.provider_webhook_events
             SET processing_status = 'flagged', mismatch_reason = 'PAYMENT_REQUEST_NOT_FOUND'
             WHERE id = $1`,
            [webhookRowId],
          );
          await client.query('COMMIT');
          return { status: 'flagged', reason: 'PAYMENT_REQUEST_NOT_FOUND' };
        }

        const acctRes = await client.query<MerchantPaymentAccountRow>(
          `SELECT id, business_id, provider, provider_account_id, kyc_status, is_active, created_at::text AS created_at, updated_at::text AS updated_at
           FROM public.merchant_payment_accounts
           WHERE business_id = $1 AND id = $2
           LIMIT 1`,
          [pr.business_id, pr.merchant_account_id],
        );
        const acct = acctRes.rows[0];
        if (!acct || !acct.is_active || acct.provider_account_id !== event.providerAccountId) {
          await client.query(
            `UPDATE public.provider_webhook_events
             SET processing_status = 'flagged',
                 mismatch_reason = 'MERCHANT_MISMATCH',
                 business_id = $2
             WHERE id = $1`,
            [webhookRowId, pr.business_id],
          );
          await writeAuditLog(client, {
            businessId: pr.business_id,
            action: 'payment.webhook_flagged',
            resourceType: 'payment_request',
            resourceId: pr.id,
            metadata: {
              reason: 'MERCHANT_MISMATCH',
              eventId: event.providerEventId,
            },
          });
          await client.query('COMMIT');
          return { status: 'flagged', reason: 'MERCHANT_MISMATCH' };
        }

        if (event.currency !== pr.currency) {
          await client.query(
            `UPDATE public.provider_webhook_events
             SET processing_status = 'flagged',
                 mismatch_reason = 'CURRENCY_MISMATCH',
                 business_id = $2
             WHERE id = $1`,
            [webhookRowId, pr.business_id],
          );
          await client.query('COMMIT');
          return { status: 'flagged', reason: 'CURRENCY_MISMATCH' };
        }

        if (event.eventType === 'settlement.processed') {
          await client.query(
            `UPDATE public.payments
             SET settlement_status = 'SETTLED',
                 settlement_id = $3,
                 settled_at = $4
             WHERE provider = $1
               AND provider_payment_id = $2`,
            [
              params.providerName,
              event.providerPaymentId,
              event.settlementId ?? `setl_${crypto.randomBytes(6).toString('hex')}`,
              nowFn().toISOString(),
            ],
          );
          await client.query(
            `UPDATE public.provider_webhook_events
             SET processing_status = 'processed', business_id = $2
             WHERE id = $1`,
            [webhookRowId, pr.business_id],
          );
          await client.query('COMMIT');
          return { status: 'processed' };
        }

        if (event.eventType === 'payment.failed') {
          if (pr.status === 'CREATED' || pr.status === 'PENDING') {
            await client.query(
              `UPDATE public.payment_requests
               SET status = 'FAILED', updated_at = $2
               WHERE id = $1`,
              [pr.id, nowFn().toISOString()],
            );
          }
          await client.query(
            `UPDATE public.provider_webhook_events
             SET processing_status = 'processed', business_id = $2
             WHERE id = $1`,
            [webhookRowId, pr.business_id],
          );
          await client.query('COMMIT');
          return { status: 'processed' };
        }

        if (event.eventType === 'refund.processed') {
          const existingPay = await client.query<{
            id: string;
            ledger_transaction_id: string | null;
          }>(
            `SELECT id, ledger_transaction_id
             FROM public.payments
             WHERE provider = $1 AND provider_payment_id = $2
             LIMIT 1`,
            [params.providerName, event.providerPaymentId],
          );
          const payRow = existingPay.rows[0];
          if (payRow) {
            await client.query(`UPDATE public.payments SET status = 'refunded' WHERE id = $1`, [
              payRow.id,
            ]);
          }
          await client.query(
            `UPDATE public.payment_requests SET status = 'REFUNDED', updated_at = $2 WHERE id = $1`,
            [pr.id, nowFn().toISOString()],
          );
          await client.query(
            `UPDATE public.provider_webhook_events
             SET processing_status = 'processed', business_id = $2
             WHERE id = $1`,
            [webhookRowId, pr.business_id],
          );
          await client.query('COMMIT');
          return { status: 'processed' };
        }

        // eventType === 'payment.captured'
        const paidPaise = event.amount
          ? (parseDecimalToPaise(event.amount, { allowNegative: true }) ?? 0n)
          : 0n;
        const requestedPaise = parseDecimalToPaise(pr.amount_requested) ?? 0n;
        const alreadyPaidPaise = parseDecimalToPaise(pr.amount_paid) ?? 0n;

        if (paidPaise <= 0n || alreadyPaidPaise + paidPaise > requestedPaise) {
          await client.query(
            `UPDATE public.provider_webhook_events
             SET processing_status = 'flagged',
                 mismatch_reason = 'AMOUNT_MISMATCH',
                 business_id = $2
             WHERE id = $1`,
            [webhookRowId, pr.business_id],
          );
          await writeAuditLog(client, {
            businessId: pr.business_id,
            action: 'payment.webhook_flagged',
            resourceType: 'payment_request',
            resourceId: pr.id,
            metadata: {
              reason: 'AMOUNT_MISMATCH',
              eventId: event.providerEventId,
              amount: event.amount ?? null,
              remaining: formatPaiseToDecimal(requestedPaise - alreadyPaidPaise),
            },
          });
          await client.query('COMMIT');
          return { status: 'flagged', reason: 'AMOUNT_MISMATCH' };
        }

        const existingPayment = await client.query<{ id: string }>(
          `SELECT id FROM public.payments WHERE provider = $1 AND provider_payment_id = $2 LIMIT 1`,
          [params.providerName, event.providerPaymentId],
        );
        if (existingPayment.rows[0]) {
          await client.query(
            `UPDATE public.provider_webhook_events
             SET processing_status = 'ignored', business_id = $2
             WHERE id = $1`,
            [webhookRowId, pr.business_id],
          );
          await client.query('COMMIT');
          return { status: 'duplicate' };
        }

        const ownerRes = await client.query<{ user_id: string }>(
          `SELECT user_id
           FROM public.business_members
           WHERE business_id = $1 AND status = 'active'
           ORDER BY CASE role WHEN 'owner' THEN 1 WHEN 'manager' THEN 2 ELSE 3 END ASC, created_at ASC
           LIMIT 1`,
          [pr.business_id],
        );
        const actorUserId = ownerRes.rows[0]?.user_id;
        if (!actorUserId) {
          throw new Error(`No active member found for business ${pr.business_id}`);
        }

        const paymentId = crypto.randomUUID();
        const paidFormatted = formatPaiseToDecimal(paidPaise);

        const ledgerResult = await ledgerService.recordPayment(
          {
            businessId: pr.business_id,
            actorId: actorUserId,
            role: 'owner',
          },
          {
            customerId: pr.customer_id,
            amount: paidFormatted,
            description: `Online payment (${event.providerPaymentId})`,
            idempotencyKey: `pay:${params.providerName}:${event.providerPaymentId}`,
            paymentId,
            client,
          },
        );

        await client.query(
          `INSERT INTO public.payments (
             id,
             business_id,
             customer_id,
             payment_request_id,
             provider,
             provider_payment_id,
             amount,
             currency,
             status,
             settlement_status,
             ledger_transaction_id,
             created_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'INR', 'captured', 'PENDING', $8, $9)`,
          [
            paymentId,
            pr.business_id,
            pr.customer_id,
            pr.id,
            params.providerName,
            event.providerPaymentId,
            paidFormatted,
            ledgerResult.transaction.id,
            nowFn().toISOString(),
          ],
        );

        const newTotalPaidPaise = alreadyPaidPaise + paidPaise;
        const nextStatus: PaymentRequestStatus =
          newTotalPaidPaise >= requestedPaise ? 'PAID' : 'PARTIALLY_PAID';

        await client.query(
          `UPDATE public.payment_requests
           SET amount_paid = $2,
               status = $3,
               updated_at = $4
           WHERE id = $1`,
          [pr.id, formatPaiseToDecimal(newTotalPaidPaise), nextStatus, nowFn().toISOString()],
        );

        await client.query(
          `UPDATE public.provider_webhook_events
           SET processing_status = 'processed', business_id = $2
           WHERE id = $1`,
          [webhookRowId, pr.business_id],
        );

        await writeAuditLog(client, {
          businessId: pr.business_id,
          actorId: actorUserId,
          action: 'payment.captured',
          resourceType: 'payment',
          resourceId: paymentId,
          metadata: {
            paymentRequestId: pr.id,
            amount: paidFormatted,
            paymentRequestStatus: nextStatus,
            ledgerTransactionId: ledgerResult.transaction.id,
          },
        });

        await client.query('COMMIT');
        return { status: 'processed' };
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
