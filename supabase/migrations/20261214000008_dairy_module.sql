-- SPEC 09: Dairy Module (settings, rates, optional fat/SNF chart, milk_records, settlements, RLS).

CREATE TYPE public.milk_session AS ENUM (
  'morning',
  'evening'
);

CREATE TYPE public.settlement_record_status AS ENUM (
  'generated',
  'reversed'
);

CREATE TABLE public.business_dairy_settings (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  allow_multiple_entries_per_session boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.milk_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  rate numeric(8,2) NOT NULL CHECK (rate > 0),
  effective_from date NOT NULL,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE INDEX idx_milk_rates_lookup
  ON public.milk_rates (business_id, effective_from DESC, created_at DESC);

CREATE TABLE public.milk_fat_snf_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  min_fat numeric(4,2) NOT NULL CHECK (min_fat >= 0 AND min_fat <= 99.99),
  max_fat numeric(4,2) NOT NULL CHECK (max_fat >= min_fat AND max_fat <= 99.99),
  min_snf numeric(4,2) NOT NULL DEFAULT 0 CHECK (min_snf >= 0 AND min_snf <= 99.99),
  max_snf numeric(4,2) NOT NULL DEFAULT 99.99 CHECK (max_snf >= min_snf AND max_snf <= 99.99),
  rate numeric(8,2) NOT NULL CHECK (rate > 0),
  effective_from date NOT NULL,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE INDEX idx_milk_fat_snf_rates_lookup
  ON public.milk_fat_snf_rates (business_id, effective_from DESC, created_at DESC);

CREATE TABLE public.milk_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  record_date date NOT NULL,
  session public.milk_session NOT NULL,
  quantity_litres numeric(8,2) NOT NULL CHECK (quantity_litres > 0),
  fat numeric(4,2) CHECK (fat IS NULL OR (fat >= 0 AND fat <= 99.99)),
  snf numeric(4,2) CHECK (snf IS NULL OR (snf >= 0 AND snf <= 99.99)),
  rate numeric(8,2) NOT NULL CHECK (rate > 0),
  total_amount numeric(14,2) NOT NULL CHECK (total_amount >= 0),
  allow_multiple boolean NOT NULL DEFAULT false,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, idempotency_key),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id)
);

-- Enforce single entry per customer/date/session unless business enables multiple entries.
CREATE UNIQUE INDEX idx_milk_records_unique_session
  ON public.milk_records (business_id, customer_id, record_date, session)
  WHERE allow_multiple = false;

CREATE INDEX idx_milk_records_business_date
  ON public.milk_records (business_id, record_date, session, customer_id);

CREATE TABLE public.settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  total_milk_amount numeric(14,2) NOT NULL CHECK (total_milk_amount >= 0),
  advances numeric(14,2) NOT NULL DEFAULT 0 CHECK (advances >= 0),
  deductions numeric(14,2) NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  net_payable numeric(14,2) NOT NULL,
  status public.settlement_record_status NOT NULL DEFAULT 'generated',
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  milk_ledger_transaction_id uuid NOT NULL,
  deduction_ledger_transaction_id uuid,
  reversal_transaction_id uuid,
  deduction_reversal_transaction_id uuid,
  reversed_at timestamptz,
  reversed_by uuid REFERENCES auth.users(id),
  reversal_reason text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, idempotency_key),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id),
  FOREIGN KEY (business_id, milk_ledger_transaction_id) REFERENCES public.transactions(business_id, id),
  FOREIGN KEY (business_id, deduction_ledger_transaction_id) REFERENCES public.transactions(business_id, id),
  FOREIGN KEY (business_id, reversal_transaction_id) REFERENCES public.transactions(business_id, id),
  FOREIGN KEY (business_id, deduction_reversal_transaction_id) REFERENCES public.transactions(business_id, id)
);

-- One active settlement per customer & period; corrections use reversal.
CREATE UNIQUE INDEX idx_settlements_unique_active_period
  ON public.settlements (business_id, customer_id, period_start, period_end)
  WHERE status = 'generated';

CREATE INDEX idx_settlements_business_period
  ON public.settlements (business_id, period_start, period_end, customer_id);

ALTER TABLE public.business_dairy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.milk_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.milk_fat_snf_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.milk_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settlements ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.business_dairy_settings,
  public.milk_rates,
  public.milk_fat_snf_rates,
  public.milk_records,
  public.settlements
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.business_dairy_settings,
  public.milk_rates,
  public.milk_fat_snf_rates,
  public.milk_records,
  public.settlements
TO authenticated;

GRANT ALL ON TABLE
  public.business_dairy_settings,
  public.milk_rates,
  public.milk_fat_snf_rates,
  public.milk_records,
  public.settlements
TO service_role;

CREATE POLICY business_dairy_settings_select_member
  ON public.business_dairy_settings FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY milk_rates_select_member
  ON public.milk_rates FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY milk_fat_snf_rates_select_member
  ON public.milk_fat_snf_rates FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY milk_records_select_member
  ON public.milk_records FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY settlements_select_member
  ON public.settlements FOR SELECT TO authenticated
  USING (public.is_business_member(business_id));
