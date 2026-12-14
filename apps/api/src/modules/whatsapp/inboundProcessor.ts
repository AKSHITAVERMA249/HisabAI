import crypto from 'node:crypto';
import {
  type BusinessRole,
  type BusinessType,
  type WhatsAppInboundMessage,
  type WhatsAppWebhookPayload,
} from '@hisabai/shared';
import { z } from 'zod';
import type { Logger } from '../../lib/logger.js';
import type { DbPoolLike } from '../../services/auditLog.js';
import type { createCustomerService } from '../khata/customerService.js';
import type { createLedgerService } from '../khata/ledgerService.js';
import type { createOnboardingService } from '../onboarding/service.js';
import { parseWhatsAppCommand } from './commandRouter.js';
import { WHATSAPP_MESSAGES } from './formatter.js';
import type { WhatsAppClient } from './whatsappClient.js';

export const PENDING_ACTION_TTL_MS = 5 * 60 * 1000;

const PendingConfirmSchema = z.object({
  kind: z.literal('confirm_tx'),
  transaction_type: z.enum(['CREDIT', 'PAYMENT']),
  business_id: z.string().uuid(),
  customer_id: z.string().uuid(),
  customer_name: z.string(),
  amount: z.string(),
  idempotency_key: z.string(),
});

const PendingSelectCustomerSchema = z.object({
  kind: z.literal('select_customer'),
  transaction_type: z.enum(['CREDIT', 'PAYMENT']),
  business_id: z.string().uuid(),
  amount: z.string(),
  candidates: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
    }),
  ),
});

const PendingActionSchema = z.discriminatedUnion('kind', [
  PendingConfirmSchema,
  PendingSelectCustomerSchema,
]);

type PendingAction = z.infer<typeof PendingActionSchema>;

interface MemberBusinessRow {
  user_id: string;
  business_id: string;
  business_name: string;
  business_type: BusinessType;
  role: BusinessRole;
}

interface ConversationStateRow {
  active_business_id: string | null;
  pending_action: unknown;
  expires_at: string | null;
}

export interface InboundProcessorDeps {
  pool: DbPoolLike;
  whatsappClient: WhatsAppClient;
  onboardingService: ReturnType<typeof createOnboardingService>;
  customerService: ReturnType<typeof createCustomerService>;
  ledgerService: ReturnType<typeof createLedgerService>;
  logger?: Logger;
  now?: () => Date;
}

export function normalizeMetaPhoneToE164(rawFrom: string): string {
  const digits = rawFrom.replace(/\D/g, '');
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  return `+${digits}`;
}

type ExtractedInbound =
  | { kind: 'text'; value: string; contentReference: string }
  | { kind: 'button'; value: string; title?: string; contentReference: string }
  | { kind: 'list'; value: string; title?: string; contentReference: string }
  | { kind: 'audio'; mediaId: string; contentReference: string }
  | { kind: 'unsupported'; contentReference: string };

function extractInboundContent(msg: WhatsAppInboundMessage): ExtractedInbound {
  if (msg.type === 'text') {
    const body = msg.text?.body ?? '';
    return { kind: 'text', value: body, contentReference: 'text' };
  }

  if (msg.type === 'interactive' && msg.interactive) {
    if (msg.interactive.button_reply) {
      return {
        kind: 'button',
        value: msg.interactive.button_reply.id,
        title: msg.interactive.button_reply.title,
        contentReference: `button:${msg.interactive.button_reply.id}`,
      };
    }
    if (msg.interactive.list_reply) {
      return {
        kind: 'list',
        value: msg.interactive.list_reply.id,
        title: msg.interactive.list_reply.title,
        contentReference: `list:${msg.interactive.list_reply.id}`,
      };
    }
  }

  if (msg.type === 'button' && msg.button) {
    const value = msg.button.payload ?? msg.button.text;
    return {
      kind: 'button',
      value,
      title: msg.button.text,
      contentReference: `button:${value}`,
    };
  }

  if (msg.type === 'audio' && msg.audio) {
    return {
      kind: 'audio',
      mediaId: msg.audio.id,
      contentReference: `audio:${msg.audio.id}`,
    };
  }

  return { kind: 'unsupported', contentReference: `unsupported:${msg.type}` };
}

function isConfirmResponse(extracted: ExtractedInbound): boolean {
  if (extracted.kind === 'button') {
    return extracted.value === 'confirm_yes';
  }
  if (extracted.kind === 'text') {
    return /^(haan|ha|han|yes|ok|confirm)$/i.test(extracted.value.trim());
  }
  return false;
}

