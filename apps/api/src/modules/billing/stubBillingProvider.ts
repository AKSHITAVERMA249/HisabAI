import crypto from 'node:crypto';
import type { BillingCheckoutInput, BillingCheckoutResult, BillingProvider } from './types.js';

export function createStubBillingProvider(apiPublicUrl: string): BillingProvider {
  return {
    name: 'stub',

    async createCheckoutSession(input: BillingCheckoutInput): Promise<BillingCheckoutResult> {
      const subId = `sub_stub_${crypto.randomBytes(6).toString('hex')}`;
      return {
        provider: 'stub',
        providerSubscriptionId: subId,
        checkoutUrl: `${apiPublicUrl}/billing/stub/checkout/${subId}?plan=${encodeURIComponent(input.planId)}`,
        status: 'active',
      };
    },

    async cancelSubscription(providerSubscriptionId: string): Promise<void> {
      void providerSubscriptionId;
    },
  };
}
