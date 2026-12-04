-- Backfill: every item a machine has already sold gets a coil, as the sales
-- trigger now does for new items. Alias, product and price come from the most
-- recent sale of that item that has them; capacity stays NULL ("new" in the
-- dashboard) until set by hand. Idempotent.

INSERT INTO public.coils (machine_id, item_number, alias, product_id, item_price)
SELECT s.machine_id,
       s.item_number,
       (array_agg(s.coil_alias ORDER BY s.created_at DESC) FILTER (WHERE s.coil_alias IS NOT NULL))[1],
       (array_agg(s.product_id ORDER BY s.created_at DESC) FILTER (WHERE s.product_id IS NOT NULL))[1],
       coalesce((array_agg(s.item_price ORDER BY s.created_at DESC) FILTER (WHERE s.item_price IS NOT NULL))[1], 0)
FROM public.sales s
JOIN public.machines m ON m.id = s.machine_id AND m.deleted_at IS NULL
WHERE s.item_number IS NOT NULL
GROUP BY s.machine_id, s.item_number
ON CONFLICT (machine_id, item_number) DO NOTHING;
