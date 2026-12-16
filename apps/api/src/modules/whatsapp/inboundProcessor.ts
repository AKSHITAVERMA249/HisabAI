import {
  CustomerPhoneSchema,
  FatSnfPercentSchema,
  IsoDateOnlySchema,
  MilkQuantitySchema,
  PositiveMoneyAmountSchema,
  parseDecimalToPaise,
  type BusinessRole,
  type BusinessStatus,
  type BusinessType,
  type IntentResult,
  type MilkSession,
  type WhatsAppInboundMessage,
  type WhatsAppWebhookPayload,
} from '@hisabai/shared';
import { z } from 'zod';
import type { Logger } from '../../lib/logger.js';
import type { DbPoolLike } from '../../services/auditLog.js';
import { runWithAIBusinessContext } from '../ai/aiLogService.js';
import { normalizeDevanagariDigits } from '../ai/hindiNumbers.js';
import type { AIProvider } from '../ai/types.js';
import type { createDairyService } from '../dairy/dairyService.js';
import type { createSalesAnalysisService } from '../insights/salesAnalysisService.js';
import type { createCustomerService } from '../khata/customerService.js';
import type { createLedgerService } from '../khata/ledgerService.js';
import { getIstDateString } from '../khata/normalize.js';
import type { createOnboardingService } from '../onboarding/service.js';
import type { createReminderService } from '../reminders/reminderService.js';
import type { createSubscriptionService } from '../subscriptions/subscriptionService.js';
import { formatInrAmount, WHATSAPP_MESSAGES } from './formatter.js';
import type { WhatsAppMediaClient } from './mediaClient.js';
import type { WhatsAppClient } from './whatsappClient.js';

export const PENDING_ACTION_TTL_MS = 5 * 60 * 1000;

const PendingConfirmTxSchema = z.object({
  kind: z.literal('confirm_tx'),
  transaction_type: z.enum(['CREDIT', 'PAYMENT', 'SALE', 'ADJUSTMENT']),
  business_id: z.string().uuid(),
  customer_id: z.string().uuid().nullable(),
  customer_name: z.string().nullable(),
  amount: z.string(),
  description: z.string().nullable().optional(),
  idempotency_key: z.string(),
});

const PendingConfirmCreateAndTxSchema = z.object({
  kind: z.literal('confirm_create_and_tx'),
  transaction_type: z.enum(['CREDIT', 'PAYMENT']),
  business_id: z.string().uuid(),
  customer_name: z.string().min(1),
  amount: z.string(),
  description: z.string().nullable().optional(),
  idempotency_key: z.string(),
});

const PendingConfirmAddCustomerSchema = z.object({
  kind: z.literal('confirm_add_customer'),
  business_id: z.string().uuid(),
  customer_name: z.string().min(1),
  phone: z.string().nullable().optional(),
  idempotency_key: z.string(),
});

const PendingConfirmUpdateCustomerSchema = z.object({
  kind: z.literal('confirm_update_customer'),
  business_id: z.string().uuid(),
  customer_id: z.string().uuid(),
  current_name: z.string(),
  new_name: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  idempotency_key: z.string(),
});

const PendingConfirmSendReminderSchema = z.object({
  kind: z.literal('confirm_send_reminder'),
  business_id: z.string().uuid(),
  customer_id: z.string().uuid(),
  customer_name: z.string(),
  amount: z.string(),
  idempotency_key: z.string(),
});

const PendingConfirmMilkSchema = z.object({
  kind: z.literal('confirm_milk'),
  business_id: z.string().uuid(),
  record_date: z.string(),
  entries: z.array(
    z.object({
      customer_id: z.string().uuid(),
      customer_name: z.string(),
      session: z.enum(['morning', 'evening']),
      quantity_litres: z.string(),
      fat: z.string().nullable().optional(),
      snf: z.string().nullable().optional(),
      rate: z.string(),
      total_amount: z.string(),
      idempotency_key: z.string(),
    }),
  ),
});

const PendingConfirmPhotoEntriesSchema = z.object({
  kind: z.literal('confirm_photo_entries'),
  business_id: z.string().uuid(),
  entries: z.array(
    z.object({
      transaction_type: z.enum(['CREDIT', 'PAYMENT', 'SALE']),
      customer_id: z.string().uuid().nullable(),
      customer_name: z.string().nullable(),
      create_customer: z.boolean().default(false),
      amount: z.string(),
      description: z.string().nullable().optional(),
      idempotency_key: z.string(),
    }),
  ),
});

const PendingSelectCustomerSchema = z.object({
  kind: z.literal('select_customer'),
  next_kind: z.enum(['tx', 'history', 'update', 'reminder']),
  transaction_type: z.enum(['CREDIT', 'PAYMENT']).optional(),
  business_id: z.string().uuid(),
  amount: z.string().optional(),
  description: z.string().nullable().optional(),
  new_name: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  idempotency_key: z.string(),
  candidates: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
    }),
  ),
});

const PendingActionSchema = z.discriminatedUnion('kind', [
  PendingConfirmTxSchema,
  PendingConfirmCreateAndTxSchema,
  PendingConfirmAddCustomerSchema,
  PendingConfirmUpdateCustomerSchema,
  PendingConfirmSendReminderSchema,
  PendingConfirmMilkSchema,
  PendingConfirmPhotoEntriesSchema,
  PendingSelectCustomerSchema,
]);

type PendingAction = z.infer<typeof PendingActionSchema>;

interface MemberBusinessRow {
  user_id: string;
  business_id: string;
  business_name: string;
  business_type: BusinessType;
  business_status: BusinessStatus;
  user_disabled_at: string | null;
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
  reminderService?: ReturnType<typeof createReminderService>;
  dairyService?: ReturnType<typeof createDairyService>;
  subscriptionService?: ReturnType<typeof createSubscriptionService>;
  salesAnalysisService?: ReturnType<typeof createSalesAnalysisService>;
  createMagicLink?: (userId: string) => Promise<{ url: string; expiresAt: Date }>;
  aiProvider: AIProvider;
  mediaClient?: WhatsAppMediaClient;
  aiConfidenceThreshold?: number;
  maxTransactionAmountInr?: number;
  largeAmountConfirmThresholdInr?: number;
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
  | { kind: 'image'; mediaId: string; caption?: string; contentReference: string }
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

