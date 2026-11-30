-- =========================================================
-- vehicle_expenses — allow the bot to DELETE and UPDATE expenses
--
-- Why: deleting an expense message in WhatsApp should delete the expense,
-- and editing the message should update it. The bot connects with a
-- publishable (anon) key, so row-level security applies. The repo's SQL
-- only grants anon SELECT and only has INSERT/SELECT policies, so deletes
-- and updates are silently refused (0 rows affected).
--
-- RECOMMENDED INSTEAD: put the project's *secret* key (sb_secret_...) in the
-- bot's SUPABASE_KEY. The secret key bypasses RLS, so this file isn't needed,
-- and the publishable key (which anyone could extract from a client) can't
-- be used to delete expenses. Only run this file if you keep the publishable key.
--
-- Run in the Supabase SQL Editor. Safe to re-run.
-- =========================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON public.vehicle_expenses TO anon;

DROP POLICY IF EXISTS "Bot can update expenses" ON public.vehicle_expenses;
CREATE POLICY "Bot can update expenses" ON public.vehicle_expenses
    FOR UPDATE USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Bot can delete expenses" ON public.vehicle_expenses;
CREATE POLICY "Bot can delete expenses" ON public.vehicle_expenses
    FOR DELETE USING (true);

-- Lets the bot find the expense for a message quickly
CREATE INDEX IF NOT EXISTS vehicle_expenses_message_id_idx ON public.vehicle_expenses (message_id);
