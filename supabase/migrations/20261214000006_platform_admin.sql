-- SPEC 07: Super Admin platform_admins, support_access_grants, user disable column, and strict RLS.
-- Continues existing migration numbering without altering prior migrations.

CREATE TYPE public.platform_admin_role AS ENUM ('super_admin', 'support');

CREATE TABLE public.platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.platform_admin_role NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.support_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES public.platform_admins(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  granted_by uuid NOT NULL REFERENCES public.platform_admins(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_support_access_grants_lookup
  ON public.support_access_grants (admin_id, business_id, expires_at);

ALTER TABLE public.users_profile
  ADD COLUMN IF NOT EXISTS disabled_at timestamptz;

ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_access_grants ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.platform_admins,
  public.support_access_grants
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.platform_admins,
  public.support_access_grants
TO service_role;
