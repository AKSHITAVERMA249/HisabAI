-- SPEC 04: WhatsApp Cloud API integration (whatsapp_messages, conversation_state, RLS).
-- Continues existing migration numbering without altering prior migrations.

CREATE TYPE public.whatsapp_processing_status AS ENUM (
  'received',
  'processing',
  'done',
  'failed'
);

CREATE TABLE public.whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  sender_phone text NOT NULL CHECK (sender_phone ~ '^\+[1-9][0-9]{6,14}$'),
  message_id text UNIQUE NOT NULL CHECK (length(btrim(message_id)) > 0),
  message_type text NOT NULL,
  content_reference text,
  processing_status public.whatsapp_processing_status NOT NULL DEFAULT 'received',
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_whatsapp_messages_business_created
  ON public.whatsapp_messages (business_id, created_at);

CREATE INDEX idx_whatsapp_messages_sender_created
  ON public.whatsapp_messages (sender_phone, created_at);

CREATE TABLE public.conversation_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164 text UNIQUE NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  active_business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  pending_action jsonb,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.whatsapp_messages,
  public.conversation_state
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.whatsapp_messages,
  public.conversation_state
TO service_role;
