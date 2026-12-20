// ============================================================
// Staff routes — everything a collection staff member may see or do
// ============================================================
// Responses list their fields one by one on purpose. Group names, chit
// values, dividends, auctions and other people's work must never be added.
// ============================================================

import { Router, Request, Response } from 'express';
import { generateTodaysFollowups } from '../collections/service';
import { getServiceClient, requireStaffAuth } from './auth';

export const staffRouter = Router();
staffRouter.use(requireStaffAuth);

const METHODS = ['cash', 'upi', 'bank_transfer', 'cheque'];
const CONTACT_STATUSES = ['contacted', 'promised', 'no_response'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Today in India, matching the follow-up list's own dates. */
const todayIST = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max) || null;

// The list is rebuilt at most once a minute however many staff are online.
let lastRefresh = 0;
async function refreshList() {
  if (Date.now() - lastRefresh < 60_000) return;
  await generateTodaysFollowups();
  lastRefresh = Date.now();
}

staffRouter.get('/tasks', async (_req: Request, res: Response) => {
  try {
    const sb = getServiceClient()!;
    const staff = res.locals.staff;
    await refreshList();

    const { data, error } = await sb
      .from('collection_followups')
      .select(`
        id, payment_schedule_id, status, outcome_notes,
        payment_schedules ( month_number, due_date, amount, paid_amount ),
        chit_members!inner (
          ticket_number,
          customers ( full_name, phone, address_line1, address_line2, city, postal_code ),
          chit_groups!inner ( accounting_type )
        )
      `)
      .eq('follow_up_date', todayIST())
      .eq('assigned_staff_id', staff.id)
      .eq('chit_members.chit_groups.accounting_type', 'accounted')
      .limit(1000);
    if (error) throw error;

    const rows = (data || []) as any[];
    const waiting = new Map<string, number>();
    if (rows.length) {
      const { data: pending, error: pendingError } = await sb
        .from('staff_collections')
        .select('payment_schedule_id, amount')
        .eq('status', 'pending')
        .in('payment_schedule_id', rows.map((r) => r.payment_schedule_id));
      if (pendingError) throw pendingError;
      for (const p of pending || []) {
        waiting.set(p.payment_schedule_id, (waiting.get(p.payment_schedule_id) || 0) + Number(p.amount));
      }
    }

    const today = Date.parse(todayIST());
    const tasks = rows.map((r) => {
      const schedule = r.payment_schedules;
      const customer = r.chit_members?.customers;
      const awaiting = waiting.get(r.payment_schedule_id) || 0;
      return {
        id: r.id,
        customerName: customer?.full_name || '',
        phone: customer?.phone || '',
        address: [customer?.address_line1, customer?.address_line2, customer?.city, customer?.postal_code].filter(Boolean).join(', '),
        ticket: r.chit_members?.ticket_number || null,
        instalment: schedule?.month_number,
        dueDate: schedule?.due_date,
        daysOverdue: Math.round((today - Date.parse(schedule?.due_date)) / 86_400_000) || 0,
        toCollect: Math.max(0, Number(schedule?.amount || 0) - Number(schedule?.paid_amount || 0) - awaiting),
        awaiting,
        status: r.status,
        notes: r.outcome_notes || '',
      };
    }).filter((task) => task.toCollect > 0 || task.awaiting > 0)
      .sort((a, b) => b.daysOverdue - a.daysOverdue || a.customerName.localeCompare(b.customerName));

    return res.json({ ok: true, staffName: staff.full_name, tasks });
  } catch (error: any) {
    console.error('[Staff] tasks failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not load your collections. Please try again.' });
  }
});

/** Record how a call or visit went. Never affects money. */
staffRouter.post('/tasks/:id/status', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    const status = String(req.body?.status || '');
    if (!UUID.test(id) || !CONTACT_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid update.' });
    const { data, error } = await getServiceClient()!
      .from('collection_followups')
      .update({ status, outcome_notes: clean(req.body?.notes, 500) })
      .eq('id', id)
      .eq('assigned_staff_id', res.locals.staff.id)
      .eq('follow_up_date', todayIST())
      .select('id');
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: 'This collection is no longer assigned to you.' });
    return res.json({ ok: true });
  } catch (error: any) {
    console.error('[Staff] status failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not save. Please try again.' });
  }
});

