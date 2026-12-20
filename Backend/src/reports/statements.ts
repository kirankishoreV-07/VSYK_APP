import { inWords } from './words';
import type { Report } from './pdf';

export type Member = {
  id: string; ticket_number: number; participation_share: number; bid_status?: string;
  customers: { full_name: string; customer_id: string; phone?: string | null };
  chit_groups: {
    id: string; name: string; duration_months: number; monthly_installment: number; accounting_type: string;
    value?: number | null; status?: string; start_date?: string | null; agr_number?: string | null; pso_number?: string | null;
  };
};
export type Entry = {
  id: string; member: Member; date: string; amount: number; type: string;
  source?: 'cash' | 'ledger'; method: string; status: string; cycle?: number; external?: string;
  collectedBy?: string;
};
export type Schedule = { month_number: number; paid: boolean; amount: number; paid_at?: string; due_date?: string | null };
export type Auction = { auction_number: number; final_due_amount?: number; installment_due?: number; winner_member_id?: string; winner_prize_amount?: number; dividend_amount?: number };

const day = 86400000, offset = 330 * 60000;
const date = (value: string | number) => new Date(value).toLocaleDateString('en-GB', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric',
}).replace('Sept', 'Sep');
export const money = (n: number) => '₹' + (n / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const spelled: Record<string, string> = { installment: 'Instalment', manual: 'Recorded by office', upi: 'UPI' };
const label = (s: string) => spelled[s.toLowerCase()] ?? s.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
/** Agreement and sanction numbers, only when the office has recorded them. */
const registration = (g: Member['chit_groups']) => [
  g.agr_number && 'Agreement ' + g.agr_number, g.pso_number && 'PSO ' + g.pso_number,
].filter(Boolean).join('   ·   ');
const identity = (m: Member) => [m.customers.full_name, m.customers.customer_id, m.chit_groups.name, 'Ticket ' + (m.ticket_number ?? '—')].join('   /   ');
export const isPayment = (e: Entry) => e.type === 'installment' && e.status === 'completed' && e.amount > 0;

export function periodRange(period: string, now: Date) {
  const local = new Date(now.getTime() + offset);
  const today = Math.floor(local.getTime() / day) * day - offset;
  const monday = today - ((local.getUTCDay() + 6) % 7) * day;
  const month = (shift: number) => Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + shift, 1) - offset;
  const end = period === 'lastWeek' ? monday : period === 'lastMonth' ? month(0) : now.getTime() + 1;
  const start = period === 'week' ? monday : period === 'lastWeek' ? monday - 7 * day :
    period === 'month' ? month(0) : period === 'lastMonth' ? month(-1) : null;
  const frequency = period === 'week' || period === 'lastWeek' ? 'Weekly' :
    period === 'month' || period === 'lastMonth' ? 'Monthly' : '';
  return { start, end, frequency, title: start == null ? 'All records' : date(start) + ' – ' + date(end - 1) };
}

export type Position = {
  cycle: number; due: number | null; paid: number; remaining: number | null; dueDate?: string | null;
  last?: string | null; dividend: number; won: boolean; prize?: number;
};

/** What each cycle costs this member, what was paid and what is left. */
export function positions(m: Member, entries: Entry[], schedules: Schedule[], auctions: Auction[]): Position[] {
  const g = m.chit_groups, share = Number(m.participation_share) || 1;
  const cash = g.accounting_type === 'unaccounted';
  return Array.from({ length: g.duration_months }, (_, index) => {
    const n = index + 1;
    const auction = auctions.find(a => a.auction_number === n);
    const schedule = schedules.find(s => s.month_number === n);
    const base = auction ? (auction.final_due_amount ?? (Number(auction.installment_due) > 0 ? auction.installment_due : null))
      : n === 1 ? g.monthly_installment : null;
    const scaled = base == null ? null : Math.round(base * share);
    const due = scaled != null && cash ? Math.round(scaled / 100) * 100 : scaled;
    const payments = entries.filter(e => isPayment(e) && e.cycle === n && (e.source === 'cash') === cash);
    const paid = Math.max(payments.reduce((sum, e) => sum + e.amount, 0), !cash && schedule?.paid ? schedule.amount : 0);
    return {
      cycle: n, due, paid, remaining: due == null ? null : Math.max(0, due - paid), dueDate: schedule?.due_date,
      last: payments[0]?.date || (!cash && schedule?.paid ? schedule.paid_at : null),
      dividend: Math.round(Number(auction?.dividend_amount || 0) * share),
      won: auction?.winner_member_id === m.id, prize: auction?.winner_prize_amount,
    };
  });
}

