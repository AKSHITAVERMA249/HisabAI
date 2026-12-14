-- SPEC 02b: WhatsApp-native onboarding sessions and single-use magic-link tokens.
-- RLS enabled with zero client policies (backend service role only).

CREATE TABLE public.onboarding_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164 text UNIQUE NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  state text NOT NULL CHECK (
    state IN ('NEW', 'ASK_SHOP_NAME', 'ASK_BUSINESS_TYPE', 'ASK_FIRST_ENTRY', 'COMPLETED')
  ),
  collected jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE public.magic_link_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text UNIQUE NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_magic_link_tokens_user_created_at
  ON public.magic_link_tokens (user_id, created_at);

ALTER TABLE public.onboarding_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.magic_link_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.onboarding_sessions,
  public.magic_link_tokens
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.onboarding_sessions,
  public.magic_link_tokens
TO service_role;
