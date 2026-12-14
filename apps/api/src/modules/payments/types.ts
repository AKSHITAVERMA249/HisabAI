export interface CreatePaymentLinkInput {
  businessId: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  providerAccountId: string;
  amount: string;
  currency: 'INR';
  idempotencyKey: string;
  description?: string;
}

export interface CreatedPaymentLink {
  providerLinkId: string;
  paymentUrl: string;
  expiresAt: Date;
}

export interface ParsedPaymentWebhookEvent {
  providerEventId: string;
  eventType: 'payment.captured' | 'payment.failed' | 'settlement.processed' | 'refund.processed';
  providerLinkId: string;
  providerPaymentId: string;
  providerAccountId: string;
  amount?: string;
  currency: string;
  settlementId?: string;
}

export interface PaymentProvider {
  readonly name: string;
  createPaymentLink(input: CreatePaymentLinkInput): Promise<CreatedPaymentLink>;
  verifyWebhookSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): boolean;
  parseWebhookEvent(payload: unknown): ParsedPaymentWebhookEvent;
}
