# Razorpay Multi-Merchant Settlement Feasibility Analysis (HisabAI)

## 1. Executive Summary

Plain single-merchant **Razorpay Payment Links** **cannot** support per-merchant bank settlement for HisabAI's multi-tenant shopkeepers and dairy farmers:

- Standard Payment Links collect funds directly into the **single platform Razorpay account** under one KYC entity.
- Under Reserve Bank of India (RBI) Payment Aggregator (PA) guidelines, a SaaS platform cannot arbitrarily collect customer funds into its own pool and disburse to third-party merchants without Payment Aggregator authorization or a compliant Razorpay multi-party/partner structure.

To enable direct bank settlement per shopkeeper/dairy business, HisabAI must adopt either **Razorpay Partner Program + Sub-Merchant Onboarding** (recommended for SaaS independence & RBI alignment) or **Razorpay Route (Linked Accounts + Transfers)**. Until commercial onboarding is approved, Spec 08 implements `MockProvider` behind the swappable `PaymentProvider` interface.

---

## 2. Option Comparison

| Dimension                      | Plain Payment Links (Single Account)     | Razorpay Partner Program (Sub-Merchants)                                              | Razorpay Route (Linked Accounts)                                        |
| :----------------------------- | :--------------------------------------- | :------------------------------------------------------------------------------------ | :---------------------------------------------------------------------- |
| **Per-Merchant Settlement**    | No (settles to HisabAI only)             | **Yes** (direct to merchant bank)                                                     | **Yes** (transfer split from platform)                                  |
| **RBI PA Compliance**          | High risk if disbursing to third parties | **Best fit** (each shopkeeper is a KYC'd merchant)                                    | Allowed for marketplace/aggregator flows with PA eligibility            |
| **Sub-Merchant KYC**           | None for tenants                         | Digital KYC via CKYC / DigiLocker / Partner APIs                                      | Linked account KYC + penny-drop bank verification (~24h cooling period) |
| **Platform Turnover Criteria** | Standard                                 | Partner Program agreement + partner OAuth / onboarding                                | Requires GST filings / marketplace turnover criteria                    |
| **Fee Structure**              | ~2% + GST gateway fee                    | Standard merchant pricing (~2% + GST) borne per merchant; partner commission optional | ~2% + GST gateway fee **plus** ~0.1% + GST Route transfer fee           |
| **Refund & Dispute Liability** | Platform bears full dispute risk         | Sub-merchant balance handles refunds                                                  | Managed centrally or reversed from linked account                       |

---

## 3. Sub-Merchant Onboarding & KYC Flow

1. **Partner Program (Recommended Long-Term)**:
   - HisabAI registers as a Razorpay Tech Partner.
   - Each HisabAI `business_id` completes sub-merchant onboarding (PAN, GST/Udyam or proprietorship proof, bank account penny-drop, CKYC/DigiLocker) via Partner APIs or OAuth (`X-Razorpay-Account` / OAuth bearer per `merchant_payment_accounts`).
   - Once activated, HisabAI calls Razorpay Payment Links API **on behalf of that sub-merchant's `account_id`**.
   - Funds settle on Razorpay's T+1/T+2 schedule directly to the shopkeeper's verified bank account; HisabAI never holds merchant funds in custody.

2. **Razorpay Route (Alternative if Collecting Platform Commission)**:
   - Shopkeepers are onboarded as Linked Accounts (`acc_...`).
   - Payment Link attaches `transfers: [{ account: acc_id, amount, currency: 'INR', on_hold: false }]`.
   - Note: New linked accounts are subject to a verification/cooling window (~24 hours) before transfers execute, and Route adds ~0.1% + GST on split transfers.

---

## 4. Webhook Security, Events & Settlement Tracking

1. **Raw-Body HMAC Signature Verification**:
   - Razorpay signs exact HTTP request bytes with `HMAC-SHA256(rawBody, webhookSecret)` passed in the `X-Razorpay-Signature` header.
   - Express MUST verify `req.rawBody` **before** reading JSON fields (already handled by `apps/api/src/middleware/rawBody.ts` for `/api/webhooks/*`).

2. **Required Events & Ledger Separation**:
   - **`payment_link.paid` / `payment.captured`**: Only captured payments (`status === 'captured'`, amounts in paise `/ 100`) verified against `merchant_payment_accounts` and `payment_requests` may append a `PAYMENT` transaction to `ledger_entries`.
   - **`payment_link.partially_paid`**: Supports `accept_partial: true` links; transitions `payment_requests.status` to `PARTIALLY_PAID`, increments `amount_paid`, and records the partial capture in `ledger_entries`.
   - **`transfer.processed` / `settlement.processed`**: Tracked strictly on `payments.settlement_status` (`PENDING -> SETTLED`, storing `settlement_id` / UTR and `settled_at`). Settlements **never** create duplicate customer ledger rows.
   - **`refund.processed`**: Must trigger a compensating reversal or refund record, never an `UPDATE`/`DELETE` on `ledger_entries`.

3. **Idempotency & Mismatch Controls**:
   - Store `UNIQUE(provider, provider_event_id)` in `provider_webhook_events` and `UNIQUE(provider, provider_payment_id)` in `payments`.
   - Reject and flag any webhook where `provider_account_id` does not match the `business_id`'s `merchant_payment_accounts` row, currency != `INR`, or captured amount exceeds remaining `amount_requested`.

---

## 5. Recommendation for HisabAI

1. **Phase 1 (Spec 08 — Current)**: Ship complete payment domain tables, strict raw-body webhook validation, mismatch flagging, partial-payment accounting, and `MockProvider` behind `PaymentProvider`.
2. **Phase 2 (Post Commercial Onboarding)**: Register in the **Razorpay Partner Program**, complete partner OAuth + CKYC sub-merchant onboarding into `merchant_payment_accounts`, and drop in `RazorpayProvider` implementing `PaymentProvider` without changing `paymentService`, `ledgerService`, or reminder workflows.