/** Report money collected. It counts as paid only after an admin confirms. */
staffRouter.post('/collections', async (req: Request, res: Response) => {
  try {
    const sb = getServiceClient()!;
    const { taskId, amount, method, reference, notes, requestId } = req.body ?? {};
    if (!UUID.test(String(taskId)) || !UUID.test(String(requestId))) return res.status(400).json({ error: 'Invalid collection.' });
    // In paise: a balance after dividend is not always a whole rupee.
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Enter a valid amount.' });
    }
    if (!METHODS.includes(method)) return res.status(400).json({ error: 'Choose how the customer paid.' });
    if (method !== 'cash' && !clean(reference, 100)) {
      return res.status(400).json({ error: 'Enter the payment reference or cheque number.' });
    }

    const { data: task, error: taskError } = await sb
      .from('collection_followups')
      .select('payment_schedule_id')
      .eq('id', taskId)
      .eq('assigned_staff_id', res.locals.staff.id)
      .maybeSingle();
    if (taskError) throw taskError;
    if (!task) return res.status(404).json({ error: 'This collection is no longer assigned to you.' });

    const { data, error } = await sb.rpc('submit_staff_collection', {
      p_staff_id: res.locals.staff.id,
      p_schedule_id: (task as any).payment_schedule_id,
      p_amount: amount,
      p_method: method,
      p_reference: clean(reference, 100),
      p_notes: clean(notes, 300),
      p_request_id: requestId,
      p_today: todayIST(),
    });
    if (error) {
      if (/STAFF_NOT_ASSIGNED/.test(error.message)) return res.status(404).json({ error: 'This collection is no longer assigned to you.' });
      if (/STAFF_AMOUNT_TOO_HIGH/.test(error.message)) return res.status(409).json({ error: 'This is more than the amount left to collect. Refresh and check again.' });
      throw error;
    }
    const row: any = Array.isArray(data) ? data[0] : data;
    // A retry of an entry that did reach us, but with a different amount typed.
    if (Number(row.amount) !== amount || row.payment_method !== method) {
      return res.status(409).json({ error: 'Your earlier entry was already saved. Check "My entries" before adding another.' });
    }
    return res.json({ ok: true, id: row.id });
  } catch (error: any) {
    console.error('[Staff] collection failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not save the collection. Please try again.' });
  }
});

/** The staff member's own reports from the last 30 days. */
staffRouter.get('/collections', async (_req: Request, res: Response) => {
  try {
    const { data, error } = await getServiceClient()!
      .from('staff_collections')
      .select('id, amount, payment_method, reference, status, review_reason, created_at, payment_schedules ( month_number ), chit_members ( customers ( full_name ) )')
      .eq('staff_id', res.locals.staff.id)
      .gte('created_at', new Date(Date.now() - 30 * 86_400_000).toISOString())
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;
    return res.json({
      ok: true,
      collections: (data || []).map((r: any) => ({
        id: r.id,
        customerName: r.chit_members?.customers?.full_name || '',
        instalment: r.payment_schedules?.month_number,
        amount: Number(r.amount),
        method: r.payment_method,
        reference: r.reference,
        status: r.status,
        reason: r.review_reason,
        createdAt: r.created_at,
      })),
    });
  } catch (error: any) {
    console.error('[Staff] history failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not load your entries. Please try again.' });
  }
});

/** Undo a mistake, only while the admin has not acted on it. */
staffRouter.post('/collections/:id/cancel', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!UUID.test(id)) return res.status(400).json({ error: 'Invalid collection.' });
    const { data, error } = await getServiceClient()!
      .from('staff_collections')
      .update({ status: 'cancelled' })
      .eq('id', id)
      .eq('staff_id', res.locals.staff.id)
      .eq('status', 'pending')
      .select('id');
    if (error) throw error;
    if (!data?.length) return res.status(409).json({ error: 'The office has already checked this entry.' });
    return res.json({ ok: true });
  } catch (error: any) {
    console.error('[Staff] cancel failed:', error?.message || error);
    return res.status(500).json({ error: 'Could not cancel. Please try again.' });
  }
});
