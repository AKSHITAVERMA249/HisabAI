REVOKE UPDATE ON TABLE public.users_profile FROM authenticated;
GRANT UPDATE (name, language) ON TABLE public.users_profile TO authenticated;

CREATE OR REPLACE FUNCTION public.business_role(p_business_id uuid)
RETURNS public.business_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT bm.role
  FROM public.business_members bm
  JOIN public.users_profile u ON u.id = bm.user_id
  WHERE bm.business_id = p_business_id
    AND bm.user_id = auth.uid()
    AND bm.status = 'active'
    AND u.disabled_at IS NULL
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_business_member(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.business_role(p_business_id) IS NOT NULL;
$$;
