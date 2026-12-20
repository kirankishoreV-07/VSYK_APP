// ============================================================
// Server-authoritative Razorpay payments (Phase 3)
// ============================================================
// The mobile client NEVER decides payment state. It only forwards
// Razorpay's signed tokens; the backend verifies the signature,
// re-fetches the payment from Razorpay to confirm it was captured
// for the expected amount, then records it idempotently.
//
//   POST /api/payments/razorpay/order   { paymentScheduleId, amount? }
//   POST /api/payments/razorpay/verify  { orderId, paymentId, signature }
//   POST /api/payments/razorpay/recover { paymentScheduleId }
//   POST /api/payments/razorpay/webhook (called by Razorpay)
//
// A customer can pay and then lose signal, or close the app, before /verify
// runs. The webhook records that payment anyway; /recover and /order also ask
// Razorpay about the last open order first, so nobody is asked to pay twice.
//
// All secrets stay server-side. Ownership is enforced from the
// authenticated session (Supabase JWT → customer_id), never from
// client-supplied member/schedule ids alone.
// ============================================================

import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import Razorpay from 'razorpay';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { notifyPartialPayment } from '../whatsapp/proactiveNotifications';
import { requireAdminAuth } from '../middleware/adminAuth';
import { onlinePaymentsEnabled } from '../config/features';
import { getAuthedCustomerId } from '../middleware/memberAuth';

// ── Pure application logic (unit-tested offline) ──────────────

export interface PaymentApplication {
  appliedAmount: number; // paise actually applied to the schedule (capped at remaining)
  newPaidAmount: number; // schedule.paid_amount after applying (never exceeds due)
  remaining: number;     // due - newPaidAmount (never < 0)
  fullyPaid: boolean;    // remaining === 0
  isPartial: boolean;    // applied > 0 but not fully paid
  overpaid: number;      // paise beyond what was owed (not credited to the schedule)
}

/**
 * Apply an incoming verified payment to a schedule's running balance.
 * Caps at the amount due so paid_amount never exceeds the obligation and
 * `remaining` is never negative. Overpayment is reported separately.
 */
export function applyPayment(due: number, currentPaid: number, incoming: number): PaymentApplication {
  const safeDue = Math.max(0, Math.round(due));
  const safePaid = Math.max(0, Math.round(currentPaid));
  const safeIncoming = Math.max(0, Math.round(incoming));

  const owed = Math.max(0, safeDue - safePaid);
  const appliedAmount = Math.min(safeIncoming, owed);
  const newPaidAmount = safePaid + appliedAmount;
  const remaining = Math.max(0, safeDue - newPaidAmount);
  const fullyPaid = remaining === 0;

  return {
    appliedAmount,
    newPaidAmount,
    remaining,
    fullyPaid,
    isPartial: appliedAmount > 0 && !fullyPaid,
    overpaid: safeIncoming - appliedAmount,
  };
}

export interface CapturedPaymentValidation {
  ok: boolean;
  capturedAmount: number;
  reconciliationRequired: boolean;
  error?: string;
}

/** Validate the provider record independently of any client-submitted amount. */
export function validateCapturedPayment(
  payment: any,
  expectedOrderId: string,
  expectedAmount: number,
): CapturedPaymentValidation {
  if (!payment || payment.order_id !== expectedOrderId) {
    return { ok: false, capturedAmount: 0, reconciliationRequired: false, error: 'Payment does not match order.' };
  }
  if (payment.status !== 'captured') {
    return { ok: false, capturedAmount: 0, reconciliationRequired: false, error: 'Payment not captured.' };
  }
  if (String(payment.currency || '').toUpperCase() !== 'INR') {
    return { ok: false, capturedAmount: 0, reconciliationRequired: false, error: 'Unexpected payment currency.' };
  }

  const capturedAmount = Number(payment.amount);
  if (!Number.isSafeInteger(capturedAmount) || capturedAmount <= 0 || capturedAmount !== expectedAmount) {
    return {
      ok: true,
      capturedAmount: Number.isFinite(capturedAmount) ? capturedAmount : 0,
      reconciliationRequired: true,
      error: 'Captured amount does not match the payment order.',
    };
  }
  return { ok: true, capturedAmount, reconciliationRequired: false };
}

