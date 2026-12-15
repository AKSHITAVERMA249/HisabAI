import { z } from 'zod';

export const WhatsAppHubVerifyQuerySchema = z.object({
  'hub.mode': z.string(),
  'hub.verify_token': z.string(),
  'hub.challenge': z.string(),
});

export const WhatsAppProcessingStatusSchema = z.enum(['received', 'processing', 'done', 'failed']);

export const WhatsAppInboundMessageSchema = z
  .object({
    from: z.string().min(1),
    id: z.string().min(1),
    timestamp: z.string().optional(),
    type: z.string().min(1),
    text: z.object({ body: z.string() }).optional(),
    interactive: z
      .object({
        type: z.string(),
        button_reply: z.object({ id: z.string(), title: z.string() }).optional(),
        list_reply: z
          .object({ id: z.string(), title: z.string(), description: z.string().optional() })
          .optional(),
      })
      .optional(),
    audio: z
      .object({
        id: z.string(),
        mime_type: z.string().optional(),
        voice: z.boolean().optional(),
      })
      .optional(),
    image: z
      .object({
        id: z.string(),
        mime_type: z.string().optional(),
        sha256: z.string().optional(),
        caption: z.string().optional(),
      })
      .optional(),
    button: z
      .object({
        payload: z.string().optional(),
        text: z.string(),
      })
      .optional(),
  })
  .passthrough();

export const WhatsAppStatusCallbackSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    timestamp: z.string().optional(),
    recipient_id: z.string().optional(),
  })
  .passthrough();

export const WhatsAppWebhookPayloadSchema = z.object({
  object: z.string(),
  entry: z
    .array(
      z.object({
        id: z.string().optional(),
        changes: z.array(
          z.object({
            field: z.string(),
            value: z
              .object({
                messaging_product: z.string().optional(),
                metadata: z
                  .object({
                    display_phone_number: z.string().optional(),
                    phone_number_id: z.string().optional(),
                  })
                  .optional(),
                messages: z.array(WhatsAppInboundMessageSchema).optional(),
                statuses: z.array(WhatsAppStatusCallbackSchema).optional(),
              })
              .passthrough(),
          }),
        ),
      }),
    )
    .default([]),
});

export type WhatsAppProcessingStatus = z.infer<typeof WhatsAppProcessingStatusSchema>;
export type WhatsAppInboundMessage = z.infer<typeof WhatsAppInboundMessageSchema>;
export type WhatsAppStatusCallback = z.infer<typeof WhatsAppStatusCallbackSchema>;
export type WhatsAppWebhookPayload = z.infer<typeof WhatsAppWebhookPayloadSchema>;
