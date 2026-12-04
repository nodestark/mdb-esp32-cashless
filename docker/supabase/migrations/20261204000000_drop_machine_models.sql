-- Simplify the coil model: machines own their coils directly.
--   before: machine_models ──< model_coils (template)  +  machines.model_id  +  machine_coils
--   after:  machines ──< coils
-- Coils are now created/edited per machine in the dashboard (Machines → Coils).

BEGIN;

-- 1. Keep the template of machines that had a model but never got coils
--    (sync only ran when model_id changed), so no slot layout is lost.
INSERT INTO public.machine_coils (machine_id, alias, item_number, capacity)
SELECT m.id, mc.alias, mc.item_number, mc.capacity
FROM public.machines m
JOIN public.model_coils mc ON mc.model_id = m.model_id
WHERE m.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.machine_coils c WHERE c.machine_id = m.id);

-- 2. Drop the model layer. The sync trigger also deleted every coil
--    (product, price, stock) whenever a machine's model changed.
DROP TRIGGER IF EXISTS trg_sync_machine_coils ON public.machines;
DROP FUNCTION IF EXISTS public.sync_machine_coils_on_model_change();
ALTER TABLE public.machines DROP COLUMN IF EXISTS model_id;
DROP TABLE public.model_coils;
DROP TABLE public.machine_models;

-- 3. machine_coils -> coils (RLS, grants, triggers and the realtime
--    publication follow the table; plpgsql bodies do not).
ALTER TABLE public.machine_coils RENAME TO coils;
ALTER TABLE public.coils RENAME CONSTRAINT machine_coils_pkey TO coils_pkey;
ALTER TABLE public.coils RENAME CONSTRAINT fk_machine_coils_machine TO fk_coils_machine;
ALTER TABLE public.coils RENAME CONSTRAINT fk_machine_coils_product TO fk_coils_product;

CREATE OR REPLACE FUNCTION public.fill_sale_coil_data() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN

    IF NEW.item_number IS NULL THEN
        RETURN NEW;
    END IF;

    -- Map product/coil whenever the item becomes known (pending, failed or success).
    IF TG_OP = 'INSERT' OR OLD.item_number IS DISTINCT FROM NEW.item_number THEN
        SELECT product_id, alias
        INTO NEW.product_id, NEW.coil_alias
        FROM public.coils
        WHERE machine_id = NEW.machine_id AND item_number = NEW.item_number
        LIMIT 1;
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

-- 4. Coils are edited from the dashboard now: insert/delete only on own machines
--    (old insert policy was WITH CHECK (true); there was no delete policy).
DROP POLICY IF EXISTS policy_insert ON public.coils;
CREATE POLICY insert_policy ON public.coils FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.machines m WHERE m.id = coils.machine_id AND m.owner_id = auth.uid()));
CREATE POLICY delete_policy ON public.coils FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.machines m WHERE m.id = coils.machine_id AND m.owner_id = auth.uid()));

COMMIT;