// ── Config ────────────────────────────────────────────────────

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';

let _razorpay: Razorpay | null = null;
function getRazorpay(): Razorpay | null {
  if (_razorpay) return _razorpay;
  if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) return null;
  _razorpay = new Razorpay({ key_id: RAZORPAY_KEY_ID, key_secret: RAZORPAY_KEY_SECRET });
  return _razorpay;
}

let _admin: SupabaseClient | null = null;
function getAdmin(): SupabaseClient | null {
  if (_admin) return _admin;
  const url = process.env.SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) return null;
  _admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return _admin;
}

// ── Recording a captured payment (shared by verify, recover, webhook) ──

interface OpenOrder {
  razorpay_order_id: string;
  customer_id: string;
  chit_member_id: string;
  payment_schedule_id: string;
  amount: number;
  status: string;
}

type RecordOutcome =
  | { status: 'recorded'; body: Record<string, unknown> }
  | { status: 'pending'; error: string }
  | { status: 'rejected'; error: string }
  | { status: 'reconciliation' }
  | { status: 'error' };

const ORDER_COLUMNS = 'razorpay_order_id, customer_id, chit_member_id, payment_schedule_id, amount, status';

/** Apply one Razorpay payment to its order. Safe to call repeatedly. */
async function recordPayment(
  admin: SupabaseClient,
  razorpay: Razorpay,
  order: OpenOrder,
  payment: any,
): Promise<RecordOutcome> {
  // Accounts without automatic capture leave a paid transaction "authorized",
  // and Razorpay refunds it after a few days. Capture it for the exact amount.
  if (
    payment?.status === 'authorized'
    && payment.order_id === order.razorpay_order_id
    && Number(payment.amount) === Number(order.amount)
  ) {
    payment = await razorpay.payments.capture(payment.id, Number(order.amount), 'INR');
  }

  const validation = validateCapturedPayment(payment, order.razorpay_order_id, Number(order.amount || 0));
  if (!validation.ok) {
    // Never mark the order failed here: the same order can still be paid.
    return validation.error === 'Payment not captured.'
      ? { status: 'pending', error: 'Your bank has not confirmed this payment yet. Please do not pay again; check back in a few minutes.' }
      : { status: 'rejected', error: validation.error || 'Payment could not be verified.' };
  }

  // Lock the order + schedule and apply every ledger change in one DB
  // transaction. The RPC also rechecks the expected captured amount.
  const { data, error } = await admin.rpc('apply_verified_payment', {
    p_razorpay_order_id: order.razorpay_order_id,
    p_razorpay_payment_id: payment.id,
    p_customer_id: order.customer_id,
    p_captured_amount: validation.capturedAmount,
  });
  if (error) {
    console.error('[Payments] atomic apply failed:', error.message);
    return { status: 'error' };
  }
  const result: any = Array.isArray(data) ? data[0] : data;
  if (!result) return { status: 'error' };
  if (result.result_status === 'reconciliation_required') {
    console.error('[Payments] reconciliation required for order', order.razorpay_order_id);
    return { status: 'reconciliation' };
  }

  // Only PARTIAL payments trigger a WhatsApp notification — full payment
  // sends NO generic success message (by design). Deduped per
  // (schedule, paymentId) so a retried/duplicate call can never send twice.
  const partial = Number(result.applied_amount || 0) > 0 && !result.fully_paid;
  if (partial && result.result_status === 'applied') {
    notifyPartialPayment({
      scheduleId: order.payment_schedule_id,
      chitMemberId: order.chit_member_id,
      paymentId: payment.id,
      appliedAmount: Number(result.applied_amount),
      remaining: result.remaining,
    }).catch((e: any) => console.error('[Payments] partial notify error:', e?.message));
  }

  return {
    status: 'recorded',
    body: {
      verified: true, paymentReference: payment.id,
      alreadyProcessed: result.result_status === 'already_processed',
      fullyPaid: result.fully_paid,
      partial,
      appliedAmount: Number(result.applied_amount || 0),
      paidAmount: Number(result.paid_amount || 0),
      remaining: Number(result.remaining || 0),
    },
  };
}

