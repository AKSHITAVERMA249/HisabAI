-- SPEC 08: Reminders and Payments (multi-tenant, composite FKs, RLS, idempotency).
-- Continues existing migration numbering without altering prior migrations.

CREATE TYPE public.reminder_status AS ENUM (
  'pending',
  'approved',
  'sent',
  'cancelled',
  'failed'
);

CREATE TYPE public.payment_request_status AS ENUM (
  'CREATED',
  'PENDING',
  'PARTIALLY_PAID',
  'PAID',
  'FAILED',
  'EXPIRED',
  'REFUNDED'
);

CREATE TYPE public.settlement_status AS ENUM (
  'NOT_APPLICABLE',
  'PENDING',
  'PROCESSING',
  'SETTLED',
  'FAILED'
);

-- ==========================================
-- PART A: REMINDERS
-- ==========================================

CREATE TABLE public.business_reminder_settings (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  auto_reminders_enabled boolean NOT NULL DEFAULT false,
  intervals_days integer[] NOT NULL DEFAULT '{0,2,7}',
  dedup_window_hours integer NOT NULL DEFAULT 24 CHECK (dedup_window_hours >= 1 AND dedup_window_hours <= 720),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.customer_reminder_preferences (
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  whatsapp_opt_in boolean NOT NULL DEFAULT true,
  opted_out_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, customer_id),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id) ON DELETE CASCADE
);

-- ==========================================
-- PART B: PAYMENTS (PRD SCHEMA)
-- ==========================================

CREATE TABLE public.merchant_payment_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid UNIQUE NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_account_id text NOT NULL CHECK (length(btrim(provider_account_id)) > 0),
  kyc_status text NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending', 'verified', 'rejected')),
  is_active boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_account_id),
  UNIQUE (business_id, id)
);

CREATE TABLE public.payment_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  merchant_account_id uuid NOT NULL,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_link_id text,
  payment_url text,
  amount_requested numeric(14,2) NOT NULL CHECK (amount_requested > 0),
  amount_paid numeric(14,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status public.payment_request_status NOT NULL DEFAULT 'CREATED',
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, idempotency_key),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id),
  FOREIGN KEY (business_id, merchant_account_id) REFERENCES public.merchant_payment_accounts(business_id, id)
);

CREATE UNIQUE INDEX idx_payment_requests_provider_link
  ON public.payment_requests (provider, provider_link_id)
  WHERE provider_link_id IS NOT NULL;

CREATE INDEX idx_payment_requests_business_customer
  ON public.payment_requests (business_id, customer_id, created_at);

CREATE TABLE public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  payment_request_id uuid NOT NULL,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_payment_id text NOT NULL CHECK (length(btrim(provider_payment_id)) > 0),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status text NOT NULL CHECK (status IN ('captured', 'failed', 'refunded')),
  settlement_status public.settlement_status NOT NULL DEFAULT 'PENDING',
  settlement_id text,
  settled_at timestamptz,
  ledger_transaction_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_payment_id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id),
  FOREIGN KEY (business_id, payment_request_id) REFERENCES public.payment_requests(business_id, id),
  FOREIGN KEY (business_id, ledger_transaction_id) REFERENCES public.transactions(business_id, id)
);

CREATE INDEX idx_payments_business_customer_created
  ON public.payments (business_id, customer_id, created_at);

CREATE TABLE public.provider_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_event_id text NOT NULL CHECK (length(btrim(provider_event_id)) > 0),
  event_type text NOT NULL,
  signature_valid boolean NOT NULL,
  processing_status text NOT NULL CHECK (
    processing_status IN ('received', 'processed', 'ignored', 'flagged', 'failed')
  ),
  mismatch_reason text,
  business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id)
);

-- ==========================================
-- REMINDERS & LOGS (AFTER PAYMENT_REQUESTS)
-- ==========================================

CREATE TABLE public.reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  reminder_type text NOT NULL CHECK (
    reminder_type IN ('manual', 'auto_due', 'auto_plus_2d', 'auto_plus_7d')
  ),
  scheduled_at timestamptz NOT NULL,
  status public.reminder_status NOT NULL DEFAULT 'pending',
  payment_request_id uuid,
  approved_by uuid REFERENCES auth.users(id),
  sent_at timestamptz,
  cancelled_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id),
  FOREIGN KEY (business_id, payment_request_id) REFERENCES public.payment_requests(business_id, id)
);

CREATE INDEX idx_reminders_due_pending
  ON public.reminders (status, scheduled_at);

CREATE INDEX idx_reminders_business_customer
  ON public.reminders (business_id, customer_id, created_at);

CREATE TABLE public.reminder_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  reminder_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  channel text NOT NULL DEFAULT 'whatsapp',
  template_name text,
  status text NOT NULL CHECK (status IN ('sent', 'skipped', 'failed', 'cancelled')),
  provider_message_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, reminder_id) REFERENCES public.reminders(business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id)
);

-- ==========================================
-- ROW LEVEL SECURITY
-- ==========================================

ALTER TABLE public.business_reminder_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_reminder_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminder_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_payment_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.business_reminder_settings,
  public.customer_reminder_preferences,
  public.reminders,
  public.reminder_logs,
  public.merchant_payment_accounts,
  public.payment_requests,
  public.payments,
  public.provider_webhook_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.business_reminder_settings,
  public.customer_reminder_preferences,
  public.reminders,
  public.reminder_logs,
  public.merchant_payment_accounts,
  public.payment_requests,
  public.payments
TO authenticated;

GRANT ALL ON TABLE
  public.business_reminder_settings,
  public.customer_reminder_preferences,
  public.reminders,
  public.reminder_logs,
  public.merchant_payment_accounts,
  public.payment_requests,
  public.payments,
  public.provider_webhook_events
TO service_role;

CREATE POLICY business_reminder_settings_select_member
  ON public.business_reminder_settings FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY customer_reminder_preferences_select_member
  ON public.customer_reminder_preferences FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY reminders_select_member
  ON public.reminders FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY reminder_logs_select_member
  ON public.reminder_logs FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY merchant_payment_accounts_select_member
  ON public.merchant_payment_accounts FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY payment_requests_select_member
  ON public.payment_requests FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY payments_select_member
  ON public.payments FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
