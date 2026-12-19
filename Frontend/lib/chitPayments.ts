/** Shared chit payment / payable-installment logic (accounted + unaccounted). */

export interface AuctionCycleInfo {
  id?: string;
  auction_number: number | null;
  status?: string | null;
  scheduled_at?: string | null;
  final_due_amount?: number | null;
  installment_due?: number | null;
}

const AUCTION_STATUS_PRIORITY: Record<string, number> = {
  completed: 3,
  live: 2,
  upcoming: 1,
  cancelled: 0,
};

/** One row per auction_number — prefers completed > live > upcoming */
export function dedupeAuctionCycles(auctions: AuctionCycleInfo[]): AuctionCycleInfo[] {
  const map = new Map<number, AuctionCycleInfo>();
  for (const auction of auctions) {
    if (auction.auction_number == null) continue;
    const existing = map.get(auction.auction_number);
    const auctionPriority = AUCTION_STATUS_PRIORITY[auction.status || ''] || 0;
    const existingPriority = AUCTION_STATUS_PRIORITY[existing?.status || ''] || 0;
    if (!existing || auctionPriority > existingPriority) {
      map.set(auction.auction_number, auction);
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => (a.auction_number ?? 0) - (b.auction_number ?? 0),
  );
}

/** A member's slice of the group: 1 for a full ticket, 0.5 for a half ticket. */
export function participationShareOf(member?: { participation_share?: number | string | null } | null): number {
  const share = Number(member?.participation_share ?? 1);
  return share > 0 ? share : 1;
}

/**
 * Auctions store the instalment for ONE full ticket. A half ticket pays half.
 * Run per-member screens through this before any of the due helpers below so
 * they agree with payment_schedules, which the settlement already scales.
 */
export function scaleCyclesToShare<T extends AuctionCycleInfo>(auctions: T[], share: number): T[] {
  if (share === 1) return auctions;
  const scale = (value?: number | null) => (value == null ? value : Math.round(value * share));
  return auctions.map((a) => ({
    ...a,
    final_due_amount: scale(a.final_due_amount),
    installment_due: scale(a.installment_due),
  }));
}

/** Local calendar date as YYYY-MM-DD. toISOString() is UTC, a day early in India. */
export function toDateString(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function findSettledAuction(auctions: AuctionCycleInfo[], auctionNumber: number): AuctionCycleInfo | undefined {
  return dedupeAuctionCycles(auctions).find((a) => a.auction_number === auctionNumber);
}

/**
 * Payable amount for a collection/payment cycle (month_number = auction_number).
 * - Cycle N is collectible only after auction N is settled.
 * - Before auction 1 settles: cycle 1 uses base monthly installment.
 * - After auction N settles: cycle N uses that auction's settlement (final_due_amount).
 */
export function getCycleDueAmount(
  monthNumber: number,
  monthlyInstallment: number,
  auctions: AuctionCycleInfo[],
): number | null {
  const auction = findSettledAuction(auctions, monthNumber);

  if (monthNumber <= 1 && auction?.status !== 'completed') {
    return monthlyInstallment;
  }

  if (auction?.status !== 'completed') {
    return null;
  }

  if (auction.final_due_amount != null && auction.final_due_amount >= 0) {
    return auction.final_due_amount;
  }
  if (auction.installment_due != null && auction.installment_due > 0) {
    return auction.installment_due;
  }

  return null;
}

/** Whether cash/payment can be recorded for this cycle (auction must be settled). */
export function isCycleCollectible(
  monthNumber: number,
  auctions: AuctionCycleInfo[],
): boolean {
  return getCycleDueAmount(monthNumber, 0, auctions) != null;
}

/** Fallback to monthly installment when cycle due is not yet settled. */
export function getCycleDueAmountWithFallback(
  monthNumber: number,
  monthlyInstallment: number,
  auctions: AuctionCycleInfo[],
): number {
  return getCycleDueAmount(monthNumber, monthlyInstallment, auctions) ?? monthlyInstallment;
}

/** Payable installment from a completed auction settlement. */
export function getMemberDueAfterAuction(
  auction: AuctionCycleInfo,
  monthlyInstallment: number,
): number | null {
  if (auction.status !== 'completed') return null;
  if (auction.final_due_amount != null && auction.final_due_amount >= 0) {
    return auction.final_due_amount;
  }
  if (auction.installment_due != null && auction.installment_due > 0) {
    return auction.installment_due;
  }
  return null;
}

export type CyclePaymentStatus = 'awaiting_auction' | 'unpaid' | 'partial' | 'full';

/** Cash-only dues are collected to the nearest rupee; database units stay paise. */
export function roundCashPaise(amount: number): number {
  return Math.round(amount / 100) * 100;
}

export function getCashCycleDueAmount(
  monthNumber: number,
  monthlyInstallment: number,
  auctions: AuctionCycleInfo[],
): number | null {
  const due = getCycleDueAmount(monthNumber, monthlyInstallment, auctions);
  return due == null ? null : roundCashPaise(due);
}

/** Member payment state for a cycle (cash or logged transactions). */
export function getCyclePaymentStatus(
  monthNumber: number,
  monthlyInstallment: number,
  auctions: AuctionCycleInfo[],
  paidAmount: number,
  cashOnly = false,
): CyclePaymentStatus {
  const due = cashOnly
    ? getCashCycleDueAmount(monthNumber, monthlyInstallment, auctions)
    : getCycleDueAmount(monthNumber, monthlyInstallment, auctions);
  if (due == null) return 'awaiting_auction';
  if (paidAmount >= due) return 'full';
  if (paidAmount > 0) return 'partial';
  return 'unpaid';
}

export function isCycleFullyCollected(
  monthNumber: number,
  monthlyInstallment: number,
  auctions: AuctionCycleInfo[],
  paidAmount: number,
): boolean {
  return getCyclePaymentStatus(monthNumber, monthlyInstallment, auctions, paidAmount) === 'full';
}

export function getCycleRemainingDue(
  monthNumber: number,
  monthlyInstallment: number,
  auctions: AuctionCycleInfo[],
  paidAmount: number,
  cashOnly = false,
): number | null {
  const due = cashOnly
    ? getCashCycleDueAmount(monthNumber, monthlyInstallment, auctions)
    : getCycleDueAmount(monthNumber, monthlyInstallment, auctions);
  if (due == null) return null;
  return Math.max(0, due - paidAmount);
}

/** Months fully collected — partial cycles stay open for top-up/edit. */
export function getFullyCollectedMonths(
  collections: Array<{ month_number: number; amount: number }>,
  monthlyInstallment: number,
  auctions: AuctionCycleInfo[],
  excludeId?: string,
): number[] {
  return collections
    .filter((c) => {
      if (excludeId && 'id' in c && (c as { id?: string }).id === excludeId) return false;
      return getCyclePaymentStatus(c.month_number, monthlyInstallment, auctions, c.amount, true) === 'full';
    })
    .map((c) => c.month_number);
}

/** @deprecated Use getCycleDueAmount */
export const getUnaccountedCycleDueAmount = getCycleDueAmount;

/**
 * Ensure base payment_schedules rows exist for a newly added member (all cycles).
 * Uses base monthly_installment (pre-settlement). Settlements for past cycles
 * are backfilled by the backend's atomic auction settlement endpoint.
 */
export async function ensureBaseSchedulesForMember(
  supabaseClient: { from: (table: string) => any },
  membershipId: string,
  group: { start_date?: string | null; monthly_installment?: number | null; duration_months?: number | null },
  share = 1,
): Promise<number> {
  if (!membershipId || !group) return 0;

  const { data: existing } = await supabaseClient
    .from('payment_schedules')
    .select('id')
    .eq('chit_member_id', membershipId);

  if (existing && existing.length > 0) return existing.length;

  const duration = Number(group.duration_months || 0);
  if (duration <= 0) return 0;

  const baseAmount = Math.round(Number(group.monthly_installment || 0) * share);
  const start = group.start_date ? new Date(group.start_date) : new Date();
  start.setDate(1);

  const rows: any[] = [];
  for (let i = 0; i < duration; i++) {
    const monthNum = i + 1;
    const due = new Date(start);
    due.setMonth(due.getMonth() + monthNum);
    due.setDate(0);
    rows.push({
      chit_member_id: membershipId,
      month_number: monthNum,
      due_date: toDateString(due),
      amount: baseAmount,
      paid: false,
      paid_at: null,
      dividend_amount: 0,
    });
  }

  const { error } = await supabaseClient.from('payment_schedules').insert(rows);
  if (error) {
    console.warn('ensureBaseSchedulesForMember insert error (non-fatal):', error.message);
    return 0;
  }
  return rows.length;
}
