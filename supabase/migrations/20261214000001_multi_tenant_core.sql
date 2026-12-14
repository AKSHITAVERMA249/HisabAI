-- SPEC 02a: Multi-tenant core (users_profile, businesses, business_members, audit_logs, helpers, RLS).
-- Do not edit the SPEC 01 foundation migration.

CREATE TYPE public.business_type AS ENUM ('shopkeeper', 'dairy');
CREATE TYPE public.business_status AS ENUM ('trial', 'active', 'suspended');
CREATE TYPE public.business_role AS ENUM ('owner', 'manager', 'staff');
CREATE TYPE public.membership_status AS ENUM ('active', 'invited', 'removed');

CREATE TABLE public.users_profile (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  phone_e164 text UNIQUE NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  name text,
  language text NOT NULL DEFAULT 'hinglish',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  business_type public.business_type NOT NULL,
  status public.business_status NOT NULL DEFAULT 'trial',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.business_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.business_role NOT NULL,
  status public.membership_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, user_id)
);

CREATE INDEX idx_business_members_user_status
  ON public.business_members (user_id, status);

CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid REFERENCES public.businesses(id),
  actor_id uuid REFERENCES auth.users(id),
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_business_created_at
  ON public.audit_logs (business_id, created_at);

-- Helper functions (SECURITY DEFINER, STABLE, locked search_path)
CREATE OR REPLACE FUNCTION public.is_business_member(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.business_id = p_business_id
      AND bm.user_id = auth.uid()
      AND bm.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.business_role(p_business_id uuid)
RETURNS public.business_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT bm.role
  FROM public.business_members bm
  WHERE bm.business_id = p_business_id
    AND bm.user_id = auth.uid()
    AND bm.status = 'active'
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.is_business_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_business_member(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.business_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.business_role(uuid) TO authenticated, service_role;

-- Enable RLS on all four tables
ALTER TABLE public.users_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Lock down table privileges; anon receives zero access
REVOKE ALL ON TABLE
  public.users_profile,
  public.businesses,
  public.business_members,
  public.audit_logs
FROM PUBLIC, anon, authenticated;

GRANT SELECT, UPDATE ON TABLE public.users_profile TO authenticated;
GRANT SELECT ON TABLE public.businesses, public.business_members, public.audit_logs TO authenticated;

GRANT ALL ON TABLE public.users_profile, public.businesses, public.business_members TO service_role;
GRANT SELECT, INSERT ON TABLE public.audit_logs TO service_role;
REVOKE UPDATE, DELETE ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated, service_role;

-- RLS policies
CREATE POLICY users_profile_select_own
  ON public.users_profile
  FOR SELECT
  TO authenticated
  USING (id = auth.uid());

CREATE POLICY users_profile_update_own
  ON public.users_profile
  FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

CREATE POLICY businesses_select_member
  ON public.businesses
  FOR SELECT
  TO authenticated
  USING (public.is_business_member(id));

CREATE POLICY business_members_select_member
  ON public.business_members
  FOR SELECT
  TO authenticated
  USING (public.is_business_member(business_id));

CREATE POLICY audit_logs_select_owner_or_manager
  ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (
    business_id IS NOT NULL
    AND public.business_role(business_id) IN ('owner', 'manager')
  );

-- Append-only trigger enforcement on audit_logs (blocks UPDATE/DELETE for all roles)
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM PUBLIC, anon;

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();
