-- ============================================================
-- 047_staff_login.sql
-- Separate login for collection staff.
--
--   * A staff login has NO direct access to any table. Everything a staff
--     member sees or does goes through the backend, which returns only the
--     collections assigned to them.
--   * Staff report money they collected. The instalment is marked paid only
--     when an admin confirms the money was received; the confirmation uses
--     the same function as a payment recorded by the admin.
-- Safe to run more than once.
-- ============================================================

ALTER TABLE public.staff_members
  ADD COLUMN IF NOT EXISTS auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL;

-- Staff accounts carry no phone number in auth.users: that column is unique,
-- and the same person may also be a customer.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (user_id, phone) VALUES (NEW.id, COALESCE(NEW.phone, ''));
  RETURN NEW;
END;
$$;

-- One working login per mobile number.
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_members_login_phone
  ON public.staff_members (phone) WHERE auth_user_id IS NOT NULL AND active;

CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.staff_members WHERE auth_user_id = auth.uid());
$$;

-- ── Collections reported by staff ────────────────────────────
CREATE TABLE IF NOT EXISTS public.staff_collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL UNIQUE,          -- a double tap or retry is stored once
  staff_id UUID NOT NULL REFERENCES public.staff_members(id) ON DELETE RESTRICT,
  chit_member_id UUID NOT NULL REFERENCES public.chit_members(id) ON DELETE CASCADE,
  payment_schedule_id UUID NOT NULL REFERENCES public.payment_schedules(id) ON DELETE CASCADE,
  amount BIGINT NOT NULL CHECK (amount > 0), -- paise
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'upi', 'bank_transfer', 'cheque')),
  reference TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled')),
  review_reason TEXT,
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_staff_collections_staff ON public.staff_collections (staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_collections_pending ON public.staff_collections (payment_schedule_id) WHERE status = 'pending';

ALTER TABLE public.staff_collections ENABLE ROW LEVEL SECURITY;
-- Admins may look; every change goes through the functions below.
DROP POLICY IF EXISTS "staff_collections_select_admin" ON public.staff_collections;
CREATE POLICY "staff_collections_select_admin" ON public.staff_collections
  FOR SELECT USING (public.is_admin());

-- ── Open groups are for customers, not for any signed-in account ─
DROP POLICY IF EXISTS "chit_groups_select_active_own_or_admin" ON public.chit_groups;
CREATE POLICY "chit_groups_select_active_own_or_admin" ON public.chit_groups
  FOR SELECT USING (
    public.is_admin()
    OR (status = 'active' AND public.current_customer_id() IS NOT NULL)
    OR id IN (SELECT chit_group_id FROM public.chit_members WHERE customer_id = public.current_customer_id())
  );

-- ── A staff login can read and write nothing directly ────────
DO $$
DECLARE t RECORD;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS "no_direct_staff_access" ON public.%I', t.relname);
    EXECUTE format(
      'CREATE POLICY "no_direct_staff_access" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
         USING ((SELECT NOT public.is_staff())) WITH CHECK ((SELECT NOT public.is_staff()))', t.relname);
  END LOOP;
END;
$$;

-- ── Staff reports a collection ───────────────────────────────
CREATE OR REPLACE FUNCTION public.submit_staff_collection(
  p_staff_id UUID, p_schedule_id UUID, p_amount BIGINT, p_method TEXT,
  p_reference TEXT, p_notes TEXT, p_request_id UUID, p_today DATE
)
RETURNS public.staff_collections
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.staff_collections%ROWTYPE;
  v_schedule public.payment_schedules%ROWTYPE;
  v_waiting BIGINT;
BEGIN
  -- Locking the instalment makes two people reporting at once take turns.
  SELECT * INTO v_schedule FROM public.payment_schedules WHERE id = p_schedule_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'STAFF_NOT_ASSIGNED'; END IF;

  SELECT * INTO v_row FROM public.staff_collections WHERE request_id = p_request_id;
  IF FOUND THEN
    IF v_row.staff_id = p_staff_id THEN RETURN v_row; END IF;
    RAISE EXCEPTION 'STAFF_NOT_ASSIGNED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.collection_followups f
      JOIN public.staff_members s ON s.id = f.assigned_staff_id AND s.active
      JOIN public.chit_members cm ON cm.id = f.chit_member_id
      JOIN public.chit_groups g ON g.id = cm.chit_group_id
     WHERE f.payment_schedule_id = p_schedule_id AND f.follow_up_date = p_today
       AND f.assigned_staff_id = p_staff_id AND g.accounting_type = 'accounted'
  ) THEN
    RAISE EXCEPTION 'STAFF_NOT_ASSIGNED';
  END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_waiting
    FROM public.staff_collections WHERE payment_schedule_id = p_schedule_id AND status = 'pending';
  IF p_amount IS NULL OR p_amount <= 0
     OR p_amount > v_schedule.amount - v_schedule.paid_amount - v_waiting THEN
    RAISE EXCEPTION 'STAFF_AMOUNT_TOO_HIGH';
  END IF;

  INSERT INTO public.staff_collections
    (request_id, staff_id, chit_member_id, payment_schedule_id, amount, payment_method, reference, notes)
  VALUES (p_request_id, p_staff_id, v_schedule.chit_member_id, p_schedule_id, p_amount, p_method, p_reference, p_notes)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

-- ── Admin confirms or rejects it ─────────────────────────────
CREATE OR REPLACE FUNCTION public.review_staff_collection(
  p_collection_id UUID, p_admin_id UUID, p_confirm BOOLEAN, p_reason TEXT
)
RETURNS public.staff_collections
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.staff_collections%ROWTYPE;
  v_auction_id UUID;
  v_staff TEXT;
BEGIN
  SELECT * INTO v_row FROM public.staff_collections WHERE id = p_collection_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COLLECTION_NOT_FOUND'; END IF;
  IF v_row.status <> 'pending' THEN RAISE EXCEPTION 'COLLECTION_ALREADY_REVIEWED'; END IF;

  IF p_confirm THEN
    SELECT a.id INTO v_auction_id
      FROM public.payment_schedules ps
      JOIN public.chit_members cm ON cm.id = ps.chit_member_id
      JOIN public.auctions a ON a.chit_group_id = cm.chit_group_id
                            AND a.auction_number = ps.month_number AND a.status = 'completed'
     WHERE ps.id = v_row.payment_schedule_id
     ORDER BY a.ended_at DESC NULLS LAST LIMIT 1;
    IF v_auction_id IS NULL THEN RAISE EXCEPTION 'COLLECTION_NOT_DUE'; END IF;
    SELECT full_name INTO v_staff FROM public.staff_members WHERE id = v_row.staff_id;

    PERFORM public.record_admin_installment_payment(
      v_row.chit_member_id, v_auction_id, v_row.amount, v_row.payment_method,
      concat_ws(' · ', 'Collected by ' || v_staff, 'Ref ' || v_row.reference, v_row.notes), p_admin_id);
  END IF;

  UPDATE public.staff_collections
     SET status = CASE WHEN p_confirm THEN 'confirmed' ELSE 'rejected' END,
         review_reason = p_reason, reviewed_by = p_admin_id, reviewed_at = NOW()
   WHERE id = v_row.id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_staff_collection(UUID, UUID, BIGINT, TEXT, TEXT, TEXT, UUID, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_staff_collection(UUID, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_staff_collection(UUID, UUID, BIGINT, TEXT, TEXT, TEXT, UUID, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_staff_collection(UUID, UUID, BOOLEAN, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
