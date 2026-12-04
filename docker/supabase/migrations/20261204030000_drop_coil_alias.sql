-- Coils are identified by item_number only (what the VMC reports); the free-text
-- slot label goes away, along with its copy on each sale.

BEGIN;

CREATE OR REPLACE FUNCTION public.fill_sale_coil_data() RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public
    AS $$
BEGIN

    IF NEW.item_number IS NULL THEN
        RETURN NEW;
    END IF;

    -- Map the product whenever the item becomes known (pending, failed or success).
    IF TG_OP = 'INSERT' OR OLD.item_number IS DISTINCT FROM NEW.item_number THEN
        -- Unknown slot: register it (capacity/product set later in the dashboard).
        IF NEW.machine_id IS NOT NULL THEN
            INSERT INTO public.coils (machine_id, item_number)
            VALUES (NEW.machine_id, NEW.item_number)
            ON CONFLICT (machine_id, item_number) DO NOTHING;
        END IF;

        SELECT product_id
        INTO NEW.product_id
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

ALTER TABLE public.coils DROP COLUMN alias;
ALTER TABLE public.sales DROP COLUMN coil_alias;

COMMIT;
