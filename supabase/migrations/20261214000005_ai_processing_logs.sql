-- SPEC 05: AI processing logs with token tracking and tenant-scoped RLS.
-- Continues existing migration numbering without altering prior migrations.

CREATE TABLE public.ai_processing_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  intent text,
  model text NOT NULL,
  input_tokens integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  status text NOT NULL CHECK (status IN ('success', 'retry_success', 'validation_failed', 'error')),
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ai_processing_logs_business_created
  ON public.ai_processing_logs (business_id, created_at);

ALTER TABLE public.ai_processing_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ai_processing_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ai_processing_logs TO authenticated;
GRANT SELECT, INSERT ON TABLE public.ai_processing_logs TO service_role;

CREATE POLICY ai_processing_logs_select_owner_or_manager
  ON public.ai_processing_logs
  FOR SELECT
  TO authenticated
  USING (public.business_role(business_id) IN ('owner', 'manager'));