const RECONCILE_BODY = {
  verified: false,
  reconciliationRequired: true,
  error: 'We received your payment but need to check it by hand. Please contact support and do not pay again.',
};

function sendOutcome(res: Response, outcome: RecordOutcome) {
  switch (outcome.status) {
    case 'recorded': return res.json(outcome.body);
    case 'pending': return res.status(202).json({ verified: false, pending: true, error: outcome.error });
    case 'rejected': return res.status(400).json({ verified: false, error: outcome.error });
    case 'reconciliation': return res.status(409).json(RECONCILE_BODY);
    default: return res.status(500).json({ verified: false, error: 'Could not record payment safely.' });
  }
}

/**
 * Ask Razorpay whether the schedule's open order was already paid and record
 * it if so. Throws when Razorpay cannot be reached: the caller must then stop
 * rather than guess and let the customer pay a second time.
 */
async function recoverOpenOrder(
  admin: SupabaseClient,
  razorpay: Razorpay,
  scheduleId: string,
): Promise<{ order: OpenOrder | null; outcome: RecordOutcome | null }> {
  const { data, error } = await admin
    .from('payment_orders')
    .select(ORDER_COLUMNS)
    .eq('payment_schedule_id', scheduleId)
    .eq('status', 'created')
    .maybeSingle();
  if (error) throw new Error(error.message);
  const order = data as unknown as OpenOrder | null;
  if (!order) return { order: null, outcome: null };

  const attempts: any = await razorpay.orders.fetchPayments(order.razorpay_order_id);
  const paid = (attempts?.items || []).find((p: any) => p.status === 'captured')
    || (attempts?.items || []).find((p: any) => p.status === 'authorized');
  if (!paid) return { order, outcome: null };
  return { order, outcome: await recordPayment(admin, razorpay, order, paid) };
}