  if (msg.type === 'image' && msg.image) {
    return {
      kind: 'image',
      mediaId: msg.image.id,
      caption: msg.image.caption,
      contentReference: `image:${msg.image.id}`,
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

const CUSTOMER_OPTOUT_KEYWORDS = new Set([
  'stop',
  'stopall',
  'unsubscribe',
  'band karo',
  'reminder band karo',
  'reminders band karo',
  'stop reminders',
]);

function isCustomerOptOutMessage(extracted: ExtractedInbound): boolean {
  if (extracted.kind !== 'text') {
    return false;
  }
  const normalized = extracted.value.trim().toLowerCase().replace(/\s+/g, ' ');
  return CUSTOMER_OPTOUT_KEYWORDS.has(normalized);
}

function isDashboardOrMagicLinkRequest(raw: string): boolean {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[?!.,।]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!normalized) {
    return false;
  }
  if (
    /^(?:(?:mera|apna|my|new|naya|fresh|ek|please|pls|plz|bro|bhai)\s+)*(?:magic\s*link|login\s*link|dashboard\s*link|web\s*dashboard|dashboard|hisabai\s*dashboard)(?:\s+(?:do|de\s*do|bhejo|bhej\s*do|chahiye|dikhao+|dikha\s*do|kholo|khol\s*do|open\s*karo|send\s*karo|please|pls|plz))*$/i.test(
      normalized,
    )
  ) {
    return true;
  }
  if (
    /^(?:send|give|get|open|show)\s+(?:me\s+)?(?:a\s+|my\s+|the\s+)?(?:magic\s*link|login\s*link|dashboard(?:\s+link)?)$/i.test(
      normalized,
    )
  ) {
    return true;
  }
  return false;
}

function isWriteIntentName(intent: IntentResult['intent']): boolean {
  return (
    intent === 'add_transaction' ||
    intent === 'record_payment' ||
    intent === 'add_customer' ||
    intent === 'update_customer' ||
    intent === 'send_reminder' ||
    intent === 'add_milk_record'
  );
}

function isReadIntentName(intent: IntentResult['intent']): boolean {
  return (
    intent === 'check_balance' ||
    intent === 'get_history' ||
    intent === 'get_daily_summary' ||
    intent === 'get_milk_summary' ||
    intent === 'open_dashboard' ||
    intent === 'get_sales_insights'
  );
}

export function createInboundWhatsAppProcessor(deps: InboundProcessorDeps) {
  const {
    pool,
    whatsappClient,
    onboardingService,
    customerService,
    ledgerService,
    reminderService,
    dairyService,
    subscriptionService,
    salesAnalysisService,
    createMagicLink,
    aiProvider,
    mediaClient,
    logger,
  } = deps;
  const confidenceThreshold = deps.aiConfidenceThreshold ?? 0.7;
  const maxAmountInr = deps.maxTransactionAmountInr ?? 1_000_000;
  const maxAmountPaise = BigInt(maxAmountInr) * 100n;
  const largeAmountPaise = BigInt(deps.largeAmountConfirmThresholdInr ?? 10_000) * 100n;
  const nowFn = deps.now ?? (() => new Date());
  let drainTask: Promise<void> | undefined;
  const queuedSenders = new Set<string>();
  let recoveryRequested = false;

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

  async function sendDashboardMagicLink(params: {
    senderPhone: string;
    userId: string;
    businessName: string;
    voiceTranscript?: string | null;
  }): Promise<void> {
    if (!createMagicLink) {
      logger?.error('Magic link service is not configured on WhatsApp processor');
      await whatsappClient.sendText(params.senderPhone, WHATSAPP_MESSAGES.magicLinkFailure());
      return;
    }

    const { url } = await createMagicLink(params.userId);
    const reply = WHATSAPP_MESSAGES.dashboardMagicLink(params.businessName, url);
    const body = params.voiceTranscript
      ? WHATSAPP_MESSAGES.withTranscriptPreview(params.voiceTranscript, reply)
      : reply;
    await whatsappClient.sendText(params.senderPhone, body);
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
         error = $4,
         inbound_message = CASE WHEN $2::public.whatsapp_processing_status IN ('done', 'failed') THEN NULL ELSE inbound_message END,
         confirmed_action = CASE WHEN $2::public.whatsapp_processing_status IN ('done', 'failed') THEN NULL ELSE confirmed_action END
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

  function validateBackendAmount(rawAmount: string | number | null | undefined): {
    formatted: string;
    isLarge: boolean;
  } | null {
    if (rawAmount === null || rawAmount === undefined) {
      return null;
    }
    const normalizedInput =
      typeof rawAmount === 'string' ? normalizeDevanagariDigits(rawAmount) : rawAmount;
    const parsed = PositiveMoneyAmountSchema.safeParse(normalizedInput);
    if (!parsed.success) {
      return null;
    }
    const paise = parseDecimalToPaise(parsed.data, { allowNegative: false });
    if (paise === null || paise <= 0n || paise > maxAmountPaise) {
      return null;
    }
    return {
      formatted: parsed.data,
      isLarge: paise >= largeAmountPaise,
    };
  }

  async function fetchCandidateCustomerNames(businessId: string): Promise<string[]> {
    // Order by most recently active customers so >200-customer shops keep active names in AI context.
    const namesRes = await pool.query<{ name: string }>(
      `SELECT c.name
       FROM public.customers c
       LEFT JOIN public.transactions t
         ON t.business_id = c.business_id
        AND t.customer_id = c.id
       WHERE c.business_id = $1
         AND c.archived_at IS NULL
       GROUP BY c.id, c.name, c.created_at
       ORDER BY MAX(t.created_at) DESC NULLS LAST, c.created_at DESC
       LIMIT 200`,
      [businessId],
    );
    return namesRes.rows.map((r) => r.name);
  }

  async function consumeAiQuotaIfEnabled(
    businessId: string,
    senderPhone: string,
    messageId: string,
  ): Promise<{ blocked: boolean; softWarning: string | null }> {
    if (!subscriptionService) {
      return { blocked: false, softWarning: null };
    }
    const aiQuota = await subscriptionService.consumeQuota(businessId, 'ai_requests');
    if (aiQuota.blocked100) {
      await whatsappClient.sendText(
        senderPhone,
        WHATSAPP_MESSAGES.usageBlocked100('ai_requests', aiQuota.limit),
      );
      await markMessageStatus(messageId, 'done', { businessId });
      return { blocked: true, softWarning: null };
    }
    const softWarning = aiQuota.warning80Triggered
      ? WHATSAPP_MESSAGES.usageSoftWarning80('ai_requests', aiQuota.current, aiQuota.limit)
      : null;
    return { blocked: false, softWarning };
  }

  async function resolveAndPromptMultiKhataEntries(params: {
    senderPhone: string;
    messageId: string;
    activeBusiness: MemberBusinessRow;
    source: 'photo' | 'message';
    entries: Array<{
      customer_name?: string | null;
      amount?: number | string | null;
      transaction_type: 'CREDIT' | 'PAYMENT' | 'SALE';
      description?: string | null;
    }>;
    fallbackText: string;
    voiceTranscript?: string | null;
    now: Date;
  }): Promise<boolean> {
    const {
      senderPhone,
      messageId,
      activeBusiness,
      source,
      entries,
      fallbackText,
      voiceTranscript = null,
      now,
    } = params;
    const candidateEntries = entries.slice(0, 10);
    const resolvedEntries: Array<{
      transaction_type: 'CREDIT' | 'PAYMENT' | 'SALE';
      customer_id: string | null;
      customer_name: string | null;
      create_customer: boolean;
      amount: string;
      description: string | null;
      idempotency_key: string;
    }> = [];
    const newCustomerNames = new Set<string>();

    for (let idx = 0; idx < candidateEntries.length; idx += 1) {
      const item = candidateEntries[idx]!;
      const checkedAmount = validateBackendAmount(item.amount);
      if (!checkedAmount) {
        continue;
      }

      const rawName = item.customer_name?.trim() ?? null;
      if (item.transaction_type !== 'SALE' && !rawName) {
        continue;
      }

      if (item.transaction_type === 'SALE' && !rawName) {
        resolvedEntries.push({
          transaction_type: 'SALE',
          customer_id: null,
          customer_name: null,
          create_customer: false,
          amount: checkedAmount.formatted,
          description: item.description?.trim() ?? null,
          idempotency_key: `wa:${messageId}:${source}:${idx}`,
        });
        continue;
      }

      const matches = await customerService.search(activeBusiness.business_id, { q: rawName! });
      if (matches.length > 1) {
        if (candidateEntries.length === 1) {
          if (subscriptionService) {
            const decision = await subscriptionService.checkEntitlement(
              activeBusiness.business_id,
              { kind: 'write' },
            );
            if (!decision.allowed) {
              await whatsappClient.sendText(
                senderPhone,
                WHATSAPP_MESSAGES.subscriptionExpiredWriteBlocked(activeBusiness.business_name),
              );
              return false;
            }
          }
          const candidates = matches.slice(0, 10).map((m) => ({ id: m.id, name: m.name }));
          const actionTypeForList: 'CREDIT' | 'PAYMENT' =
            item.transaction_type === 'PAYMENT' ? 'PAYMENT' : 'CREDIT';
          await upsertConversationState(
            senderPhone,
            activeBusiness.business_id,
            {
              kind: 'select_customer',
              next_kind: 'tx',
              transaction_type: actionTypeForList,
              business_id: activeBusiness.business_id,
              amount: checkedAmount.formatted,
              description: item.description?.trim() ?? null,
              idempotency_key: `wa:${messageId}:${source}:0`,
              candidates,
            },
            new Date(now.getTime() + PENDING_ACTION_TTL_MS),
          );
          await whatsappClient.sendList(senderPhone, {
            body: WHATSAPP_MESSAGES.selectCustomerForAction({
              actionLabel: `${formatInrAmount(checkedAmount.formatted)} ${actionTypeForList === 'CREDIT' ? 'udhaar' : 'jama'}`,
              query: rawName!,
            }),
            buttonText: 'Customer Chunein',
            sectionTitle: 'Matching Customers',
            rows: candidates.map((c) => ({ id: `cust:${c.id}`, title: c.name })),
          });
          return true;
        }

        await whatsappClient.sendText(
          senderPhone,
          `"${rawName}" naam ke ${matches.length} customers hain (${matches.map((m) => m.name).join(', ')}). Kripya poora naam likh kar dubara bhejein.`,
        );
        return false;
      }

      if (matches.length === 1 && matches[0]) {
        resolvedEntries.push({
          transaction_type: item.transaction_type,
          customer_id: matches[0].id,
          customer_name: matches[0].name,
          create_customer: false,
          amount: checkedAmount.formatted,
          description: item.description?.trim() ?? null,
          idempotency_key: `wa:${messageId}:${source}:${idx}`,
        });
      } else {
        const normKey = rawName!.toLowerCase();
        const isNew = !newCustomerNames.has(normKey);
        newCustomerNames.add(normKey);
        resolvedEntries.push({
          transaction_type: item.transaction_type,
          customer_id: null,
          customer_name: rawName!,
          create_customer: isNew,
          amount: checkedAmount.formatted,
          description: item.description?.trim() ?? null,
          idempotency_key: `wa:${messageId}:${source}:${idx}`,
        });
      }
    }

    if (resolvedEntries.length === 0) {
      await whatsappClient.sendText(senderPhone, fallbackText);
      return false;
    }

    if (subscriptionService) {
      const decision = await subscriptionService.checkEntitlement(activeBusiness.business_id, {
        kind: resolvedEntries.some((e) => e.create_customer) ? 'create_customer' : 'write',
      });
      if (!decision.allowed) {
        const blockMsg =
          decision.reason === 'CUSTOMER_LIMIT_REACHED'
            ? WHATSAPP_MESSAGES.customerLimitReached(decision.subscription.limits.customers)
            : WHATSAPP_MESSAGES.subscriptionExpiredWriteBlocked(activeBusiness.business_name);
        await whatsappClient.sendText(senderPhone, blockMsg);
        return false;
      }
    }

    await upsertConversationState(
      senderPhone,
      activeBusiness.business_id,
      {
        kind: 'confirm_photo_entries',
        business_id: activeBusiness.business_id,
        entries: resolvedEntries,
      },
      new Date(now.getTime() + PENDING_ACTION_TTL_MS),
    );

    await sendConfirmWithOptionalTranscript(
      senderPhone,
      WHATSAPP_MESSAGES.confirmPhotoEntries({
        businessName: activeBusiness.business_name,
        source,
        items: resolvedEntries.map((entry) => ({
          customerName: entry.customer_name,
          createCustomer: entry.create_customer,
          actionType: entry.transaction_type,
          amount: entry.amount,
          description: entry.description,
        })),
      }),
      voiceTranscript,
    );
    return true;
  }

  async function sendConfirmWithOptionalTranscript(
    phoneE164: string,
    promptBody: string,
    voiceTranscript: string | null,
  ): Promise<void> {
    const body = voiceTranscript
      ? WHATSAPP_MESSAGES.withTranscriptPreview(voiceTranscript, promptBody)
      : promptBody;

    await whatsappClient.sendButtons(phoneE164, body, [
      { id: 'confirm_yes', title: 'Haan' },
      { id: 'confirm_no', title: 'Nahi' },
    ]);
  }

  async function executePendingConfirmation(params: {
    senderPhone: string;
    pending: PendingAction;
    memberships: MemberBusinessRow[];
  }): Promise<{ businessId: string; replyText: string }> {
    const { pending, memberships } = params;
    const verified = memberships.find((m) => m.business_id === pending.business_id);
    if (!verified || verified.business_status === 'suspended') {
      throw new Error('Business access no longer active');
    }

    const ctx = {
      businessId: verified.business_id,
      actorId: verified.user_id,
      role: verified.role,
    };

    if (pending.kind === 'confirm_add_customer') {
      const created = await customerService.create(
        ctx,
        {
          name: pending.customer_name,
          ...(pending.phone ? { phone: pending.phone } : {}),
        },
        pending.idempotency_key,
      );
      return {
        businessId: verified.business_id,
        replyText: WHATSAPP_MESSAGES.customerCreated(created.name),
      };
    }

    if (pending.kind === 'confirm_update_customer') {
      const updated = await customerService.update(ctx, pending.customer_id, {
        ...(pending.new_name ? { name: pending.new_name } : {}),
        ...(pending.phone ? { phone: pending.phone } : {}),
      });
      return {
        businessId: verified.business_id,
        replyText: WHATSAPP_MESSAGES.customerUpdated(updated.name),
      };
    }

    if (pending.kind === 'confirm_create_and_tx') {
      const created = await customerService.create(
        ctx,
        { name: pending.customer_name },
        pending.idempotency_key,
      );
      const txResult =
        pending.transaction_type === 'CREDIT'
          ? await ledgerService.addCredit(ctx, {
              customerId: created.id,
              amount: pending.amount,
              description: pending.description ?? 'WhatsApp udhaar',
              idempotencyKey: pending.idempotency_key,
            })
          : await ledgerService.recordPayment(ctx, {
              customerId: created.id,
              amount: pending.amount,
              description: pending.description ?? 'WhatsApp jama',
              idempotencyKey: pending.idempotency_key,
            });
      return {
        businessId: verified.business_id,
        replyText: WHATSAPP_MESSAGES.transactionSaved({
          actionType: pending.transaction_type,
          customerName: created.name,
          amount: pending.amount,
          newBalance: txResult.balance,
        }),
      };
    }

    if (pending.kind === 'confirm_tx') {
      let txResult;
      switch (pending.transaction_type) {
        case 'CREDIT':
          txResult = await ledgerService.addCredit(ctx, {
            customerId: pending.customer_id!,
            amount: pending.amount,
            description: pending.description ?? 'WhatsApp udhaar',
            idempotencyKey: pending.idempotency_key,
          });
          break;
        case 'PAYMENT':
          txResult = await ledgerService.recordPayment(ctx, {
            customerId: pending.customer_id!,
            amount: pending.amount,
            description: pending.description ?? 'WhatsApp jama',
            idempotencyKey: pending.idempotency_key,
          });
          break;
        case 'SALE':
          txResult = await ledgerService.recordSale(ctx, {
            customerId: pending.customer_id ?? undefined,
            amount: pending.amount,
            description: pending.description ?? 'WhatsApp cash sale',
            idempotencyKey: pending.idempotency_key,
          });
          break;
        case 'ADJUSTMENT':
          txResult = await ledgerService.adjust(ctx, {
            customerId: pending.customer_id!,
            amount: pending.amount,
            reason: pending.description ?? 'WhatsApp adjustment',
            idempotencyKey: pending.idempotency_key,
          });
          break;
      }

      return {
        businessId: verified.business_id,
        replyText: WHATSAPP_MESSAGES.transactionSaved({
          actionType: pending.transaction_type,
          customerName: pending.customer_name,
          amount: pending.amount,
          newBalance: txResult.balance,
        }),
      };
    }

    if (pending.kind === 'confirm_send_reminder') {
      if (!reminderService) {
        return {
          businessId: verified.business_id,
          replyText: WHATSAPP_MESSAGES.reminderNotSupportedYet(),
        };
      }

      const result = await reminderService.createAndSendManualReminder({
        businessId: verified.business_id,
        customerId: pending.customer_id,
        actorId: verified.user_id,
        includePaymentLink: true,
      });

      return {
        businessId: verified.business_id,
        replyText: result.sent
          ? WHATSAPP_MESSAGES.reminderSent({
              customerName: pending.customer_name,
              amount: result.amount,
              paymentUrl: result.paymentUrl,
            })
          : WHATSAPP_MESSAGES.reminderIneligible({
              customerName: pending.customer_name,
              reason: result.reason ?? result.status,
              balance: result.amount,
            }),
      };
    }

    if (pending.kind === 'confirm_milk') {
      if (!dairyService) {
        return {
          businessId: verified.business_id,
          replyText: WHATSAPP_MESSAGES.dairyOnlyFeature(),
        };
      }

      const savedItems: Array<{
        customerName: string;
        session: MilkSession;
        quantityLitres: string;
        totalAmount: string;
      }> = [];

      for (const entry of pending.entries) {
        const res = await dairyService.recordMilk(ctx, {
          customerId: entry.customer_id,
          recordDate: pending.record_date,
          session: entry.session,
          quantityLitres: entry.quantity_litres,
          fat: entry.fat ?? null,
          snf: entry.snf ?? null,
          rate: entry.rate,
          idempotencyKey: entry.idempotency_key,
        });
        savedItems.push({
          customerName: res.record.customer_name ?? entry.customer_name,
          session: res.record.session,
          quantityLitres: res.record.quantity_litres,
          totalAmount: res.record.total_amount,
        });
      }

      return {
        businessId: verified.business_id,
        replyText: WHATSAPP_MESSAGES.milkRecordsSaved(savedItems),
      };
    }

    if (pending.kind === 'confirm_photo_entries') {
      const createdCustomersByKey = new Map<string, { id: string; name: string }>();
      const savedItems: Array<{
        customerName: string | null;
        actionType: 'CREDIT' | 'PAYMENT' | 'SALE';
        amount: string;
        newBalance: string | null;
      }> = [];

      for (const entry of pending.entries) {
        let resolvedCustomerId = entry.customer_id;
        let resolvedCustomerName = entry.customer_name;

        if (!resolvedCustomerId && entry.create_customer && entry.customer_name) {
          const cacheKey = entry.customer_name.trim().toLowerCase();
          const cached = createdCustomersByKey.get(cacheKey);
          if (cached) {
            resolvedCustomerId = cached.id;
            resolvedCustomerName = cached.name;
          } else {
            const created = await customerService.create(
              ctx,
              { name: entry.customer_name },
              entry.idempotency_key,
            );
            resolvedCustomerId = created.id;
            resolvedCustomerName = created.name;
            createdCustomersByKey.set(cacheKey, { id: created.id, name: created.name });
          }
        }

        let txResult;
        switch (entry.transaction_type) {
          case 'CREDIT':
            txResult = await ledgerService.addCredit(ctx, {
              customerId: resolvedCustomerId!,
              amount: entry.amount,
              description: entry.description ?? 'WhatsApp photo udhaar',
              idempotencyKey: entry.idempotency_key,
            });
            break;
          case 'PAYMENT':
            txResult = await ledgerService.recordPayment(ctx, {
              customerId: resolvedCustomerId!,
              amount: entry.amount,
              description: entry.description ?? 'WhatsApp photo jama',
              idempotencyKey: entry.idempotency_key,
            });
            break;
          case 'SALE':
            txResult = await ledgerService.recordSale(ctx, {
              customerId: resolvedCustomerId ?? undefined,
              amount: entry.amount,
              description: entry.description ?? 'WhatsApp photo bikri',
              idempotencyKey: entry.idempotency_key,
            });
            break;
        }

        savedItems.push({
          customerName: resolvedCustomerName,
          actionType: entry.transaction_type,
          amount: entry.amount,
          newBalance: txResult.balance,
        });
      }

      return {
        businessId: verified.business_id,
        replyText: WHATSAPP_MESSAGES.photoEntriesSaved(savedItems),
      };
    }

    throw new Error('Invalid pending action kind');
  }

  async function promptManualReminderConfirmation(params: {
    senderPhone: string;
    businessId: string;
    businessName: string;
    customerId: string;
    customerName: string;
    idempotencyKey: string;
    voiceTranscript: string | null;
  }): Promise<void> {
    if (!reminderService) {
      await whatsappClient.sendText(
        params.senderPhone,
        WHATSAPP_MESSAGES.reminderNotSupportedYet(),
      );
      return;
    }

    const now = nowFn();
    const eligibility = await reminderService.checkEligibility({
      businessId: params.businessId,
      customerId: params.customerId,
      now,
    });

    if (!eligibility.eligible) {
      await whatsappClient.sendText(
        params.senderPhone,
        WHATSAPP_MESSAGES.reminderIneligible({
          customerName: params.customerName,
          reason: eligibility.reason ?? 'ineligible',
          balance: eligibility.balance,
        }),
      );
      return;
    }

    await upsertConversationState(
      params.senderPhone,
      params.businessId,
      {
        kind: 'confirm_send_reminder',
        business_id: params.businessId,
        customer_id: params.customerId,
        customer_name: params.customerName,
        amount: eligibility.balance,
        idempotency_key: params.idempotencyKey,
      },
      new Date(now.getTime() + PENDING_ACTION_TTL_MS),
    );

    await sendConfirmWithOptionalTranscript(
      params.senderPhone,
      WHATSAPP_MESSAGES.confirmSendReminder({
        customerName: params.customerName,
        balance: eligibility.balance,
        businessName: params.businessName,
      }),
      params.voiceTranscript,
    );
  }

  async function handleIntentResult(params: {
    senderPhone: string;
    messageId: string;
    activeBusiness: MemberBusinessRow;
    memberships: MemberBusinessRow[];
    intentResult: IntentResult;
    voiceTranscript: string | null;
  }): Promise<void> {
    const { senderPhone, messageId, activeBusiness, memberships, intentResult, voiceTranscript } =
      params;
    const now = nowFn();
    const idempotencyKey = `wa:${messageId}`;

    // Low confidence or missing fields -> ask clarification, never guess
    if (
      intentResult.intent !== 'unknown' &&
      (intentResult.confidence < confidenceThreshold ||
        (intentResult.missing_fields && intentResult.missing_fields.length > 0))
    ) {
      const clarification =
        intentResult.clarification_question ?? WHATSAPP_MESSAGES.lowConfidenceClarification();
      const body = voiceTranscript
        ? WHATSAPP_MESSAGES.withTranscriptPreview(voiceTranscript, clarification)
        : clarification;
      await whatsappClient.sendText(senderPhone, body);
      return;
    }

    if (subscriptionService && isWriteIntentName(intentResult.intent)) {
      const decision = await subscriptionService.checkEntitlement(activeBusiness.business_id, {
        kind: intentResult.intent === 'add_customer' ? 'create_customer' : 'write',
      });
      if (!decision.allowed) {
        const blockMsg =
          decision.reason === 'CUSTOMER_LIMIT_REACHED'
            ? WHATSAPP_MESSAGES.customerLimitReached(decision.subscription.limits.customers)
            : WHATSAPP_MESSAGES.subscriptionExpiredWriteBlocked(activeBusiness.business_name);
        await whatsappClient.sendText(senderPhone, blockMsg);
        return;
      }
    }

    switch (intentResult.intent) {
      case 'unknown': {
        const msg =
          intentResult.clarification_question ??
          (voiceTranscript
            ? WHATSAPP_MESSAGES.withTranscriptPreview(
                voiceTranscript,
                WHATSAPP_MESSAGES.unknownCommand(),
              )
            : WHATSAPP_MESSAGES.unknownCommand());
        await whatsappClient.sendText(senderPhone, msg);
        return;
      }

      case 'switch_business': {
        if (memberships.length < 2) {
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.businessSelected(activeBusiness.business_name),
          );
        } else {
          await sendBusinessChooser(senderPhone, memberships);
        }
        return;
      }

      case 'open_dashboard': {
        await sendDashboardMagicLink({
          senderPhone,
          userId: activeBusiness.user_id,
          businessName: activeBusiness.business_name,
          voiceTranscript,
        });
        return;
      }

      case 'get_daily_summary': {
        const summary = await ledgerService.getDailySummary(
          activeBusiness.business_id,
          intentResult.date ?? undefined,
        );
        await whatsappClient.sendText(
          senderPhone,
          WHATSAPP_MESSAGES.dailySummary(activeBusiness.business_name, summary),
        );
        return;
      }

      case 'get_sales_insights': {
        if (!salesAnalysisService) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.aiOutageFallback());
          return;
        }
        const analysis = await salesAnalysisService.analyzeBusinessSales({
          businessId: activeBusiness.business_id,
          businessType: activeBusiness.business_type,
          period: intentResult.period ?? '7d',
        });
        const reportBody = WHATSAPP_MESSAGES.salesAnalysisReport(
          activeBusiness.business_name,
          analysis,
        );
        await whatsappClient.sendText(
          senderPhone,
          voiceTranscript
            ? WHATSAPP_MESSAGES.withTranscriptPreview(voiceTranscript, reportBody)
            : reportBody,
        );
        return;
      }

      case 'send_reminder': {
        if (!reminderService) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.reminderNotSupportedYet());
          return;
        }
        const query = intentResult.customer_name?.trim();
        if (!query) {
          await whatsappClient.sendText(
            senderPhone,
            intentResult.clarification_question ?? 'Kis customer ko payment reminder bhejna hai?',
          );
          return;
        }
        const matches = await customerService.search(activeBusiness.business_id, { q: query });
        if (matches.length === 0) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.customerNotFound(query));
          return;
        }
        if (matches.length === 1 && matches[0]) {
          await promptManualReminderConfirmation({
            senderPhone,
            businessId: activeBusiness.business_id,
            businessName: activeBusiness.business_name,
            customerId: matches[0].id,
            customerName: matches[0].name,
            idempotencyKey,
            voiceTranscript,
          });
          return;
        }

        const candidates = matches.slice(0, 10).map((m) => ({ id: m.id, name: m.name }));
        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          {
            kind: 'select_customer',
            next_kind: 'reminder',
            business_id: activeBusiness.business_id,
            idempotency_key: idempotencyKey,
            candidates,
          },
          new Date(now.getTime() + PENDING_ACTION_TTL_MS),
        );
        await whatsappClient.sendList(senderPhone, {
          body: WHATSAPP_MESSAGES.selectCustomerForAction({
            actionLabel: 'payment reminder',
            query,
          }),
          buttonText: 'Customer Chunein',
          sectionTitle: 'Matching Customers',
          rows: candidates.map((c) => ({ id: `cust:${c.id}`, title: c.name })),
        });
        return;
      }

      case 'get_milk_summary': {
        if (activeBusiness.business_type !== 'dairy' || !dairyService) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.dairyOnlyFeature());
          return;
        }
        const parsedDate = intentResult.date
          ? IsoDateOnlySchema.safeParse(intentResult.date)
          : null;
        const targetDate = parsedDate?.success ? parsedDate.data : getIstDateString(now);
        const summary = await dairyService.getDailyCollection(
          activeBusiness.business_id,
          targetDate,
        );
        await whatsappClient.sendText(
          senderPhone,
          WHATSAPP_MESSAGES.milkDailySummary(activeBusiness.business_name, summary),
        );
        return;
      }

      case 'add_milk_record': {
        if (activeBusiness.business_type !== 'dairy' || !dairyService) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.dairyOnlyFeature());
          return;
        }

        const rawItems =
          intentResult.entries && intentResult.entries.length > 0
            ? intentResult.entries
            : [
                {
                  customer_name: intentResult.customer_name,
                  quantity_litres: intentResult.quantity_litres,
                  session: intentResult.session,
                  fat: intentResult.fat,
                  snf: intentResult.snf,
                  record_date: intentResult.record_date,
                },
              ];

        const firstDateCandidate = rawItems.find((i) => i.record_date)?.record_date;
        const parsedDate = firstDateCandidate
          ? IsoDateOnlySchema.safeParse(firstDateCandidate)
          : null;
        const recordDate = parsedDate?.success ? parsedDate.data : getIstDateString(now);

        const resolvedEntries: Array<{
          customer_id: string;
          customer_name: string;
          session: MilkSession;
          quantity_litres: string;
          fat: string | null;
          snf: string | null;
          rate: string;
          total_amount: string;
          idempotency_key: string;
        }> = [];

        for (let idx = 0; idx < rawItems.length; idx += 1) {
          const item = rawItems[idx]!;
          const cName = item.customer_name?.trim();
          if (!cName) {
            await whatsappClient.sendText(
              senderPhone,
              intentResult.clarification_question ?? 'Kis customer ka doodh likhna hai?',
            );
            return;
          }

          if (item.session !== 'morning' && item.session !== 'evening') {
            await whatsappClient.sendText(
              senderPhone,
              intentResult.clarification_question ??
                `${cName} ka subah ya shaam ka doodh likhna hai?`,
            );
            return;
          }

          const qtyRaw =
            typeof item.quantity_litres === 'string'
              ? normalizeDevanagariDigits(item.quantity_litres)
              : item.quantity_litres;
          const parsedQty = MilkQuantitySchema.safeParse(qtyRaw);
          if (!parsedQty.success) {
            await whatsappClient.sendText(
              senderPhone,
              intentResult.clarification_question ?? `${cName} ke kitne litre doodh likhna hai?`,
            );
            return;
          }

          const fatParsed =
            item.fat !== null && item.fat !== undefined
              ? FatSnfPercentSchema.safeParse(item.fat)
              : null;
          const snfParsed =
            item.snf !== null && item.snf !== undefined
              ? FatSnfPercentSchema.safeParse(item.snf)
              : null;

          const matches = await customerService.search(activeBusiness.business_id, { q: cName });
          if (matches.length === 0) {
            await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.customerNotFound(cName));
            return;
          }
          if (matches.length > 1) {
            await whatsappClient.sendText(
              senderPhone,
              `"${cName}" naam ke ${matches.length} customers hain (${matches.map((m) => m.name).join(', ')}). Kripya poora naam likhein.`,
            );
            return;
          }

          const matchedCustomer = matches[0]!;
          let preview: { rate: string; totalAmount: string };
          try {
            preview = await dairyService.previewRateAndTotal({
              businessId: activeBusiness.business_id,
              recordDate,
              quantityLitres: parsedQty.data,
              fat: fatParsed?.success ? fatParsed.data : null,
              snf: snfParsed?.success ? snfParsed.data : null,
            });
          } catch {
            await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.milkRateNotConfigured());
            return;
          }

          resolvedEntries.push({
            customer_id: matchedCustomer.id,
            customer_name: matchedCustomer.name,
            session: item.session,
            quantity_litres: parsedQty.data,
            fat: fatParsed?.success ? fatParsed.data : null,
            snf: snfParsed?.success ? snfParsed.data : null,
            rate: preview.rate,
            total_amount: preview.totalAmount,
            idempotency_key: `${idempotencyKey}:${idx}`,
          });
        }

        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          {
            kind: 'confirm_milk',
            business_id: activeBusiness.business_id,
            record_date: recordDate,
            entries: resolvedEntries,
          },
          new Date(now.getTime() + PENDING_ACTION_TTL_MS),
        );

        await sendConfirmWithOptionalTranscript(
          senderPhone,
          WHATSAPP_MESSAGES.confirmMilkRecords({
            businessName: activeBusiness.business_name,
            recordDate,
            items: resolvedEntries.map((e) => ({
              customerName: e.customer_name,
              session: e.session,
              quantityLitres: e.quantity_litres,
              rate: e.rate,
              totalAmount: e.total_amount,
            })),
          }),
          voiceTranscript,
        );
        return;
      }

      case 'check_balance': {
        const query = intentResult.customer_name?.trim();
        if (!query) {
          await whatsappClient.sendText(
            senderPhone,
            intentResult.clarification_question ?? WHATSAPP_MESSAGES.lowConfidenceClarification(),
          );
          return;
        }
        const matches = await customerService.search(activeBusiness.business_id, { q: query });
        if (matches.length === 0) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.customerNotFound(query));
        } else if (matches.length === 1 && matches[0]) {
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.balanceSingle(matches[0].name, matches[0].balance),
          );
        } else {
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.balanceMultiple(query, matches),
          );
        }
        return;
      }

      case 'get_history': {
        const query = intentResult.customer_name?.trim();
        if (!query) {
          await whatsappClient.sendText(
            senderPhone,
            intentResult.clarification_question ?? WHATSAPP_MESSAGES.lowConfidenceClarification(),
          );
          return;
        }
        const matches = await customerService.search(activeBusiness.business_id, { q: query });
        if (matches.length === 0) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.customerNotFound(query));
          return;
        }
        if (matches.length === 1 && matches[0]) {
          const statement = await ledgerService.getStatement(
            activeBusiness.business_id,
            matches[0].id,
            {
              from: intentResult.date_from ?? undefined,
              to: intentResult.date_to ?? undefined,
            },
          );
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.customerHistory(matches[0].name, statement),
          );
          return;
        }

        const candidates = matches.slice(0, 10).map((m) => ({ id: m.id, name: m.name }));
        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          {
            kind: 'select_customer',
            next_kind: 'history',
            business_id: activeBusiness.business_id,
            idempotency_key: idempotencyKey,
            candidates,
          },
          new Date(now.getTime() + PENDING_ACTION_TTL_MS),
        );
        await whatsappClient.sendList(senderPhone, {
          body: WHATSAPP_MESSAGES.selectCustomerForAction({
            actionLabel: 'khata history',
            query,
          }),
          buttonText: 'Customer Chunein',
          sectionTitle: 'Matching Customers',
          rows: candidates.map((c) => ({ id: `cust:${c.id}`, title: c.name })),
        });
        return;
      }

      case 'add_customer': {
        const customerName = intentResult.customer_name?.trim();
        if (!customerName) {
          await whatsappClient.sendText(
            senderPhone,
            intentResult.clarification_question ?? 'Customer ka naam kya rakhna hai?',
          );
          return;
        }
        let validatedPhone: string | null = null;
        if (intentResult.phone) {
          const parsedPhone = CustomerPhoneSchema.safeParse(intentResult.phone);
          if (parsedPhone.success) {
            validatedPhone = parsedPhone.data;
          }
        }
        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          {
            kind: 'confirm_add_customer',
            business_id: activeBusiness.business_id,
            customer_name: customerName,
            phone: validatedPhone,
            idempotency_key: idempotencyKey,
          },
          new Date(now.getTime() + PENDING_ACTION_TTL_MS),
        );
        await sendConfirmWithOptionalTranscript(
          senderPhone,
          WHATSAPP_MESSAGES.confirmAddCustomer({
            customerName,
            phone: validatedPhone,
            businessName: activeBusiness.business_name,
          }),
          voiceTranscript,
        );
        return;
      }

      case 'update_customer': {
        const query = intentResult.customer_name?.trim();
        if (!query || (!intentResult.new_name && !intentResult.phone)) {
          await whatsappClient.sendText(
            senderPhone,
            intentResult.clarification_question ?? WHATSAPP_MESSAGES.lowConfidenceClarification(),
          );
          return;
        }
        const matches = await customerService.search(activeBusiness.business_id, { q: query });
        if (matches.length === 0) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.customerNotFound(query));
          return;
        }
        let validatedPhone: string | null = null;
        if (intentResult.phone) {
          const parsedPhone = CustomerPhoneSchema.safeParse(intentResult.phone);
          if (parsedPhone.success) {
            validatedPhone = parsedPhone.data;
          }
        }
        if (matches.length === 1 && matches[0]) {
          await upsertConversationState(
            senderPhone,
            activeBusiness.business_id,
            {
              kind: 'confirm_update_customer',
              business_id: activeBusiness.business_id,
              customer_id: matches[0].id,
              current_name: matches[0].name,
              new_name: intentResult.new_name ?? null,
              phone: validatedPhone,
              idempotency_key: idempotencyKey,
            },
            new Date(now.getTime() + PENDING_ACTION_TTL_MS),
          );
          await sendConfirmWithOptionalTranscript(
            senderPhone,
            WHATSAPP_MESSAGES.confirmUpdateCustomer({
              currentName: matches[0].name,
              newName: intentResult.new_name ?? null,
              phone: validatedPhone,
              businessName: activeBusiness.business_name,
            }),
            voiceTranscript,
          );
          return;
        }

        const candidates = matches.slice(0, 10).map((m) => ({ id: m.id, name: m.name }));
        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          {
            kind: 'select_customer',
            next_kind: 'update',
            business_id: activeBusiness.business_id,
            new_name: intentResult.new_name ?? null,
            phone: validatedPhone,
            idempotency_key: idempotencyKey,
            candidates,
          },
          new Date(now.getTime() + PENDING_ACTION_TTL_MS),
        );
        await whatsappClient.sendList(senderPhone, {
          body: WHATSAPP_MESSAGES.selectCustomerForAction({
            actionLabel: 'update',
            query,
          }),
          buttonText: 'Customer Chunein',
          sectionTitle: 'Matching Customers',
          rows: candidates.map((c) => ({ id: `cust:${c.id}`, title: c.name })),
        });
        return;
      }

      case 'add_transaction':
      case 'record_payment': {
        if (intentResult.entries && intentResult.entries.length > 0) {
          const normalizedEntries = intentResult.entries.map((entry) => ({
            ...entry,
            transaction_type:
              intentResult.intent === 'record_payment' ? 'PAYMENT' : entry.transaction_type,
          }));
          await resolveAndPromptMultiKhataEntries({
            senderPhone,
            messageId,
            activeBusiness,
            source: 'message',
            entries: normalizedEntries,
            fallbackText:
              intentResult.clarification_question ?? WHATSAPP_MESSAGES.lowConfidenceClarification(),
            voiceTranscript,
            now,
          });
          return;
        }

        const txType =
          intentResult.intent === 'record_payment' ? 'PAYMENT' : intentResult.transaction_type;

        if (
          txType === 'ADJUSTMENT' &&
          activeBusiness.role !== 'owner' &&
          activeBusiness.role !== 'manager'
        ) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.roleDeniedForAdjustment());
          return;
        }

        const checkedAmount = validateBackendAmount(intentResult.amount);
        if (!checkedAmount) {
          await whatsappClient.sendText(
            senderPhone,
            intentResult.clarification_question ?? WHATSAPP_MESSAGES.invalidAmount(maxAmountInr),
          );
          return;
        }

        const customerName = intentResult.customer_name?.trim() ?? null;
        if (txType !== 'SALE' && !customerName) {
          await whatsappClient.sendText(
            senderPhone,
            intentResult.clarification_question ?? 'Kis customer ke naam par likhna hai?',
          );
          return;
        }

        if (txType === 'SALE' && !customerName) {
          await upsertConversationState(
            senderPhone,
            activeBusiness.business_id,
            {
              kind: 'confirm_tx',
              transaction_type: 'SALE',
              business_id: activeBusiness.business_id,
              customer_id: null,
              customer_name: null,
              amount: checkedAmount.formatted,
              description: intentResult.description ?? null,
              idempotency_key: idempotencyKey,
            },
            new Date(now.getTime() + PENDING_ACTION_TTL_MS),
          );
          await sendConfirmWithOptionalTranscript(
            senderPhone,
            WHATSAPP_MESSAGES.confirmPendingAction({
              actionType: 'SALE',
              customerName: null,
              amount: checkedAmount.formatted,
              businessName: activeBusiness.business_name,
              isLargeAmount: checkedAmount.isLarge,
            }),
            voiceTranscript,
          );
          return;
        }

        const matches = await customerService.search(activeBusiness.business_id, {
          q: customerName!,
        });

        if (matches.length === 0) {
          if (txType === 'CREDIT' || txType === 'PAYMENT') {
            await upsertConversationState(
              senderPhone,
              activeBusiness.business_id,
              {
                kind: 'confirm_create_and_tx',
                transaction_type: txType,
                business_id: activeBusiness.business_id,
                customer_name: customerName!,
                amount: checkedAmount.formatted,
                description: intentResult.description ?? null,
                idempotency_key: idempotencyKey,
              },
              new Date(now.getTime() + PENDING_ACTION_TTL_MS),
            );
            await sendConfirmWithOptionalTranscript(
              senderPhone,
              WHATSAPP_MESSAGES.offerCreateCustomerAndTx({
                customerName: customerName!,
                actionType: txType,
                amount: checkedAmount.formatted,
                businessName: activeBusiness.business_name,
              }),
              voiceTranscript,
            );
          } else {
            await whatsappClient.sendText(
              senderPhone,
              WHATSAPP_MESSAGES.customerNotFound(customerName!),
            );
          }
          return;
        }

        if (matches.length === 1 && matches[0]) {
          await upsertConversationState(
            senderPhone,
            activeBusiness.business_id,
            {
              kind: 'confirm_tx',
              transaction_type: txType,
              business_id: activeBusiness.business_id,
              customer_id: matches[0].id,
              customer_name: matches[0].name,
              amount: checkedAmount.formatted,
              description: intentResult.description ?? null,
              idempotency_key: idempotencyKey,
            },
            new Date(now.getTime() + PENDING_ACTION_TTL_MS),
          );
          await sendConfirmWithOptionalTranscript(
            senderPhone,
            WHATSAPP_MESSAGES.confirmPendingAction({
              actionType: txType,
              customerName: matches[0].name,
              amount: checkedAmount.formatted,
              businessName: activeBusiness.business_name,
              isLargeAmount: checkedAmount.isLarge,
            }),
            voiceTranscript,
          );
          return;
        }

        // Ambiguous customer match (2+): show list to choose, never guess
        const candidates = matches.slice(0, 10).map((m) => ({ id: m.id, name: m.name }));
        const actionTypeForList: 'CREDIT' | 'PAYMENT' = txType === 'PAYMENT' ? 'PAYMENT' : 'CREDIT';
        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          {
            kind: 'select_customer',
            next_kind: 'tx',
            transaction_type: actionTypeForList,
            business_id: activeBusiness.business_id,
            amount: checkedAmount.formatted,
            description: intentResult.description ?? null,
            idempotency_key: idempotencyKey,
            candidates,
          },
          new Date(now.getTime() + PENDING_ACTION_TTL_MS),
        );
        await whatsappClient.sendList(senderPhone, {
          body: WHATSAPP_MESSAGES.selectCustomerForAction({
            actionLabel: `${formatInrAmount(checkedAmount.formatted)} ${actionTypeForList === 'CREDIT' ? 'udhaar' : 'jama'}`,
            query: customerName!,
          }),
          buttonText: 'Customer Chunein',
          sectionTitle: 'Matching Customers',
          rows: candidates.map((c) => ({ id: `cust:${c.id}`, title: c.name })),
        });
      }
    }
  }

  async function handleSingleMessage(
    msg: WhatsAppInboundMessage,
    confirmedAction: unknown,
  ): Promise<void> {
    const senderPhone = normalizeMetaPhoneToE164(msg.from);
    const extracted = extractInboundContent(msg);

    let resolvedBusinessId: string | null = null;

    try {
      if (extracted.kind === 'unsupported') {
        await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.unknownCommand());
        await markMessageStatus(msg.id, 'done');
        return;
      }

      if (reminderService && isCustomerOptOutMessage(extracted)) {
        const optOut = await reminderService.handleCustomerOptOutByPhone(senderPhone);
        if (optOut.matchedCount > 0) {
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.customerOptedOut(optOut.businessNames),
          );
          await markMessageStatus(msg.id, 'done');
          return;
        }
      }

      const memberRes = await pool.query<MemberBusinessRow>(
        `SELECT
           u.id AS user_id,
           b.id AS business_id,
           b.name AS business_name,
           b.business_type,
           b.status AS business_status,
           u.disabled_at::text AS user_disabled_at,
           bm.role
         FROM public.users_profile u
         INNER JOIN public.business_members bm
           ON bm.user_id = u.id
          AND bm.status = 'active'
         INNER JOIN public.businesses b
           ON b.id = bm.business_id
         WHERE u.phone_e164 = $1
         ORDER BY b.created_at ASC, b.name ASC, b.id ASC`,
        [senderPhone],
      );

      const memberships = memberRes.rows;

      if (memberships.some((m) => m.user_disabled_at !== null)) {
        await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.userDisabled());
        await markMessageStatus(msg.id, 'done');
        return;
      }

      if (confirmedAction) {
        const pending = PendingActionSchema.parse(confirmedAction);
        const outcome = await executePendingConfirmation({ senderPhone, pending, memberships });
        await whatsappClient.sendText(senderPhone, outcome.replyText);
        await markMessageStatus(msg.id, 'done', { businessId: outcome.businessId });
        return;
      }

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
        let onboardingKind: 'text' | 'button' = extracted.kind === 'text' ? 'text' : 'button';
        let onboardingValue =
          extracted.kind === 'text' || extracted.kind === 'button' || extracted.kind === 'list'
            ? extracted.value
            : '';

        if (extracted.kind === 'audio' && mediaClient) {
          try {
            const downloaded = await mediaClient.downloadMedia(extracted.mediaId);
            const transcript = await aiProvider.transcribe({
              audioBuffer: downloaded.buffer,
              mimeType: downloaded.mimeType,
            });
            if (transcript.trim()) {
              onboardingKind = 'text';
              onboardingValue = transcript.trim();
            }
          } catch (voiceOnboardErr) {
            logger?.warn(
              { err: voiceOnboardErr, messageId: msg.id },
              'Voice onboarding transcription failed',
            );
          }
        }

        if (!onboardingValue.trim() || extracted.kind === 'image') {
          await whatsappClient.sendText(
            senderPhone,
            'Onboarding ke liye kripya text mein apni dukaan ka naam likhein.',
          );
          await markMessageStatus(msg.id, 'done');
          return;
        }

        const onboardResult = await onboardingService.handleOnboardingMessage({
          phone_e164: senderPhone,
          kind: onboardingKind,
          value: onboardingValue,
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

      // Explicit business selection from interactive list (`biz:<uuid>`)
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
        if (
          extracted.kind === 'text' &&
          isDashboardOrMagicLinkRequest(extracted.value) &&
          memberships[0] &&
          memberships.some((m) => m.business_status !== 'suspended')
        ) {
          await sendDashboardMagicLink({
            senderPhone,
            userId: memberships[0].user_id,
            businessName: 'HisabAI',
          });
          await markMessageStatus(msg.id, 'done');
          return;
        }
        await upsertConversationState(senderPhone, null, null, null);
        await sendBusinessChooser(senderPhone, memberships);
        await markMessageStatus(msg.id, 'done');
        return;
      }

      resolvedBusinessId = activeBusiness.business_id;
      await markMessageStatus(msg.id, 'processing', { businessId: resolvedBusinessId });

      if (activeBusiness.business_status === 'suspended') {
        await upsertConversationState(senderPhone, activeBusiness.business_id, null, null);
        await whatsappClient.sendText(
          senderPhone,
          WHATSAPP_MESSAGES.businessSuspended(activeBusiness.business_name),
        );
        await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
        return;
      }

      let waSoftWarning: string | null = null;
      if (subscriptionService) {
        const waQuota = await subscriptionService.consumeQuota(
          activeBusiness.business_id,
          'whatsapp_messages',
        );
        if (waQuota.blocked100) {
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.usageBlocked100('whatsapp_messages', waQuota.limit),
          );
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }
        if (waQuota.warning80Triggered) {
          waSoftWarning = WHATSAPP_MESSAGES.usageSoftWarning80(
            'whatsapp_messages',
            waQuota.current,
            waQuota.limit,
          );
        }
      }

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
        if (!pendingAction || pendingAction.kind === 'select_customer') {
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

        if (subscriptionService) {
          const createsCustomer =
            pendingAction.kind === 'confirm_add_customer' ||
            pendingAction.kind === 'confirm_create_and_tx' ||
            (pendingAction.kind === 'confirm_photo_entries' &&
              pendingAction.entries.some((entry) => entry.create_customer));
          const decision = await subscriptionService.checkEntitlement(pendingAction.business_id, {
            kind: createsCustomer ? 'create_customer' : 'write',
          });
          if (!decision.allowed) {
            await upsertConversationState(senderPhone, activeBusiness.business_id, null, null);
            const blockMsg =
              decision.reason === 'CUSTOMER_LIMIT_REACHED'
                ? WHATSAPP_MESSAGES.customerLimitReached(decision.subscription.limits.customers)
                : WHATSAPP_MESSAGES.subscriptionExpiredWriteBlocked(activeBusiness.business_name);
            await whatsappClient.sendText(senderPhone, blockMsg);
            await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
            return;
          }
        }

        const claimRes = await pool.query(
          `WITH claimed AS (
             UPDATE public.conversation_state
             SET pending_action = NULL, expires_at = NULL, updated_at = $2
             WHERE phone_e164 = $1
               AND pending_action = $3::jsonb
               AND (expires_at IS NULL OR expires_at > $2::timestamptz)
             RETURNING id
           )
           UPDATE public.whatsapp_messages
           SET confirmed_action = $3::jsonb
           WHERE message_id = $4 AND EXISTS (SELECT 1 FROM claimed)
           RETURNING id`,
          [senderPhone, now.toISOString(), JSON.stringify(convRow?.pending_action), msg.id],
        );
        if (claimRes.rows.length === 0) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.noPendingAction());
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        const outcome = await executePendingConfirmation({
          senderPhone,
          pending: pendingAction,
          memberships,
        });
        await whatsappClient.sendText(senderPhone, outcome.replyText);
        if (waSoftWarning) {
          await whatsappClient.sendText(senderPhone, waSoftWarning);
        }
        await markMessageStatus(msg.id, 'done', { businessId: outcome.businessId });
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

        if (pendingAction.next_kind === 'history') {
          const statement = await ledgerService.getStatement(
            activeBusiness.business_id,
            candidate.id,
          );
          await upsertConversationState(senderPhone, activeBusiness.business_id, null, null);
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.customerHistory(candidate.name, statement),
          );
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        if (pendingAction.next_kind === 'update') {
          await upsertConversationState(
            senderPhone,
            activeBusiness.business_id,
            {
              kind: 'confirm_update_customer',
              business_id: activeBusiness.business_id,
              customer_id: candidate.id,
              current_name: candidate.name,
              new_name: pendingAction.new_name ?? null,
              phone: pendingAction.phone ?? null,
              idempotency_key: pendingAction.idempotency_key,
            },
            new Date(now.getTime() + PENDING_ACTION_TTL_MS),
          );
          await sendConfirmWithOptionalTranscript(
            senderPhone,
            WHATSAPP_MESSAGES.confirmUpdateCustomer({
              currentName: candidate.name,
              newName: pendingAction.new_name ?? null,
              phone: pendingAction.phone ?? null,
              businessName: activeBusiness.business_name,
            }),
            null,
          );
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        if (pendingAction.next_kind === 'reminder') {
          await upsertConversationState(senderPhone, activeBusiness.business_id, null, null);
          await promptManualReminderConfirmation({
            senderPhone,
            businessId: activeBusiness.business_id,
            businessName: activeBusiness.business_name,
            customerId: candidate.id,
            customerName: candidate.name,
            idempotencyKey: pendingAction.idempotency_key,
            voiceTranscript: null,
          });
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        // next_kind === 'tx'
        const txType = pendingAction.transaction_type ?? 'CREDIT';
        const txAmount = pendingAction.amount ?? '0.00';
        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          {
            kind: 'confirm_tx',
            transaction_type: txType,
            business_id: activeBusiness.business_id,
            customer_id: candidate.id,
            customer_name: candidate.name,
            amount: txAmount,
            description: pendingAction.description ?? null,
            idempotency_key: pendingAction.idempotency_key,
          },
          new Date(now.getTime() + PENDING_ACTION_TTL_MS),
        );
        await sendConfirmWithOptionalTranscript(
          senderPhone,
          WHATSAPP_MESSAGES.confirmPendingAction({
            actionType: txType,
            customerName: candidate.name,
            amount: txAmount,
            businessName: activeBusiness.business_name,
          }),
          null,
        );
        await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
        return;
      }

      if (convRow?.active_business_id !== activeBusiness.business_id) {
        await upsertConversationState(
          senderPhone,
          activeBusiness.business_id,
          pendingAction,
          pendingExpiresAt,
        );
      }

      if (extracted.kind === 'image') {
        if (!mediaClient || !aiProvider.extractFromImage) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.aiOutageFallback());
          await markMessageStatus(msg.id, 'failed', {
            businessId: resolvedBusinessId,
            error: 'Image extraction not configured',
          });
          return;
        }

        const customerNames = await fetchCandidateCustomerNames(activeBusiness.business_id);
        const quota = await consumeAiQuotaIfEnabled(
          activeBusiness.business_id,
          senderPhone,
          msg.id,
        );
        if (quota.blocked) {
          return;
        }
        const aiSoftWarning = quota.softWarning;

        let photoResult;
        try {
          const downloaded = await mediaClient.downloadMedia(extracted.mediaId, 'image/jpeg');
          photoResult = await runWithAIBusinessContext(activeBusiness.business_id, () =>
            aiProvider.extractFromImage!(
              {
                imageBuffer: downloaded.buffer,
                mimeType: downloaded.mimeType,
                caption: extracted.caption,
              },
              { customerNames },
            ),
          );
        } catch (photoErr) {
          logger?.error({ err: photoErr, messageId: msg.id }, 'Photo khata extraction failed');
          await markMessageStatus(msg.id, 'failed', {
            businessId: resolvedBusinessId,
            error: 'Photo extraction failed',
          });
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.aiOutageFallback());
          return;
        }

        if (photoResult.confidence < confidenceThreshold || photoResult.entries.length === 0) {
          await whatsappClient.sendText(
            senderPhone,
            photoResult.clarification_question ?? WHATSAPP_MESSAGES.photoUnreadable(),
          );
          if (waSoftWarning) await whatsappClient.sendText(senderPhone, waSoftWarning);
          if (aiSoftWarning) await whatsappClient.sendText(senderPhone, aiSoftWarning);
          await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
          return;
        }

        await resolveAndPromptMultiKhataEntries({
          senderPhone,
          messageId: msg.id,
          activeBusiness,
          source: 'photo',
          entries: photoResult.entries,
          fallbackText: photoResult.clarification_question ?? WHATSAPP_MESSAGES.photoUnreadable(),
          now,
        });

        if (waSoftWarning) await whatsappClient.sendText(senderPhone, waSoftWarning);
        if (aiSoftWarning) await whatsappClient.sendText(senderPhone, aiSoftWarning);
        await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
        return;
      }

      // 3. Voice note -> download & transcribe -> run same AI pipeline
      let messageForAI: string;
      let voiceTranscript: string | null = null;

      if (extracted.kind === 'audio') {
        if (!mediaClient) {
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.aiOutageFallback());
          await markMessageStatus(msg.id, 'failed', {
            businessId: resolvedBusinessId,
            error: 'Media client not configured',
          });
          return;
        }

        try {
          const downloaded = await mediaClient.downloadMedia(extracted.mediaId);
          voiceTranscript = await runWithAIBusinessContext(activeBusiness.business_id, () =>
            aiProvider.transcribe({
              audioBuffer: downloaded.buffer,
              mimeType: downloaded.mimeType,
            }),
          );
          if (!voiceTranscript.trim()) {
            await whatsappClient.sendText(
              senderPhone,
              WHATSAPP_MESSAGES.lowConfidenceClarification(),
            );
            await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
            return;
          }
          messageForAI = voiceTranscript.trim();
        } catch (voiceErr) {
          logger?.error({ err: voiceErr, messageId: msg.id }, 'Voice note processing failed');
          await markMessageStatus(msg.id, 'failed', {
            businessId: resolvedBusinessId,
            error: 'Voice transcription failed',
          });
          await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.aiOutageFallback());
          return;
        }
      } else {
        messageForAI =
          extracted.kind === 'text' ? extracted.value : (extracted.title ?? extracted.value);
      }

      // Quick static menu / magic-link shortcuts without requiring AI tokens
      if (/^(menu|help|madad)$/i.test(messageForAI.trim())) {
        await whatsappClient.sendText(
          senderPhone,
          WHATSAPP_MESSAGES.menu(activeBusiness.business_name, memberships.length >= 2),
        );
        await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
        return;
      }

      if (isDashboardOrMagicLinkRequest(messageForAI)) {
        await sendDashboardMagicLink({
          senderPhone,
          userId: activeBusiness.user_id,
          businessName: activeBusiness.business_name,
          voiceTranscript,
        });
        if (waSoftWarning) {
          await whatsappClient.sendText(senderPhone, waSoftWarning);
        }
        await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
        return;
      }

      // 4. Fetch ONLY candidate customer names for this business (no IDs, no balances, no other tenants)
      const customerNames = await fetchCandidateCustomerNames(activeBusiness.business_id);

      // 5. Extract intent via AIProvider (with business_id bound only for backend ai_processing_logs)
      const quota = await consumeAiQuotaIfEnabled(activeBusiness.business_id, senderPhone, msg.id);
      if (quota.blocked) {
        return;
      }
      const aiSoftWarning = quota.softWarning;

      let intentResult: IntentResult;
      try {
        intentResult = await runWithAIBusinessContext(activeBusiness.business_id, () =>
          aiProvider.extractIntent(
            {
              message: messageForAI,
              isVoiceTranscript: voiceTranscript !== null,
            },
            { customerNames },
          ),
        );
      } catch (aiErr) {
        logger?.error({ err: aiErr, messageId: msg.id }, 'AI intent extraction failed');
        await markMessageStatus(msg.id, 'failed', {
          businessId: resolvedBusinessId,
          error: 'AI provider unavailable',
        });
        await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.aiOutageFallback());
        return;
      }

      await handleIntentResult({
        senderPhone,
        messageId: msg.id,
        activeBusiness,
        memberships,
        intentResult,
        voiceTranscript,
      });

      if (subscriptionService && isReadIntentName(intentResult.intent)) {
        const readCheck = await subscriptionService.checkEntitlement(activeBusiness.business_id, {
          kind: 'read',
        });
        if (readCheck.expired) {
          await whatsappClient.sendText(
            senderPhone,
            WHATSAPP_MESSAGES.subscriptionExpiredRenewalNotice(activeBusiness.business_name),
          );
        }
      }

      if (waSoftWarning) {
        await whatsappClient.sendText(senderPhone, waSoftWarning);
      }
      if (aiSoftWarning) {
        await whatsappClient.sendText(senderPhone, aiSoftWarning);
      }

      await markMessageStatus(msg.id, 'done', { businessId: resolvedBusinessId });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unexpected processing error';
      logger?.error({ err: error, messageId: msg.id }, 'Failed processing WhatsApp message');
      await markMessageStatus(msg.id, 'failed', {
        businessId: resolvedBusinessId,
        error: errorMessage.slice(0, 500),
      });
      try {
        await whatsappClient.sendText(senderPhone, WHATSAPP_MESSAGES.friendlyFailure());
      } catch {
        // already logged outbound failure in whatsappClient
      }
    }
  }

  async function enqueueWebhookPayload(payload: WhatsAppWebhookPayload): Promise<void> {
    const messages = [];
    for (const entry of payload.entry) {
      for (const { value } of entry.changes) {
        for (const status of value.statuses ?? []) {
          logger?.info(
            { messageId: status.id, deliveryStatus: status.status, timestamp: status.timestamp },
            'WhatsApp message delivery status update',
          );
        }

        for (const message of value.messages ?? []) {
          messages.push({
            sender_phone: normalizeMetaPhoneToE164(message.from),
            message_id: message.id,
            message_type: message.type,
            content_reference: extractInboundContent(message).contentReference,
            inbound_message: message,
          });
        }
      }
    }

    if (messages.length === 0) return;
    await pool.query(
      `INSERT INTO public.whatsapp_messages
         (sender_phone, message_id, message_type, content_reference, inbound_message)
       SELECT sender_phone, message_id, message_type, content_reference, inbound_message
       FROM jsonb_to_recordset($1::jsonb) AS message(
         sender_phone text, message_id text, message_type text, content_reference text, inbound_message jsonb
       )
       ON CONFLICT (message_id) DO NOTHING`,
      [JSON.stringify(messages)],
    );
    for (const message of messages) queuedSenders.add(message.sender_phone);
    void startDrain();
  }

  async function processSender(senderPhone: string): Promise<void> {
    const lock = await pool.connect();
    try {
      await lock.query('BEGIN');
      // Serialize each conversation. The lock is released if the worker dies.
      const claim = await lock.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtextextended('hisabai.whatsapp:' || $1, 0)) AS acquired",
        [senderPhone],
      );
      if (!claim.rows[0]?.acquired) return;

      while (true) {
        const next = await lock.query<{
          inbound_message: WhatsAppInboundMessage;
          confirmed_action: unknown;
        }>(
          `SELECT inbound_message, confirmed_action
           FROM public.whatsapp_messages
           WHERE sender_phone = $1 AND inbound_message IS NOT NULL
             AND processing_status IN ('received', 'processing')
           ORDER BY queue_position
           LIMIT 1`,
          [senderPhone],
        );
        const job = next.rows[0];
        if (!job) return;
        await markMessageStatus(job.inbound_message.id, 'processing');
        await handleSingleMessage(job.inbound_message, job.confirmed_action);
      }
    } finally {
      try {
        await lock.query('ROLLBACK');
        lock.release();
      } catch (error) {
        lock.release(error instanceof Error ? error : true);
      }
    }
  }

  function startDrain(): Promise<void> {
    drainTask ??= (async () => {
      try {
        while (queuedSenders.size > 0 || recoveryRequested) {
          if (recoveryRequested) {
            recoveryRequested = false;
            const pending = await pool.query<{ sender_phone: string }>(
              `SELECT sender_phone
               FROM public.whatsapp_messages
               WHERE inbound_message IS NOT NULL AND processing_status IN ('received', 'processing')
                 AND created_at <= now() - interval '5 seconds'
               GROUP BY sender_phone ORDER BY min(queue_position) LIMIT 100`,
            );
            for (const { sender_phone } of pending.rows) queuedSenders.add(sender_phone);
          }
          for (const sender of queuedSenders) {
            queuedSenders.delete(sender);
            await processSender(sender);
          }
        }
      } catch (error) {
        logger?.error({ err: error }, 'WhatsApp queue drain failed');
      } finally {
        drainTask = undefined;
      }
    })();
    return drainTask;
  }

  function drainQueue(): Promise<void> {
    recoveryRequested = true;
    return startDrain();
  }

  async function waitForIdle(): Promise<void> {
    await drainTask;
  }

  return {
    async processWebhookPayload(payload: WhatsAppWebhookPayload): Promise<void> {
      await enqueueWebhookPayload(payload);
      await waitForIdle();
    },
    enqueueWebhookPayload,
    drainQueue,
    waitForIdle,
  };
}
