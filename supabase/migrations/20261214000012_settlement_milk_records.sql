ALTER TABLE public.settlements ADD COLUMN milk_record_ids uuid[];

-- Recover legacy line items only when the records available at posting reconcile.
WITH snapshots AS (
  SELECT s.id, array_agg(m.id) AS record_ids
  FROM public.settlements s
  JOIN public.milk_records m
    ON m.business_id = s.business_id
   AND m.customer_id = s.customer_id
   AND m.record_date BETWEEN s.period_start AND s.period_end
   AND m.created_at <= s.created_at
  GROUP BY s.id, s.total_milk_amount
  HAVING SUM(m.total_amount) = s.total_milk_amount
)
UPDATE public.settlements s
SET milk_record_ids = snapshots.record_ids
FROM snapshots
WHERE s.id = snapshots.id;