function signatureMatches(expectedHex: string, supplied: unknown): boolean {
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(String(supplied || ''), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── Router ────────────────────────────────────────────────────

export const paymentsRouter = Router();

/**
 * Create a Razorpay order bound to one of the CALLER's own schedules.
 * The amount is derived server-side from the real remaining balance;
 * a client-supplied amount can only be a partial ≤ remaining.
 */
paymentsRouter.post('/razorpay/order', async (req: Request, res: Response) => {
  try {
    const razorpay = getRazorpay();
    const admin = getAdmin();
    if (!onlinePaymentsEnabled()) {
      return res.status(403).json({ error: 'Online payment is not available. Please pay through VSYK staff.' });
    }
    if (!razorpay || !admin) return res.status(500).json({ error: 'Payments not configured.' });

    const customerId = await getAuthedCustomerId(admin, req);
    if (!customerId) return res.status(401).json({ error: 'Authentication required.' });

    const { paymentScheduleId, amount } = req.body ?? {};
    if (!paymentScheduleId) return res.status(400).json({ error: 'paymentScheduleId is required.' });

    // Load the schedule + its membership; enforce ownership from the session.
    const { data: schedule, error: schErr } = await admin
      .from('payment_schedules')
      .select('id, chit_member_id, month_number, amount, paid_amount, paid, chit_members ( customer_id )')
      .eq('id', paymentScheduleId)
      .maybeSingle();

    if (schErr) return res.status(500).json({ error: 'Could not load schedule.' });
    if (!schedule) return res.status(404).json({ error: 'Schedule not found.' });

    const ownerCustomerId = (schedule as any).chit_members?.customer_id;
    if (ownerCustomerId !== customerId) {
      // IDOR guard: never let a member pay/inspect another member's schedule.
      return res.status(403).json({ error: 'Not authorized for this schedule.' });
    }

    const due = Number((schedule as any).amount || 0);
    const paidAmount = Number((schedule as any).paid_amount || 0);
    const remaining = Math.max(0, due - paidAmount);
    if (remaining <= 0 || (schedule as any).paid) {
      return res.status(400).json({ error: 'This installment is already fully paid.' });
    }

    // Optional partial: clamp any client amount into [1, remaining].
    let payAmount = remaining;
    if (amount !== undefined && amount !== null) {
      const req2 = Math.round(Number(amount));
      if (!Number.isSafeInteger(req2) || req2 <= 0) return res.status(400).json({ error: 'Invalid amount.' });
      payAmount = Math.min(req2, remaining);
    }

    // Was the previous attempt paid but never recorded? Settle that instead.
    let open: Awaited<ReturnType<typeof recoverOpenOrder>>;
    try {
      open = await recoverOpenOrder(admin, razorpay, (schedule as any).id);
    } catch (e: any) {
      console.error('[Payments] open order check failed:', e?.message || e?.error?.description || e);
      return res.status(503).json({ error: 'We could not check your previous payment. Please try again in a moment.' });
    }
    if (open.outcome) {
      if (open.outcome.status === 'recorded') return res.json({ ...open.outcome.body, alreadyPaid: true });
      return sendOutcome(res, open.outcome);
    }
    // Same amount, still unpaid: reuse it so two checkouts can never both be paid.
    if (open.order && Number(open.order.amount) === payAmount) {
      return res.json({ id: open.order.razorpay_order_id, amount: payAmount, currency: 'INR', keyId: RAZORPAY_KEY_ID });
    }

    const order = await razorpay.orders.create({
      amount: payAmount,
      currency: 'INR',
      receipt: `sch-${paymentScheduleId}`.slice(0, 40),
      notes: { paymentScheduleId, customerId },
    });

    const { error: insErr } = await admin.rpc('register_payment_order', {
      p_razorpay_order_id: order.id,
      p_customer_id: customerId,
      p_chit_member_id: (schedule as any).chit_member_id,
      p_payment_schedule_id: (schedule as any).id,
      p_month_number: (schedule as any).month_number,
      p_amount: payAmount,
    });
    if (insErr) {
      console.error('[Payments] order persist failed:', insErr.message);
      return res.status(500).json({ error: 'Could not create order.' });
    }

    return res.json({ id: order.id, amount: payAmount, currency: 'INR', keyId: RAZORPAY_KEY_ID });
  } catch (error: any) {
    console.error('[Payments] order error:', error?.message || error);
    return res.status(500).json({ error: 'Failed to create order.' });
  }
});

/**
 * Verify a Razorpay payment and record it — the ONLY path that can change
 * payment state. Idempotent: a duplicate/out-of-order callback for an
 * already-processed order returns the current state without double-crediting.
 */
paymentsRouter.post('/razorpay/verify', async (req: Request, res: Response) => {
  try {
    const razorpay = getRazorpay();
    const admin = getAdmin();
    if (!razorpay || !admin || !RAZORPAY_KEY_SECRET) {
      return res.status(500).json({ error: 'Payments not configured.' });
    }

    const customerId = await getAuthedCustomerId(admin, req);
    if (!customerId) return res.status(401).json({ error: 'Authentication required.' });

    const { orderId, paymentId, signature } = req.body ?? {};
    if (!orderId || !paymentId || !signature) {
      return res.status(400).json({ error: 'Missing verification fields.' });
    }

    // 1. Signature check (client cannot forge without the secret).
    const expected = crypto
      .createHmac('sha256', RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    if (!signatureMatches(expected, signature)) {
      return res.status(400).json({ verified: false, error: 'Invalid signature.' });
    }

    // 2. Load our order intent; enforce ownership.
    const { data: order, error: ordErr } = await admin
      .from('payment_orders')
      .select(`${ORDER_COLUMNS}, razorpay_payment_id`)
      .eq('razorpay_order_id', orderId)
      .maybeSingle();
    if (ordErr) return res.status(500).json({ error: 'Could not load order.' });
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    if ((order as any).customer_id !== customerId) {
      return res.status(403).json({ error: 'Not authorized for this order.' });
    }

    // 3. Idempotency: already processed → return current state, no re-credit.
    if ((order as any).status === 'paid') {
      if ((order as any).razorpay_payment_id !== paymentId) {
        return res.status(409).json({ verified: false, error: 'This order was already paid using another payment.' });
      }
      const { data: sch } = await admin
        .from('payment_schedules')
        .select('amount, paid_amount, paid')
        .eq('id', (order as any).payment_schedule_id)
        .maybeSingle();
      const due = Number((sch as any)?.amount || 0);
      const paid = Number((sch as any)?.paid_amount || 0);
      return res.json({ verified: true, paymentReference: paymentId, alreadyProcessed: true, fullyPaid: !!(sch as any)?.paid, paidAmount: paid, remaining: Math.max(0, due - paid) });
    }

    // 4. Re-fetch the payment from Razorpay — trust Razorpay, not the client.
    const payment: any = await razorpay.payments.fetch(paymentId);
    return sendOutcome(res, await recordPayment(admin, razorpay, order as unknown as OpenOrder, payment));
  } catch (error: any) {
    console.error('[Payments] verify error:', error?.message || error);
    return res.status(500).json({ error: 'Could not verify payment.' });
  }
});

/**
 * Check whether the caller's last attempt on an instalment went through.
 * The app calls this when checkout ends without a clear answer.
 */
paymentsRouter.post('/razorpay/recover', async (req: Request, res: Response) => {
  try {
    const razorpay = getRazorpay();
    const admin = getAdmin();
    if (!razorpay || !admin) return res.status(500).json({ error: 'Payments not configured.' });

    const customerId = await getAuthedCustomerId(admin, req);
    if (!customerId) return res.status(401).json({ error: 'Authentication required.' });

    const { paymentScheduleId } = req.body ?? {};
    if (!paymentScheduleId) return res.status(400).json({ error: 'paymentScheduleId is required.' });
    const { data: schedule, error } = await admin
      .from('payment_schedules')
      .select('id, amount, paid_amount, paid, chit_members ( customer_id )')
      .eq('id', paymentScheduleId)
      .maybeSingle();
    if (error) return res.status(500).json({ error: 'Could not load schedule.' });
    if (!schedule || (schedule as any).chit_members?.customer_id !== customerId) {
      return res.status(404).json({ error: 'Schedule not found.' });
    }

    const { outcome } = await recoverOpenOrder(admin, razorpay, (schedule as any).id);
    if (outcome) return sendOutcome(res, outcome);

    // No unrecorded payment. Report the balance as it stands (the webhook may
    // already have recorded it).
    const s = schedule as any;
    return res.json({
      verified: false,
      nothingToRecover: true,
      fullyPaid: !!s.paid,
      remaining: Math.max(0, Number(s.amount || 0) - Number(s.paid_amount || 0)),
    });
  } catch (error: any) {
    console.error('[Payments] recover error:', error?.message || error?.error?.description || error);
    return res.status(503).json({ error: 'Could not check the payment right now.' });
  }
});

/**
 * Razorpay server-to-server callback. Subscribe to payment.captured,
 * payment.authorized and order.paid. Signed with RAZORPAY_WEBHOOK_SECRET over
 * the raw request body. A non-2xx answer makes Razorpay retry.
 */
paymentsRouter.post('/razorpay/webhook', async (req: Request, res: Response) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
  const razorpay = getRazorpay();
  const admin = getAdmin();
  if (!secret || !razorpay || !admin) return res.status(503).json({ error: 'Webhook not configured.' });

  const raw: Buffer | undefined = (req as any).rawBody;
  const expected = crypto.createHmac('sha256', secret).update(raw || Buffer.alloc(0)).digest('hex');
  if (!raw || !signatureMatches(expected, req.headers['x-razorpay-signature'])) {
    return res.status(400).json({ error: 'Invalid signature.' });
  }

  try {
    const claimed = req.body?.payload?.payment?.entity;
    if (!claimed?.id || !claimed?.order_id || !['payment.captured', 'payment.authorized', 'order.paid'].includes(req.body?.event)) {
      return res.json({ status: 'ignored' });
    }
    const { data: order, error } = await admin
      .from('payment_orders')
      .select(ORDER_COLUMNS)
      .eq('razorpay_order_id', claimed.order_id)
      .maybeSingle();
    if (error) return res.status(500).json({ error: 'Could not load order.' });
    // Not one of ours, or already dealt with.
    if (!order || ['paid', 'reconciliation_required'].includes((order as any).status)) {
      return res.json({ status: 'ignored' });
    }

    const payment: any = await razorpay.payments.fetch(claimed.id);
    const outcome = await recordPayment(admin, razorpay, order as unknown as OpenOrder, payment);
    if (outcome.status === 'error') return res.status(500).json({ error: 'Could not record payment.' });
    return res.json({ status: outcome.status });
  } catch (error: any) {
    console.error('[Payments] webhook error:', error?.message || error?.error?.description || error);
    return res.status(500).json({ error: 'Could not process webhook.' });
  }
});

/** Record an accounted installment received by an admin. The DB resolves the
 * auction cycle's schedule and writes the balance + ledger row atomically. */
paymentsRouter.post('/admin/record', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const admin = getAdmin();
    if (!admin) return res.status(500).json({ error: 'Payments not configured.' });

    const { chitMemberId, auctionId, amount, paymentMethod, notes } = req.body ?? {};
    const amountPaise = Math.round(Number(amount));
    if (!chitMemberId || !auctionId) {
      return res.status(400).json({ error: 'Member and auction are required.' });
    }
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      return res.status(400).json({ error: 'Enter a valid payment amount.' });
    }

    const { data, error } = await admin.rpc('record_admin_installment_payment', {
      p_chit_member_id: chitMemberId,
      p_auction_id: auctionId,
      p_amount: amountPaise,
      p_payment_method: String(paymentMethod || 'manual'),
      p_notes: notes ? String(notes).trim().slice(0, 500) : null,
      p_recorded_by: res.locals.adminUserId,
    });
    if (error) {
      const message = error.message || 'Could not record payment.';
      const isInputError = /not found|exceeds|positive/i.test(message);
      return res.status(isInputError ? 400 : 500).json({ error: message });
    }

    const result: any = Array.isArray(data) ? data[0] : data;
    return res.json({ ok: true, ...result });
  } catch (error: any) {
    console.error('[Payments] admin record error:', error?.message || error);
    return res.status(500).json({ error: 'Could not record payment.' });
  }
});

