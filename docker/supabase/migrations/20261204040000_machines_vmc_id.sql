-- VMC identity reported by the device from MDB EXPANSION REQUEST ID
-- (MDB 4.2 7.4.18), written by the MQTT domain service (topic vmc_id).
ALTER TABLE public.machines
  ADD COLUMN IF NOT EXISTS vmc_manufacturer text,
  ADD COLUMN IF NOT EXISTS vmc_serial       text,
  ADD COLUMN IF NOT EXISTS vmc_model        text,
  ADD COLUMN IF NOT EXISTS vmc_sw_version   text,
  ADD COLUMN IF NOT EXISTS vmc_id_at        timestamptz;
