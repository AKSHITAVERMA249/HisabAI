export interface BillingCheckoutInput {
  businessId: string;
  planId: string;
  planName: string;
  priceInr: string;
  billingCycleDays: number;
}

export interface BillingCheckoutResult {
  provider: string;
  providerSubscriptionId: string;
  checkoutUrl: string;
  status: 'active' | 'pending';
}

export interface BillingProvider {
  readonly name: string;
  createCheckoutSession(input: BillingCheckoutInput): Promise<BillingCheckoutResult>;
  cancelSubscription(providerSubscriptionId: string): Promise<void>;
}
