-- SPEC 03: Core khata engine (customers, transactions, ledger_entries, composite FKs, RLS, append-only).
-- Continues existing migration numbering without altering prior migrations.

CREATE TYPE public.transaction_type AS ENUM (
  'CREDIT',
  'PAYMENT',
  'SALE',
  'ADJUSTMENT',
  'REVERSAL'
);

CREATE TABLE public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  name_normalized text NOT NULL CHECK (length(btrim(name_normalized)) > 0),
  phone text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{6,14}$'),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE INDEX idx_customers_business_name_normalized
  ON public.customers (business_id, name_normalized);

CREATE UNIQUE INDEX idx_customers_business_phone_unique
  ON public.customers (business_id, phone)
  WHERE phone IS NOT NULL;

CREATE TABLE public.transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid,
  transaction_type public.transaction_type NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  description text,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reverses_transaction_id uuid,
  UNIQUE (business_id, id),
  UNIQUE (business_id, idempotency_key),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id),
  FOREIGN KEY (business_id, reverses_transaction_id) REFERENCES public.transactions(business_id, id),
  CHECK (transaction_type IN ('SALE', 'REVERSAL') OR customer_id IS NOT NULL),
  CHECK ((transaction_type = 'REVERSAL') = (reverses_transaction_id IS NOT NULL))
);

CREATE UNIQUE INDEX idx_transactions_single_reversal
  ON public.transactions (business_id, reverses_transaction_id)
  WHERE reverses_transaction_id IS NOT NULL;

CREATE INDEX idx_transactions_business_created_at
  ON public.transactions (business_id, created_at);

CREATE TABLE public.ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  payment_id uuid,
  entry_type public.transaction_type NOT NULL CHECK (
    entry_type IN ('CREDIT', 'PAYMENT', 'ADJUSTMENT', 'REVERSAL')
  ),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id),
  FOREIGN KEY (business_id, transaction_id) REFERENCES public.transactions(business_id, id)
);

CREATE INDEX idx_ledger_entries_business_customer_created
  ON public.ledger_entries (business_id, customer_id, created_at);

CREATE INDEX idx_ledger_entries_business_transaction
  ON public.ledger_entries (business_id, transaction_id);

-- Balance = SUM(ledger_entries.amount) computed in DB; never stored/denormalized.
-- Positive balance = customer owes business.
CREATE OR REPLACE VIEW public.customer_balances
WITH (security_invoker = true) AS
SELECT
  c.business_id,
  c.id AS customer_id,
  COALESCE(SUM(le.amount), 0)::numeric(14,2) AS balance
FROM public.customers c
LEFT JOIN public.ledger_entries le
  ON le.business_id = c.business_id
 AND le.customer_id = c.id
GROUP BY c.business_id, c.id;

-- Append-only enforcement on financial rows (ledger_entries and transactions)
CREATE OR REPLACE FUNCTION public.prevent_financial_row_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_financial_row_mutation() FROM PUBLIC, anon;

CREATE TRIGGER trg_ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON public.ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_financial_row_mutation();

CREATE TRIGGER trg_transactions_append_only
  BEFORE UPDATE OR DELETE ON public.transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_financial_row_mutation();

-- RLS on all tenant-owned khata tables
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.customers,
  public.transactions,
  public.ledger_entries,
  public.customer_balances
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.customers,
  public.transactions,
  public.ledger_entries,
  public.customer_balances
TO authenticated;

GRANT ALL ON TABLE public.customers TO service_role;
GRANT SELECT, INSERT ON TABLE public.transactions, public.ledger_entries TO service_role;
GRANT SELECT ON TABLE public.customer_balances TO service_role;

REVOKE UPDATE, DELETE ON TABLE
  public.transactions,
  public.ledger_entries
FROM PUBLIC, anon, authenticated, service_role;

CREATE POLICY customers_select_member
  ON public.customers
  FOR SELECT
  TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY transactions_select_member
  ON public.transactions
  FOR SELECT
  TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY ledger_entries_select_member
  ON public.ledger_entries
  FOR SELECT
  TO authenticated
  USING (public.is_business_member(business_id));
