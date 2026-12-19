-- ============================================================
-- 046_member_write_hardening.sql
-- A signed-in member can call the database API directly with their own
-- session, outside the app. Until now that let them:
--   * insert an instalment already marked as paid,
--   * enrol themselves without the server's checks,
--   * change the amount of a bid after placing it, or back-date/post-date it
--     to stretch the two-minute retract window,
--   * mark their own KYC as verified, or edit their phone, PAN or Aadhaar.
-- Three old reporting views were also readable without signing in.
--
-- The app never relied on any of this except creating its own blank
-- instalment schedule, which the database now does itself. Half-share members
-- also get half the instalment from the start (see the UPDATE below).
-- Safe to run more than once.
-- ============================================================

-- "A normal signed-in member": not the backend (service role) or an admin.
CREATE OR REPLACE FUNCTION public.is_member_request()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(auth.role(), '') IN ('anon', 'authenticated') AND NOT public.is_admin();
$$;

-- ── Instalment schedules are created by the database ─────────
CREATE OR REPLACE FUNCTION public.create_member_schedules(p_member_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.payment_schedules
    (chit_member_id, month_number, due_date, amount, paid, dividend_amount)
  SELECT cm.id, n,
         -- last day of month n, counting the group's start month as month 1
         (date_trunc('month', COALESCE(g.start_date, CURRENT_DATE)) + make_interval(months => n) - INTERVAL '1 day')::DATE,
         -- a month that is already settled owes the settled amount
         ROUND(COALESCE(settled.final_due_amount, g.monthly_installment) * COALESCE(cm.participation_share, 1)),
         FALSE,
         ROUND(COALESCE(settled.dividend_amount, 0) * COALESCE(cm.participation_share, 1))
    FROM public.chit_members cm
    JOIN public.chit_groups g ON g.id = cm.chit_group_id
    CROSS JOIN LATERAL generate_series(1, COALESCE(NULLIF(g.no_of_installments, 0), g.duration_months, 0)) AS n
    LEFT JOIN LATERAL (
      SELECT a.final_due_amount, a.dividend_amount
        FROM public.auctions a
       WHERE a.chit_group_id = g.id AND a.auction_number = n AND a.status = 'completed'
       ORDER BY a.ended_at DESC NULLS LAST
       LIMIT 1
    ) settled ON TRUE
   WHERE cm.id = p_member_id
  ON CONFLICT (chit_member_id, month_number) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.create_member_schedules(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_schedules_on_enrolment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.create_member_schedules(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_create_schedules_on_enrolment ON public.chit_members;
CREATE TRIGGER trg_create_schedules_on_enrolment
  AFTER INSERT ON public.chit_members
  FOR EACH ROW EXECUTE FUNCTION public.create_schedules_on_enrolment();

-- Existing members who never opened their chit have no schedule at all yet.
SELECT public.create_member_schedules(cm.id)
  FROM public.chit_members cm
  JOIN public.chit_groups g ON g.id = cm.chit_group_id
 WHERE g.status IN ('draft', 'active')
   AND cm.bid_status IN ('active', 'bidding')
   AND NOT EXISTS (SELECT 1 FROM public.payment_schedules ps WHERE ps.chit_member_id = cm.id);

-- The app used to give half-share members the full instalment until the month
-- was settled. Correct only months that are untouched: not settled, nothing
-- paid, and still showing exactly the full group instalment.
UPDATE public.payment_schedules ps
   SET amount = ROUND(g.monthly_installment * cm.participation_share)
  FROM public.chit_members cm
  JOIN public.chit_groups g ON g.id = cm.chit_group_id
 WHERE ps.chit_member_id = cm.id
   AND cm.participation_share < 1
   AND ps.amount = g.monthly_installment
   AND ps.paid = FALSE
   AND ps.paid_amount = 0
   AND NOT EXISTS (
     SELECT 1 FROM public.auctions a
      WHERE a.chit_group_id = cm.chit_group_id
        AND a.auction_number = ps.month_number
        AND a.status = 'completed'
   );

DROP POLICY IF EXISTS "payment_schedules_insert_own_or_admin" ON public.payment_schedules;
DROP POLICY IF EXISTS "payment_schedules_insert_admin_only" ON public.payment_schedules;
CREATE POLICY "payment_schedules_insert_admin_only" ON public.payment_schedules
  FOR INSERT WITH CHECK (public.is_admin());

-- ── Enrolment goes through the backend ───────────────────────
DROP POLICY IF EXISTS "chit_members_insert_own_or_admin" ON public.chit_members;
DROP POLICY IF EXISTS "chit_members_insert_admin_only" ON public.chit_members;
CREATE POLICY "chit_members_insert_admin_only" ON public.chit_members
  FOR INSERT WITH CHECK (public.is_admin());

-- ── Bids: a member may place one and retract it, nothing else ─
CREATE OR REPLACE FUNCTION public.guard_member_bid()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_member_request() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.placed_at := NOW();
    NEW.is_retracted := FALSE;
    NEW.retracted_at := NULL;
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - 'is_retracted' - 'retracted_at') IS DISTINCT FROM
     (to_jsonb(OLD) - 'is_retracted' - 'retracted_at') THEN
    RAISE EXCEPTION 'A placed bid cannot be changed.';
  END IF;
  IF NEW.is_retracted AND NOT OLD.is_retracted AND NOT EXISTS (
    SELECT 1 FROM public.auctions WHERE id = NEW.auction_id AND status = 'live'
  ) THEN
    RAISE EXCEPTION 'This auction is closed, so bids can no longer be retracted.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_member_bid ON public.auction_bids;
CREATE TRIGGER trg_guard_member_bid
  BEFORE INSERT OR UPDATE ON public.auction_bids
  FOR EACH ROW EXECUTE FUNCTION public.guard_member_bid();

-- ── Profile: only the fields the app lets a member edit ──────
CREATE OR REPLACE FUNCTION public.guard_member_customer_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  editable CONSTANT TEXT[] := ARRAY[
    'full_name', 'email', 'address_line1', 'address_line2',
    'city', 'state', 'postal_code', 'notes', 'updated_at'
  ];
BEGIN
  IF public.is_member_request()
     AND (to_jsonb(NEW) - editable) IS DISTINCT FROM (to_jsonb(OLD) - editable) THEN
    RAISE EXCEPTION 'This information can only be changed by VSYK staff.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_member_customer_update ON public.customers;
CREATE TRIGGER trg_guard_member_customer_update
  BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_member_customer_update();

-- ── Views run with their owner's rights, so RLS never applied ─
-- Nothing in the app or backend reads them.
DO $$
DECLARE v TEXT;
BEGIN
  FOREACH v IN ARRAY ARRAY[
    'member_dashboard_stats', 'v_upcoming_auctions', 'v_member_auction_payments',
    'v_customer_cash_collections', 'v_customer_prize_settlements'
  ] LOOP
    IF to_regclass('public.' || v) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', v);
    END IF;
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