function isCancelResponse(extracted: ExtractedInbound): boolean {
  if (extracted.kind === 'button') {
    return extracted.value === 'confirm_no';
  }
  if (extracted.kind === 'text') {
    return /^(nahi|nahin|na|no|cancel|mat)$/i.test(extracted.value.trim());
  }
  return false;
}

export function createInboundWhatsAppProcessor(deps: InboundProcessorDeps) {
  const { pool, whatsappClient, onboardingService, customerService, ledgerService, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());
  const activeTasks = new Set<Promise<void>>();

  async function upsertConversationState(
    phoneE164: string,
    activeBusinessId: string | null,
    pendingAction: PendingAction | null,
    expiresAt: Date | null,
  ): Promise<void> {
    const now = nowFn();
    await pool.query(
      `INSERT INTO public.conversation_state (
         phone_e164,
         active_business_id,
         pending_action,
         expires_at,
         created_at,
         updated_at
       )
       VALUES ($1, $2, $3::jsonb, $4, $5, $5)
       ON CONFLICT (phone_e164) DO UPDATE
       SET
         active_business_id = EXCLUDED.active_business_id,
         pending_action = EXCLUDED.pending_action,
         expires_at = EXCLUDED.expires_at,
         updated_at = EXCLUDED.updated_at`,
      [
        phoneE164,
        activeBusinessId,
        pendingAction ? JSON.stringify(pendingAction) : null,
        expiresAt ? expiresAt.toISOString() : null,
        now.toISOString(),
      ],
    );
  }

  async function sendBusinessChooser(
    phoneE164: string,
    businesses: MemberBusinessRow[],
  ): Promise<void> {
    await whatsappClient.sendList(phoneE164, {
      body: WHATSAPP_MESSAGES.chooseBusinessPrompt(),
      buttonText: 'Business Chunein',
      sectionTitle: 'Aapke Businesses',
      rows: businesses.slice(0, 10).map((b) => ({
        id: `biz:${b.business_id}`,
        title: b.business_name,
        description: b.business_type === 'dairy' ? 'Dairy' : 'Kirana / Shop',
      })),
    });
  }

  async function markMessageStatus(
    messageId: string,
    status: 'processing' | 'done' | 'failed',
    options: { businessId?: string | null; error?: string | null } = {},
  ): Promise<void> {
    await pool.query(
      `UPDATE public.whatsapp_messages
       SET
         processing_status = $2,
         business_id = COALESCE($3, business_id),
         error = $4
       WHERE message_id = $1`,
      [messageId, status, options.businessId ?? null, options.error ?? null],
    );
  }

  async function sendOnboardingReply(
    phoneE164: string,
    reply: {
      type: 'text' | 'buttons';
      body: string;
      buttons?: Array<{ id: string; title: string }>;
    },
  ): Promise<void> {
    if (reply.type === 'buttons' && reply.buttons && reply.buttons.length > 0) {
      await whatsappClient.sendButtons(phoneE164, reply.body, reply.buttons);
      return;
    }
    await whatsappClient.sendText(phoneE164, reply.body);
  }

  async function handleSingleMessage(msg: WhatsAppInboundMessage): Promise<void> {
    const senderPhone = normalizeMetaPhoneToE164(msg.from);
    const extracted = extractInboundContent(msg);

    // Mandatory idempotency: insert message_id first; skip duplicate deliveries.
    const insertRes = await pool.query<{ id: string }>(
      `INSERT INTO public.whatsapp_messages (
         sender_phone,
         message_id,
         message_type,
         content_reference,
         processing_status
       )
       VALUES ($1, $2, $3, $4, 'received')
       ON CONFLICT (message_id) DO NOTHING
       RETURNING id`,
      [senderPhone, msg.id, msg.type, extracted.contentReference],
    );

    if (insertRes.rows.length === 0) {
      logger?.info({ messageId: msg.id }, 'Skipping duplicate WhatsApp message delivery');
      return;
    }

    await markMessageStatus(msg.id, 'processing');

    let resolvedBusinessId: string | null = null;

    try {
      if (extracted.kind === 'audio') {
        await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.audioNotSupportedYet());
        await markMessageStatus(msg.id, 'done');
        return;
      }

      if (extracted.kind === 'unsupported') {
        await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.unknownCommand());
        await markMessageStatus(msg.id, 'done');
        return;
      }

      const memberRes = await pool.query<MemberBusinessRow>(
        `SELECT
           u.id AS user_id,
           b.id AS business_id,
           b.name AS business_name,
           b.business_type,
           bm.role
         FROM public.users_profile u
         INNER JOIN public.business_members bm
           ON bm.user_id = u.id
          AND bm.status = 'active'
         INNER JOIN public.businesses b
           ON b.id = bm.business_id
         WHERE u.phone_e164 = $1
         ORDER BY b.created_at ASC, b.id ASC`,
        [senderPhone],
      );

      const memberships = memberRes.rows;

      // Check if unknown sender OR active "naya business" onboarding session
      const additionalSessionRes =
        memberships.length > 0
          ? await pool.query<{ id: string }>(
              `SELECT id
               FROM public.onboarding_sessions
               WHERE phone_e164 = $1
                 AND state <> 'COMPLETED'
                 AND expires_at > $2
                 AND (collected->>'is_additional_business') = 'true'
               LIMIT 1`,
              [senderPhone, nowFn().toISOString()],
            )
          : { rows: [] };

      const isNayaBusinessCmd =
        extracted.kind === 'text' && extracted.value.trim().toLowerCase() === 'naya business';

      if (memberships.length === 0 || isNayaBusinessCmd || additionalSessionRes.rows.length > 0) {
        const onboardResult = await onboardingService.handleOnboardingMessage({
          phone_e164: senderPhone,
          kind: extracted.kind === 'text' ? 'text' : 'button',
          value: extracted.value,
        });
        await sendOnboardingReply(senderPhone, onboardResult.reply);
        await markMessageStatus(msg.id, 'done', {
          businessId: onboardResult.businessId ?? null,
        });
        return;
      }

      // Known user with >= 1 active business
      const convRes = await pool.query<ConversationStateRow>(
        `SELECT active_business_id, pending_action, expires_at::text AS expires_at
         FROM public.conversation_state
         WHERE phone_e164 = $1
         LIMIT 1`,
        [senderPhone],
      );
      const convRow = convRes.rows[0] ?? null;

      // Handle explicit business selection from interactive list (`biz:<uuid>`)
      if (
        (extracted.kind === 'list' || extracted.kind === 'button') &&
        extracted.value.startsWith('biz:')
      ) {
        const chosenBizId = extracted.value.slice(4);
        const verifiedBiz = memberships.find((m) => m.business_id === chosenBizId);
        if (!verifiedBiz) {
          await sendBusinessChooser(senderPhone, memberships);
          await markMessageStatus(msg.id, 'done');
          return;
        }

        await upsertConversationState(senderPhone, verifiedBiz.business_id, null, null);
        await whatsappClient.sendText(
          senderPhone,
          WHATSAPP_MESSAGES.businessSelected(verifiedBiz.business_name),
        );
        await markMessageStatus(msg.id, 'done', { businessId: verifiedBiz.business_id });
        return;
      }

      // Resolve active business from server-side memberships only
      let activeBusiness: MemberBusinessRow | undefined;
      if (memberships.length === 1) {
        activeBusiness = memberships[0];
      } else if (convRow?.active_business_id) {
        activeBusiness = memberships.find((m) => m.business_id === convRow.active_business_id);
      }

      if (!activeBusiness) {
        await upsertConversationState(senderPhone, null, null, null);
        await sendBusinessChooser(senderPhone, memberships);
        await markMessageStatus(msg.id, 'done');
        return;
      }

      resolvedBusinessId = activeBusiness.business_id;
      await markMessageStatus(msg.id, 'processing', { businessId: resolvedBusinessId });

      const parsedPending = convRow?.pending_action
        ? PendingActionSchema.safeParse(convRow.pending_action)
        : null;
      const pendingAction = parsedPending?.success ? parsedPending.data : null;
      const pendingExpiresAt = convRow?.expires_at ? new Date(convRow.expires_at) : null;
      const now = nowFn();
      const isPendingExpired =
        pendingAction !== null &&
        pendingExpiresAt !== null &&
        pendingExpiresAt.getTime() <= now.getTime();

      // 1. Handle confirmation / cancellation of pending_action
      if (isConfirmResponse(extracted) || isCancelResponse(extracted)) {
        if (!pendingAction) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.noPendingAction());
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        if (isPendingExpired) {
          await upsertConversationState(senderPhone, activeBusiness.business_id, null, null);
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.actionExpired());
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        if (isCancelResponse(extracted)) {
          await upsertConversationState(senderPhone, activeBusiness.business_id, null, null);
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.actionCancelled());
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        if (pendingAction.kind !== 'confirm_tx') {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.noPendingAction());
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        // Re-verify membership for pendingAction.business_id server-side
        const verifiedMembership = memberships.find(
          (m) => m.business_id === pendingAction.business_id,
        );
        if (!verifiedMembership) {
          await upsertConversationState(senderPhone, activeBusiness.business_id, null, null);
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.friendlyFailure());
          await markMessageStatus(msg.id, 'failed', {
            businessId: resolvedBusinessId,
            error: 'Membership no longer active',
          });
          return;
        }

        const txCtx = {
          businessId: verifiedMembership.business_id,
          actorId: verifiedMembership.user_id,
          role: verifiedMembership.role,
        };

        const txResult =
          pendingAction.transaction_type === 'CREDIT'
            ? await ledgerService.addCredit(txCtx, {
                customerId: pendingAction.customer_id,
                amount: pendingAction.amount,
                description: 'WhatsApp udhaar',
                idempotencyKey: pendingAction.idempotency_key,
              })
            : await ledgerService.recordPayment(txCtx, {
                customerId: pendingAction.customer_id,
                amount: pendingAction.amount,
                description: 'WhatsApp jama',
                idempotencyKey: pendingAction.idempotency_key,
              });

        await upsertConversationState(senderPhone, verifiedMembership.business_id, null, null);

        // Reply ONLY after DB transaction has committed
        await whatsappClient.sendText(
          senderPhone,
          WHATSAPP_MESSAGES.transactionSaved({
            actionType: pendingAction.transaction_type,
            customerName: pendingAction.customer_name,
            amount: pendingAction.amount,
            newBalance: txResult.balance ?? '0.00',
          }),
        );
        await markMessageStatus(msg.id, 'done', { businessId: verifiedMembership.business_id });
        return;
      }

      // 2. Handle customer disambiguation selection (`cust:<uuid>`)
      if (
        (extracted.kind === 'list' || extracted.kind === 'button') &&
        extracted.value.startsWith('cust:') &&
        pendingAction?.kind === 'select_customer'
      ) {
        if (isPendingExpired) {
          await upsertConversationState(senderPhone, activeBusiness.business_id, null, null);
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.actionExpired());
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        const chosenCustomerId = extracted.value.slice(5);
        const candidate = pendingAction.candidates.find((c) => c.id === chosenCustomerId);
        if (!candidate) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.unknownCommand());
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        const confirmPending: PendingAction = {
          kind: 'confirm_tx',
          transaction_type: pendingAction.transaction_type,
          business_id: activeBusiness.business_id,
          customer_id: candidate.id,
          customer_name: candidate.name,
          amount: pendingAction.amount,
          idempotency_key: crypto.randomUUID(),
        };
        const expiresAt = new Date(now.getTime() + PENDING_ACTION_TTL_MS);

        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          confirmPending,
          expiresAt,
        );
        await whatsappClient.sendButtons(
          senderPhone,
          WHATSAPP_MESSAGES.confirmPendingAction({
            actionType: confirmPending.transaction_type,
            customerName: candidate.name,
            amount: confirmPending.amount,
            businessName: activeBusiness.business_name,
          }),
          [
            { id: 'confirm_yes', title: 'Haan' },
            { id: 'confirm_no', title: 'Nahi' },
          ],
        );
        await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
        return;
      }

      // 3. Deterministic command router
      const commandText =
        extracted.kind === 'text' ? extracted.value : (extracted.title ?? extracted.value);
      const command = parseWhatsAppCommand(commandText);

      // Ensure active_business_id is recorded cleanly
      if (convRow?.active_business_id !== activeBusiness.business_id) {
        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          pendingAction,
          pendingExpiresAt,
        );
      }

      switch (command.type) {
        case 'MENU': {
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.menu(activeBusiness.business_name, memberships.length >= 2),
          );
          break;
        }

        case 'SWITCH_BUSINESS': {
          if (memberships.length < 2) {
            await whatsappClient.sendText(
              senderPhone,
              WHATSAPP_MESSAGES.businessSelected(activeBusiness.business_name),
            );
          } else {
            await sendBusinessChooser(senderPhone, memberships);
          }
          break;
        }

        case 'DAILY_SUMMARY': {
          const summary = await ledgerService.getDailySummary(activeBusiness.business_id);
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.dailySummary(activeBusiness.business_name, summary),
          );
          break;
        }

        case 'BALANCE': {
          const matches = await customerService.search(activeBusiness.business_id, {
            q: command.query,
          });
          if (matches.length === 0) {
            await whatsappClient.sendText(
              senderPhone,
              WHATSAPP_MESSAGES.customerNotFound(command.query),
            );
          } else if (matches.length === 1 && matches[0]) {
            await whatsappClient.sendText(
              senderPhone,
              WHATSAPP_MESSAGES.balanceSingle(matches[0].name, matches[0].balance),
            );
          } else {
            await whatsappClient.sendText(
              senderPhone,
              WHATSAPP_MESSAGES.balanceMultiple(command.query, matches),
            );
          }
          break;
        }

        case 'CREDIT':
        case 'PAYMENT': {
          const txType = command.type;
          const matches = await customerService.search(activeBusiness.business_id, {
            q: command.customerQuery,
          });

          if (matches.length === 0) {
            await whatsappClient.sendText(
              senderPhone,
              WHATSAPP_MESSAGES.customerNotFound(command.customerQuery),
            );
            break;
          }

          if (matches.length === 1 && matches[0]) {
            const customer = matches[0];
            const confirmPending: PendingAction = {
              kind: 'confirm_tx',
              transaction_type: txType,
              business_id: activeBusiness.business_id,
              customer_id: customer.id,
              customer_name: customer.name,
              amount: command.amount,
              idempotency_key: crypto.randomUUID(),
            };
            const expiresAt = new Date(now.getTime() + PENDING_ACTION_TTL_MS);

            await upsertConversationState(
              senderPhone,
              activeBusiness.business_id,
              confirmPending,
              expiresAt,
            );
            await whatsappClient.sendButtons(
              senderPhone,
              WHATSAPP_MESSAGES.confirmPendingAction({
                actionType: txType,
                customerName: customer.name,
                amount: command.amount,
                businessName: activeBusiness.business_name,
              }),
              [
                { id: 'confirm_yes', title: 'Haan' },
                { id: 'confirm_no', title: 'Nahi' },
              ],
            );
            break;
          }

          // Ambiguous customer match -> ask user to pick from list/buttons
          const candidates = matches.slice(0, 10).map((m) => ({ id: m.id, name: m.name }));
          const selectPending: PendingAction = {
            kind: 'select_customer',
            transaction_type: txType,
            business_id: activeBusiness.business_id,
            amount: command.amount,
            candidates,
          };
          const expiresAt = new Date(now.getTime() + PENDING_ACTION_TTL_MS);

          await upsertConversationState(
            senderPhone,
            activeBusiness.business_id,
            selectPending,
            expiresAt,
          );
          await whatsappClient.sendList(senderPhone, {
            body: WHATSAPP_MESSAGES.selectCustomerForEntry({
              actionLabel: txType === 'CREDIT' ? 'udhaar' : 'jama',
              amount: command.amount,
              query: command.customerQuery,
            }),
            buttonText: 'Customer Chunein',
            sectionTitle: 'Matching Customers',
            rows: candidates.map((c) => ({
              id: `cust:${c.id}`,
              title: c.name,
            })),
          });
          break;
        }

        case 'UNKNOWN': {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.unknownCommand());
          break;
        }
      }

      await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unexpected processing error';
      logger?.error({ err: error, messageId: msg.id }, 'Failed processing WhatsApp message');
      try {
        await markMessageStatus(msg.id, 'failed', {
          businessId: resolvedBusinessId,
          error: errorMessage.slice(0, 500),
        });
      } catch {
        // ignore status update error
      }
      try {
        await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.friendlyFailure());
      } catch {
        // already logged outbound failure in whatsappClient
      }
    }
  }

  async function processWebhookPayload(payload: WhatsAppWebhookPayload): Promise<void> {
    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        const statuses = change.value.statuses ?? [];
        for (const status of statuses) {
          logger?.info(
            {
              messageId: status.id,
              deliveryStatus: status.status,
              timestamp: status.timestamp,
            },
            'WhatsApp message delivery status update',
          );
        }

        const messages = change.value.messages ?? [];
        for (const message of messages) {
          await handleSingleMessage(message);
        }
      }
    }
  }

  function enqueueWebhookPayload(payload: WhatsAppWebhookPayload): void {
    const task = processWebhookPayload(payload)
      .catch((err) => {
        logger?.error({ err }, 'Unhandled error in async WhatsApp webhook processing');
      })
      .finally(() => {
        activeTasks.delete(task);
      });

    activeTasks.add(task);
  }

  async function waitForIdle(): Promise<void> {
    while (activeTasks.size > 0) {
      await Promise.all(Array.from(activeTasks));
    }
  }

  return {
    processWebhookPayload,
    enqueueWebhookPayload,
    waitForIdle,
  };
}
