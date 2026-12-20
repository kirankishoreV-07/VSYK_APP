import { Router, type RequestHandler } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { requireAdminAuth } from '../middleware/adminAuth';
import { getAuthedCustomerId } from '../middleware/memberAuth';
import { renderPdf, type Report } from './pdf';
import {
  collections, cycles, identity, isPayment, ledger, money, periodRange, positions, receipt,
  type Auction, type Entry, type Member, type Schedule,
} from './statements';

export const reportRouter = Router();
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

async function all<T>(build: () => any): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await build().order('id').range(offset, offset + 499);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}

// Only query IDs from the caller's authorized membership set. Keep IN filters short.
async function readEntries(db: SupabaseClient, members: Member[], range: ReturnType<typeof periodRange>) {
  const byId = new Map(members.map(m => [m.id, m]));
  const entries: Entry[] = [];
  for (let i = 0; i < members.length; i += 100) {
    const ids = members.slice(i, i + 100).map(m => m.id);
    const read = (table: string, fields: string, date: string) => all<any>(() => {
      let query = db.from(table).select(fields).in('chit_member_id', ids).lt(date, new Date(range.end).toISOString());
      if (range.start != null) query = query.gte(date, new Date(range.start).toISOString());
      return query;
    });
    const [cash, transactions] = await Promise.all([
      read('cash_collections', 'id,chit_member_id,amount,month_number,recorded_at', 'recorded_at'),
      read('chit_member_transactions', 'id,chit_member_id,amount,transaction_date,status,payment_method,external_payment_id,payment_type,notes,payment_schedules(month_number),auctions(auction_number)', 'transaction_date'),
    ]);
    for (const t of cash) entries.push({
      id: t.id, member: byId.get(t.chit_member_id)!, amount: Number(t.amount), date: t.recorded_at,
      type: 'installment', status: 'completed', source: 'cash', method: 'Cash', cycle: t.month_number,
    });
    for (const t of transactions) entries.push({
      id: t.id, member: byId.get(t.chit_member_id)!, amount: Number(t.amount), date: t.transaction_date,
      source: 'ledger', type: t.payment_type, status: t.status, method: t.payment_method || '—', external: t.external_payment_id || staffNote(t.notes)?.ref,
      collectedBy: staffNote(t.notes)?.by,
      cycle: t.payment_schedules?.month_number ?? t.auctions?.auction_number ?? (Number(t.notes?.match(/Month\s+(\d+)/i)?.[1]) || undefined),
    });
  }
  return entries.sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
}

/** Confirmed staff collections carry "Collected by <name> · Ref <number>" (migration 047). */
function staffNote(notes?: string | null) {
  const match = notes?.match(/^Collected by (.+?)(?: · Ref (.+?))?(?: · |$)/);
  return match ? { by: match[1], ref: match[2] } : null;
}

async function readDues(db: SupabaseClient, members: Member[]) {
  const schedules = new Map<string, Schedule[]>(), auctions = new Map<string, Auction[]>();
  const groupIds = [...new Set(members.map(m => m.chit_groups.id))];
  const add = <T>(map: Map<string, T[]>, key: string, row: T) => { map.set(key, [...(map.get(key) || []), row]); };
  for (let i = 0; i < members.length; i += 100) {
    for (const row of await all<any>(() => db.from('payment_schedules')
      .select('id,chit_member_id,month_number,amount,paid,paid_at,due_date').in('chit_member_id', members.slice(i, i + 100).map(m => m.id)))) {
      add(schedules, row.chit_member_id, row);
    }
  }
  for (let i = 0; i < groupIds.length; i += 100) {
    for (const row of await all<any>(() => db.from('auctions')
      .select('id,chit_group_id,auction_number,final_due_amount,installment_due,dividend_amount,winner_member_id,winner_prize_amount')
      .in('chit_group_id', groupIds.slice(i, i + 100)).eq('status', 'completed'))) {
      add(auctions, row.chit_group_id, row);
    }
  }
  return (m: Member, entries: Entry[]) => [m, entries, schedules.get(m.id) || [], auctions.get(m.chit_groups.id) || []] as const;
}