/** Record the winner payout and its ledger row in the same transaction. */
paymentsRouter.post('/admin/prize-payout', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const admin = getAdmin();
    if (!admin) return res.status(500).json({ error: 'Payments not configured.' });

    const { auctionId, chitMemberId, amount, notes, denominations } = req.body ?? {};
    const amountPaise = Math.round(Number(amount));
    if (!auctionId || !chitMemberId) {
      return res.status(400).json({ error: 'Auction and winner are required.' });
    }
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      return res.status(400).json({ error: 'Enter a valid prize payout amount.' });
    }

    const denomination = (value: unknown) => Math.round(Number(value || 0));
    const denoms = {
      d500: denomination(denominations?.[500]),
      d200: denomination(denominations?.[200]),
      d100: denomination(denominations?.[100]),
      d50: denomination(denominations?.[50]),
      d20: denomination(denominations?.[20]),
      d10: denomination(denominations?.[10]),
    };
    if (Object.values(denoms).some((value) => !Number.isSafeInteger(value) || value < 0)) {
      return res.status(400).json({ error: 'Invalid denomination count.' });
    }

    const { data, error } = await admin.rpc('record_prize_payout', {
      p_auction_id: auctionId,
      p_chit_member_id: chitMemberId,
      p_amount: amountPaise,
      p_notes: notes ? String(notes).trim().slice(0, 500) : null,
      p_denomination_500: denoms.d500,
      p_denomination_200: denoms.d200,
      p_denomination_100: denoms.d100,
      p_denomination_50: denoms.d50,
      p_denomination_20: denoms.d20,
      p_denomination_10: denoms.d10,
      p_recorded_by: res.locals.adminUserId,
    });
    if (error) {
      const message = error.message || 'Could not record prize payout.';
      return res.status(/not found|winner|exceeds|positive|negative/i.test(message) ? 400 : 500).json({ error: message });
    }

    const result: any = Array.isArray(data) ? data[0] : data;
    return res.json({ ok: true, ...result });
  } catch (error: any) {
    console.error('[Payments] prize payout error:', error?.message || error);
    return res.status(500).json({ error: 'Could not record prize payout.' });
  }
});