/**
 * `position` is the receipt's own instalment. `before` is what had been paid
 * towards it before this payment, so an older receipt always reads the same.
 */
export function receipt(e: Entry, position?: Position, before = 0): Report {
  if (!isPayment(e)) throw Error('Invalid receipt');
  const g = e.member.chit_groups, share = Number(e.member.participation_share) || 1;
  const soFar = before + e.amount;
  return {
    kind: 'receipt', title: 'Payment receipt', period: date(e.date),
    amount: money(e.amount), words: inWords(e.amount),
    payer: e.member.customers.full_name, customerId: e.member.customers.customer_id,
    group: g.name, ticket: String(e.member.ticket_number ?? '—') + (share < 1 ? '   ·   ' + share * 100 + '% share' : ''),
    payerLines: e.member.customers.phone ? ['Mobile   +91 ' + e.member.customers.phone] : [],
    groupLines: [
      [g.value ? 'Chit value   ' + money(g.value).replace('.00', '') : '', g.duration_months + ' months'].filter(Boolean).join('   ·   '),
      registration(g),
    ].filter(Boolean),
    facts: position?.due != null ? [
      ['Instalment amount', money(position.due)],
      ...(position.dividend ? [['Dividend given', money(position.dividend)] as [string, string]] : []),
      ['Paid so far', money(soFar)],
      ['Balance', soFar >= position.due ? 'Nil' : money(position.due - soFar)],
    ] : [],
    details: [
      ['Receipt number', e.id],
      ['Date and time', date(e.date) + '   ·   ' + new Date(e.date).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST'],
      ['Payment method', label(e.method) + (e.collectedBy ? '   ·   Collected by ' + e.collectedBy : '')],
      ...(e.cycle ? [['Instalment', e.cycle + ' of ' + g.duration_months + (position?.dueDate ? '   ·   Due ' + date(position.dueDate) : '')]] : []),
      ...(e.external ? [['Payment reference', e.external]] : []),
    ],
    note: 'Please quote the receipt number when contacting us about this payment.',
  };
}

export function ledger(entries: Entry[], scope: string, period: string, paymentsOnly: boolean, frequency = ''): Report {
  const paid = entries.filter(isPayment);
  const total = paid.reduce((sum, e) => sum + e.amount, 0);
  const list = paymentsOnly ? paid : entries;
  const methods = new Map<string, number>();
  for (const e of paid) methods.set(label(e.method), (methods.get(label(e.method)) || 0) + e.amount);
  const byMethod = [...methods].sort((a, b) => b[1] - a[1]);
  const other = byMethod.slice(3).reduce((sum, [, n]) => sum + n, 0);
  const dividend = entries.filter(e => e.type === 'dividend' && e.status === 'completed').reduce((sum, e) => sum + e.amount, 0);
  const title = frequency ? frequency + ' payments' : 'Payment history';
  return {
    kind: 'ledger', title: paymentsOnly ? title : 'Transaction history', scope, period,
    metrics: [['Total paid', money(total)], paymentsOnly
      ? ['Average payment', paid.length ? money(Math.round(total / paid.length)) : '—']
      : ['Transactions', String(list.length)], ['Payments', String(paid.length)]],
    facts: [
      ...byMethod.slice(0, 3).map(([name, n]) => [name, money(n)] as [string, string]),
      ...(other ? [['Other methods', money(other)] as [string, string]] : dividend ? [['Dividends', money(dividend)] as [string, string]] : []),
    ],
    columns: paymentsOnly
      ? [['Date / cycle', 100], ['Group / ticket', 130], ['Method / reference', 187], ['Amount', 106, true]]
      : [['Date / cycle', 85], ['Group / ticket', 110], ['Method / reference', 139], ['Type / status', 93], ['Amount', 96, true]],
    rows: list.map(e => [date(e.date) + (e.cycle ? '\nCycle ' + e.cycle : ''),
      e.member.chit_groups.name + '\nTicket ' + (e.member.ticket_number ?? '—'), label(e.method) + '\n' + (e.external || e.id),
      ...(paymentsOnly ? [] : [label(e.type) + '\n' + label(e.status)]), money(e.amount)]),
    totals: paymentsOnly ? ['Total paid', '', '', money(total)] : undefined,
    note: paymentsOnly ? 'Each completed payment is listed separately, including partial payments towards the same instalment.'
      : 'The total includes completed instalment payments only. All dates follow Indian Standard Time.',
  };
}

export function collections(members: Member[], entries: Entry[], period: string, group?: string, groups: {id:string; name:string}[] = [], frequency = '', outstanding?: Map<string, number>): Report {
  const buckets = new Map<string, { name: string; ref: string; count: number; paid: number; dividends: number; due: number }>();
  for (const g of groups) buckets.set(g.id, { name: g.name, ref: '', count: 0, paid: 0, dividends: 0, due: 0 });
  const key = (m: Member) => group ? m.id : m.chit_groups.id;
  for (const m of members) buckets.set(key(m), {
    name: group ? m.customers.full_name : m.chit_groups.name,
    ref: group ? m.customers.customer_id + ' / ' + (m.ticket_number ?? '—') : '',
    count: 0, paid: 0, dividends: 0, due: 0,
  });
  let due = 0, pending = 0;
  for (const m of members) {
    const left = outstanding?.get(m.id) || 0;
    buckets.get(key(m))!.due += left;
    due += left;
    if (left) pending++;
  }
  let count = 0, paid = 0, dividends = 0;
  for (const e of entries) {
    const b = buckets.get(key(e.member))!;
    if (isPayment(e)) {
      b.count++; count++; b.paid += e.amount; paid += e.amount;
    } else if (e.type === 'dividend' && e.status === 'completed') {
      b.dividends += e.amount; dividends += e.amount;
    }
  }
  const ordered = [...buckets.values()].sort((a,b) => b.paid - a.paid || a.name.localeCompare(b.name));
  return {
    kind: 'collections',
    shares: ordered.map(b => paid ? b.paid / paid : 0),
    title: group ? 'Group collections' : frequency ? frequency + ' collections' : 'Collections report', period,
    totals: ['Total', paid ? '100%' : '—', String(count), money(paid), money(dividends), money(due)],
    scope: group || 'All chit groups',
    metrics: [['Total collected', money(paid)], ['Outstanding now', money(due)], ['Payments', String(count)]],
    facts: [
      ['Dividends', money(dividends)], ['Average payment', count ? money(Math.round(paid / count)) : '—'],
      [group ? 'Tickets' : 'Chit groups', String(buckets.size)], ['Tickets with dues', String(pending)],
    ],
    columns: [[group ? 'Member / ID / ticket' : 'Chit group', 139], ['Share', 69], ['Payments', 60, true], ['Collected', 89, true], ['Dividends', 77, true], ['Outstanding', 89, true]],
    rows: ordered.map(b =>
      [b.name + (b.ref ? '\n' + b.ref : ''), paid ? (100 * b.paid / paid).toFixed(1) + '%' : '—', String(b.count), money(b.paid), money(b.dividends), money(b.due)]),
    note: 'Outstanding is every confirmed due still unpaid today. All other figures are for the selected period.',
  };
}

export function cycles(m: Member, entries: Entry[], schedules: Schedule[], auctions: Auction[]): Report {
  const g = m.chit_groups, share = Number(m.participation_share) || 1;
  const list = positions(m, entries, schedules, auctions);
  const total = list.reduce((sum, p) => sum + p.paid, 0);
  const balance = list.reduce((sum, p) => sum + (p.remaining ?? 0), 0);
  const rows = list.map(p => [String(p.cycle), p.dueDate ? date(p.dueDate) : '—', p.due == null ? '—' : money(p.due), money(p.paid),
    p.remaining == null ? '—' : money(p.remaining), p.last ? date(p.last) : '—',
    (p.remaining == null ? 'Awaiting auction' : p.remaining === 0 ? 'Paid' : p.paid ? 'Partial' : 'Pending') +
      (p.won ? '\nWon' + (p.prize ? ' · ' + money(p.prize) : '') : '')]);
  const dividend = entries.filter(e => e.type === 'dividend' && e.status === 'completed').reduce((sum, e) => sum + e.amount, 0);
  return {
    kind: 'cycles', title: 'Instalment statement', scope: identity(m), period: 'All cycles',
    registration: registration(g),
    metrics: [['Total paid', money(total)], ['Outstanding', money(balance)], ['Cycles paid', list.filter(p => p.remaining === 0).length + ' of ' + rows.length]],
    facts: [
      ['Chit value', g.value ? money(g.value) : '—'],
      ['Base instalment', money(Math.round(g.monthly_installment * share))],
      ['Dividends earned', money(dividend)],
      share < 1 ? ['Your share', share * 100 + '%'] : ['Started on', g.start_date ? date(g.start_date) : '—'],
    ],
    columns: [['Cycle', 40], ['Due date', 74], ['Due', 80, true], ['Paid', 80, true], ['Balance', 74, true], ['Last paid', 74], ['Status', 101]],
    rows, note: 'Outstanding includes confirmed dues only. Future amounts depend on auction results.',
  };
}
export { identity };