const exportReport: RequestHandler = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { kind, membershipId, groupId, period = 'all', reference, cycle } = req.body || {};
  const admin = Boolean(res.locals.adminUserId);
  if (!['payments','transactions','cycles','receipt','receipts','collections'].includes(kind) ||
      !['week','lastWeek','month','lastMonth','all'].includes(period) ||
      [membershipId, groupId].some(id => id !== undefined && (typeof id !== 'string' || !uuid.test(id))) ||
      (kind === 'collections' && (!admin || membershipId)) || (groupId && kind !== 'collections') ||
      (!membershipId && (['receipt','receipts','cycles'].includes(kind) || (admin && kind !== 'collections'))) ||
      (cycle !== undefined && (!Number.isInteger(cycle) || cycle < 1)) ||
      (kind === 'receipt' && (typeof reference !== 'string' || !reference) && !cycle)) {
    return res.status(400).json({ error: 'Invalid report selection.' });
  }
  try {
    const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const customerId = admin ? null : await getAuthedCustomerId(db, req);
    if (!admin && !customerId) return res.status(401).json({ error: 'Sign in to download a report.' });
    const members = await all<Member>(() => {
      let q = db.from('chit_members').select('id,ticket_number,participation_share,bid_status,customers!inner(full_name,customer_id,phone),chit_groups!inner(id,name,duration_months,monthly_installment,accounting_type,value,status,start_date,agr_number,pso_number)');
      if (customerId) q = q.eq('customer_id', customerId);
      if (membershipId) q = q.eq('id', membershipId);
      if (groupId) q = q.eq('chit_group_id', groupId);
      return q;
    });
    const m = members[0];
    if (!m && (membershipId || !admin)) return res.status(404).json({ error: 'No membership found.' });
    const now = new Date();
    const range = periodRange(['payments','transactions','collections'].includes(kind) ? period : 'all', now);
    // Outstanding dues need every payment ever made, whatever period is shown.
    const everything = await readEntries(db, members, kind === 'collections' ? periodRange('all', now) : range);
    const entries = kind === 'collections'
      ? everything.filter(e => Date.parse(e.date) < range.end && (range.start == null || Date.parse(e.date) >= range.start))
      : everything;
    let report: Report;
    if (kind === 'receipts') {
      return res.json({ receipts: entries.filter(e => isPayment(e) && (!cycle || e.cycle === cycle)).map(e => ({
        reference: e.id, amount: money(e.amount), cycle: e.cycle,
        date: new Date(e.date).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
      })) });
    } else if (kind === 'receipt') {
      // With only a cycle, the newest payment towards that instalment.
      const match = entries.find(e => isPayment(e) && (reference ? e.id === reference || e.external === reference : e.cycle === cycle));
      if (!match) return res.status(404).json({ error: 'Completed payment not found.' });
      const position = match.cycle
        ? positions(...(await readDues(db, [m]))(m, entries)).find(p => p.cycle === match.cycle) : undefined;
      const before = entries.filter(e => isPayment(e) && e.cycle === match.cycle && e.source === match.source && entries.indexOf(e) > entries.indexOf(match))
        .reduce((sum, e) => sum + e.amount, 0);
      report = receipt(match, position, before);
    } else if (kind === 'cycles') {
      report = cycles(...(await readDues(db, [m]))(m, entries));
    } else if (kind === 'collections') {
      let group = groupId ? m?.chit_groups.name : undefined;
      if (groupId && !m) {
        const { data, error } = await db.from('chit_groups').select('name').eq('id', groupId).single();
        if (error) throw error;
        group = data.name;
      }
      const groups = groupId ? [] : await all<{ id: string; name: string }>(() => db.from('chit_groups').select('id,name'));
      // Same rule as the follow-up list: only members still in a running chit owe.
      const owing = members.filter(x => ['active', 'bidding'].includes(x.bid_status || '') && x.chit_groups.status !== 'draft');
      const dues = await readDues(db, owing);
      const byMember = new Map<string, Entry[]>();
      for (const e of everything) byMember.set(e.member.id, [...(byMember.get(e.member.id) || []), e]);
      const outstanding = new Map(owing.map(x => [x.id,
        positions(...dues(x, byMember.get(x.id) || [])).reduce((sum, p) => sum + (p.remaining ?? 0), 0)]));
      report = collections(members, entries, range.title, group, groups, range.frequency, outstanding);
    } else {
      const scope = membershipId ? identity(m) : [m.customers.full_name, m.customers.customer_id, 'All groups'].join('   /   ');
      report = ledger(entries, scope, range.title, kind === 'payments', range.frequency);
    }
    const buffer = await renderPdf(report, now);
    return res.json({ pdf: buffer.toString('base64') });
  } catch (error: any) {
    console.error('[Reports] Export failed', error?.code || error?.name);
    return res.status(500).json({ error: 'Could not prepare the document. Please try again.' });
  }
};

reportRouter.post('/admin', requireAdminAuth, exportReport);
reportRouter.post('/member', exportReport);
