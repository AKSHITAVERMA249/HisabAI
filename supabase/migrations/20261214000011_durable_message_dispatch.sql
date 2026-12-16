ALTER TABLE public.whatsapp_messages
  ADD COLUMN queue_position bigint GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN inbound_message jsonb,
  ADD COLUMN confirmed_action jsonb;

CREATE INDEX idx_whatsapp_messages_queue
  ON public.whatsapp_messages (queue_position)
  WHERE inbound_message IS NOT NULL AND processing_status IN ('received', 'processing');

ALTER TABLE public.reminders ADD COLUMN dispatch_started_at timestamptz;

-- One active dispatch per customer, even when two runs create separate reminder rows.
CREATE UNIQUE INDEX idx_reminders_active_dispatch
  ON public.reminders (business_id, customer_id)
  WHERE dispatch_started_at IS NOT NULL;

ALTER TABLE public.customers
  ADD COLUMN whatsapp_creation_key text,
  ADD CONSTRAINT customers_whatsapp_creation_key_unique UNIQUE (business_id, whatsapp_creation_key);
