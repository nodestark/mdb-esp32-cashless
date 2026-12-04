-- Coils are discovered from sales: the first sale of an item_number on a
-- machine creates its coil (capacity unknown until set in the dashboard).
-- Needs one coil per (machine_id, item_number), so dedupe first.

BEGIN;

-- 1. Copies (same machine, item_number and alias): keep the best row (has
--    product, then most stock, then oldest) and delete copies that add nothing
--    (no product, or the same product). Copies with another product survive step 2.
WITH ranked AS (
  SELECT id, product_id,
         first_value(product_id) OVER w AS keep_product,
         row_number() OVER w AS rn
  FROM public.coils
  WHERE item_number IS NOT NULL
  WINDOW w AS (PARTITION BY machine_id, item_number, coalesce(alias, '')
               ORDER BY (product_id IS NOT NULL) DESC, current_stock DESC, created_at, id)
)
DELETE FROM public.coils c USING ranked r
WHERE c.id = r.id AND r.rn > 1
  AND (r.product_id IS NULL OR r.product_id = r.keep_product);

-- 2. Rows still sharing a number (distinct slots never numbered, e.g. all 0, or
--    copies with a conflicting product): keep the best one on that number and
--    clear the number of the others, so nothing is lost.
WITH ranked AS (
  SELECT id, row_number() OVER (
           PARTITION BY machine_id, item_number
           ORDER BY (product_id IS NOT NULL) DESC, current_stock DESC, created_at, id
         ) AS rn
  FROM public.coils
  WHERE item_number IS NOT NULL
)
UPDATE public.coils c SET item_number = NULL FROM ranked r WHERE c.id = r.id AND r.rn > 1;

ALTER TABLE public.coils
  ADD CONSTRAINT coils_machine_item_key UNIQUE (machine_id, item_number);

-- 3. Sale trigger: create the coil on first sight, then map/debit as before.
--    SECURITY DEFINER: BLE sales are inserted as the app user (request-credit),
--    so coil RLS must never make a sale fail or skip the stock debit.
CREATE OR REPLACE FUNCTION public.fill_sale_coil_data() RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public
    AS $$
BEGIN

    IF NEW.item_number IS NULL THEN
        RETURN NEW;
    END IF;

    -- Map product/coil whenever the item becomes known (pending, failed or success).
    IF TG_OP = 'INSERT' OR OLD.item_number IS DISTINCT FROM NEW.item_number THEN
        -- Unknown slot: register it (capacity/product set later in the dashboard).
        IF NEW.machine_id IS NOT NULL THEN
            INSERT INTO public.coils (machine_id, item_number)
            VALUES (NEW.machine_id, NEW.item_number)
            ON CONFLICT (machine_id, item_number) DO NOTHING;
        END IF;

        SELECT product_id, alias
        INTO NEW.product_id, NEW.coil_alias
        FROM public.coils
        WHERE machine_id = NEW.machine_id AND item_number = NEW.item_number;
    END IF;

    -- Debit stock once, only when the sale is a dispensed product: a failed vend
    -- (vend_fail records the item) or a still-pending BLE sale must not debit.
    IF NEW.status IS DISTINCT FROM 'success' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'success' AND OLD.item_number IS NOT NULL THEN
        RETURN NEW;
    END IF;

    UPDATE public.coils set current_stock = greatest(0, current_stock - 1)
    where machine_id = NEW.machine_id and item_number = NEW.item_number;

    RETURN NEW;
END;
$$;

COMMIT;
