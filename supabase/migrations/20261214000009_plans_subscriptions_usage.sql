-- SPEC 10: Plans, Subscriptions, Usage Metering & RLS.

CREATE TYPE public.subscription_status AS ENUM (
  'trialing',
  'active',
  'past_due',
  'expired',
  'cancelled'
);

CREATE TABLE public.plans (
  id text PRIMARY KEY CHECK (length(btrim(id)) > 0),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  price_inr numeric(10,2) NOT NULL DEFAULT 0 CHECK (price_inr >= 0),
  billing_cycle_days integer NOT NULL DEFAULT 30 CHECK (billing_cycle_days >= 1),
  limits jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.plans (id, name, price_inr, billing_cycle_days, limits, is_active)
VALUES
  (
    'trial',
    'Free Trial (14 Days)',
    0.00,
    14,
    '{"messages_per_month": 250, "customers": 50, "staff": 2, "ai_requests": 200}'::jsonb,
    true
  ),
  (
    'starter',
    'Starter Plan',
    299.00,
    30,
    '{"messages_per_month": 1000, "customers": 300, "staff": 5, "ai_requests": 800}'::jsonb,
    true
  ),
  (
    'growth',
    'Growth Plan',
    699.00,
    30,
    '{"messages_per_month": 5000, "customers": 2000, "staff": 20, "ai_requests": 4000}'::jsonb,
    true
  ),
  (
    'dairy_pro',
    'Dairy Pro Plan',
    999.00,
    30,
    '{"messages_per_month": 10000, "customers": 5000, "staff": 30, "ai_requests": 8000}'::jsonb,
    true
  )
ON CONFLICT (id) DO NOTHING;

CREATE TABLE public.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid UNIQUE NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  plan_id text NOT NULL REFERENCES public.plans(id),
  status public.subscription_status NOT NULL DEFAULT 'trialing',
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  trial_ends_at timestamptz,
  provider text NOT NULL DEFAULT 'stub',
  provider_subscription_id text,
  expiry_notified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_subscriptions_status_expires
  ON public.subscriptions (status, expires_at);

CREATE TABLE public.usage_counters (
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  whatsapp_messages_count integer NOT NULL DEFAULT 0 CHECK (whatsapp_messages_count >= 0),
  ai_requests_count integer NOT NULL DEFAULT 0 CHECK (ai_requests_count >= 0),
  warned_wa_80 boolean NOT NULL DEFAULT false,
  warned_ai_80 boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, period_month)
);

ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usage_counters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.plans,
  public.subscriptions,
  public.usage_counters
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.plans,
  public.subscriptions,
  public.usage_counters
TO authenticated;

GRANT ALL ON TABLE
  public.plans,
  public.subscriptions,
  public.usage_counters
TO service_role;

CREATE POLICY plans_select_authenticated
  ON public.plans FOR SELECT TO authenticated
  USING (is_active = true);

CREATE POLICY subscriptions_select_member
  ON public.subscriptions FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY usage_counters_select_member
  ON public.usage_counters FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
