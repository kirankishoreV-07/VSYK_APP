import { useQuery } from '@tanstack/react-query';
import { supabase } from '../supabase';
import { roundCashPaise } from '../chitPayments';

// ─── Types ────────────────────────────────────────────────────

export type ChitGroup = {
  id: string;
  name: string;
  value: number;              // in paise
  duration_months: number;
  monthly_installment: number; // in paise
  status: 'draft' | 'active' | 'completed' | 'cancelled';
  accounting_type: 'accounted' | 'unaccounted';
};

export type PaymentSchedule = {
  id: string;
  month_number: number;
  due_date: string;
  amount: number;
  paid: boolean;
  dividend_amount: number;
};

export type ActiveChit = {
  membership_id: string;
  current_month: number;
  bid_status: 'active' | 'bidding' | 'completed' | 'foreclosed';
  chit_group: ChitGroup;
  next_payment: PaymentSchedule | null;
};

export type UpcomingAuction = {
  id: string;
  scheduled_at: string;
  status: string;
  min_bid: number;
  chit_group: { name: string } | null;
  has_reminder: boolean;
};

export type DashboardStats = {
  total_portfolio_value: number;  // in paise
  total_earnings: number;         // in paise
  active_chit_count: number;
};

// ─── Hooks ────────────────────────────────────────────────────

/**
 * Fetch the current user's chits with the next payment. Finished chits are
 * left out unless asked for.
 */
export function useActiveChits(memberId: string | null, includeFinished = false) {
  return useQuery<ActiveChit[]>({
    queryKey: ['active-chits', memberId, includeFinished ? 'all' : 'active'],
    queryFn: async () => {
      if (!memberId) return [];

      // Fetch memberships with their chit group
      let query = supabase
        .from('chit_members')
        .select(`
          id,
          current_month,
          bid_status,
          chit_group:chit_groups (
            id, name, value, duration_months, monthly_installment, status, accounting_type
          )
        `)
        .eq('customer_id', memberId);
      if (!includeFinished) query = query.neq('bid_status', 'completed').neq('bid_status', 'foreclosed');

      const { data: memberships, error: mErr } = await query;
      if (mErr) throw new Error(mErr.message);
      if (!memberships || memberships.length === 0) return [];

      // For each membership, fetch the next unpaid payment schedule
      const results: ActiveChit[] = await Promise.all(
        memberships.map(async (m: any) => {
          const isCash = m.chit_group?.accounting_type === 'unaccounted';
          const [{ data: payments, error: pErr }, { data: cash, error: cErr }] = await Promise.all([
            supabase
              .from('payment_schedules')
              .select('*')
              .eq('chit_member_id', m.id)
              .eq('paid', false)
              .order('month_number', { ascending: true }),
            // Cash groups record money in cash_collections and never set
            // payment_schedules.paid, so the paid months must be taken from there.
            isCash
              ? supabase.from('cash_collections').select('month_number, amount').eq('chit_member_id', m.id)
              : Promise.resolve({ data: [] as { month_number: number; amount: number }[], error: null }),
          ]);
          if (pErr) throw new Error(pErr.message);
          if (cErr) throw new Error(cErr.message);

          const next = (payments ?? [])
            .map((p: any) => {
              const paid = isCash
                ? (cash ?? []).filter((c) => c.month_number === p.month_number).reduce((sum, c) => sum + Number(c.amount || 0), 0)
                : Number(p.paid_amount || 0);
              const due = isCash ? roundCashPaise(Number(p.amount || 0)) : Number(p.amount || 0);
              return { ...p, amount: Math.max(0, due - paid) };
            })
            .find((p: any) => p.amount > 0);

          return {
            membership_id: m.id,
            current_month: m.current_month,
            bid_status: m.bid_status,
            chit_group: m.chit_group as ChitGroup,
            next_payment: (next as PaymentSchedule | undefined) ?? null,
          };
        })
      );

      return results;
    },
    staleTime: 2 * 60 * 1000,
  });
}

/** Fetch dashboard stats — portfolio value and total earnings */
export function useDashboardStats(memberId: string | null) {
  return useQuery<DashboardStats>({
    queryKey: ['dashboard-stats', memberId],
    queryFn: async () => {
      if (!memberId) return { total_portfolio_value: 0, total_earnings: 0, active_chit_count: 0 };

      // 1) Active count
      const { count, error: countError } = await supabase
        .from('chit_members')
        .select('*', { count: 'exact', head: true })
        .eq('customer_id', memberId)
        .neq('bid_status', 'completed');
      if (countError) throw countError;

      // 2) Portfolio value & Earnings
      const { data: memberships, error: membershipsError } = await supabase
        .from('chit_members')
        .select(`
          id,
          chit_group:chit_groups (value)
        `)
        .eq('customer_id', memberId);
      if (membershipsError) throw membershipsError;

      let portfolioValue = 0;
      let totalEarnings = 0;

      if (memberships) {
        for (const m of memberships) {
          if (m.chit_group) {
            portfolioValue += Number((m.chit_group as any).value || 0);
          }
          const { data: dividendRows, error: dividendError } = await supabase
            .from('chit_member_transactions')
            .select('amount')
            .eq('chit_member_id', m.id)
            .eq('payment_type', 'dividend')
            .eq('status', 'completed');
          if (dividendError) throw dividendError;
          totalEarnings += (dividendRows || []).reduce(
            (sum, row) => sum + Number(row.amount || 0), 0,
          );
        }
      }

      return {
        total_portfolio_value: portfolioValue,
        total_earnings: totalEarnings,
        active_chit_count: count ?? 0,
      };
    },
    staleTime: 5 * 60 * 1000,
  });
}

/** Fetch upcoming auctions with reminder status */
export function useUpcomingAuctions(memberId: string | null) {
  return useQuery<UpcomingAuction[]>({
    queryKey: ['upcoming-auctions', memberId],
    queryFn: async () => {
      if (!memberId) return [];

      // 1. Get the group IDs this member belongs to
      const { data: memberGroups, error: groupsError } = await supabase
        .from('chit_members')
        .select('chit_group_id')
        .eq('customer_id', memberId)
        .neq('bid_status', 'completed');
      if (groupsError) throw groupsError;
        
      const groupIds = (memberGroups || []).map((g: any) => g.chit_group_id);
      if (groupIds.length === 0) return [];

      const now = new Date().toISOString();

      // 2. Fetch upcoming auctions for those groups
      const { data: allAuctions, error } = await supabase
        .from('auctions')
        .select(`
          id,
          chit_group_id,
          scheduled_at,
          status,
          min_bid,
          chit_group:chit_groups ( name )
        `)
        .in('chit_group_id', groupIds)
        .eq('status', 'upcoming')
        .gt('min_bid', 0)
        .not('scheduled_at', 'is', null)
        .gte('scheduled_at', now)
        .order('scheduled_at', { ascending: true })
        .limit(20);

      if (error) throw new Error(error.message);
      if (!allAuctions || allAuctions.length === 0) return [];

      // 3. Filter: keep only the FIRST upcoming auction per group
      const upcomingSeen = new Set();
      const filteredAuctions = allAuctions.filter((a: any) => {
        if (upcomingSeen.has(a.chit_group_id)) return false;
        upcomingSeen.add(a.chit_group_id);
        return true;
      });

      // 4. Return top 5 unique upcoming auctions, with this member's own
      // reminders (row-level security only ever returns the caller's).
      const top = filteredAuctions.slice(0, 5);
      const { data: reminders, error: remindersError } = await supabase
        .from('auction_reminders')
        .select('auction_id')
        .in('auction_id', top.map((a: any) => a.id));
      if (remindersError) throw remindersError;
      const reminded = new Set((reminders || []).map((r: any) => r.auction_id));

      return top.map((a: any) => ({
        id: a.id,
        scheduled_at: a.scheduled_at,
        status: a.status,
        min_bid: Number(a.min_bid ?? 0),
        chit_group: a.chit_group,
        has_reminder: reminded.has(a.id),
      }));
    },
    staleTime: 60 * 1000,
  });
}

// ─── Formatters ───────────────────────────────────────────────

/** Format paise (integer) → ₹X,XX,XXX */
export function formatPaise(paise: number): string {
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

/** Format a date string → "15 Nov" */
export function formatShortDate(dateStr: string, locale = 'en-IN'): string {
  return new Date(dateStr).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
  });
}

/** Format auction scheduled_at → "Starts in 4 hours" or "Tomorrow at 10:00 AM" */
export function formatAuctionTime(scheduledAt: string, language: 'en' | 'ta' = 'en'): string {
  const now = new Date();
  const scheduled = new Date(scheduledAt);
  const diffMs = scheduled.getTime() - now.getTime();
  if (diffMs <= 0) return language === 'ta' ? 'இப்போது தொடங்குகிறது' : 'Starting now';

  const totalMinutes = Math.floor(diffMs / 60000);
  const totalHours = Math.floor(totalMinutes / 60);
  const totalDays = Math.floor(totalHours / 24);
  const months = Math.floor(totalDays / 30);
  const days = totalDays % 30;
  const hours = totalHours % 24;
  const mins = totalMinutes % 60;

  if (months > 0) {
    return language === 'ta'
      ? `${months} மாதம்${days > 0 ? ` ${days} நாள்` : ''} கழித்து தொடங்கும்`
      : `Starts in ${months} mo${days > 0 ? ` ${days} d` : ''}`;
  }
  if (days > 0) {
    return language === 'ta'
      ? `${days} நாள்${hours > 0 ? ` ${hours} மணி` : ''} கழித்து தொடங்கும்`
      : `Starts in ${days} d${hours > 0 ? ` ${hours} h` : ''}`;
  }
  if (totalHours > 0) {
    return language === 'ta'
      ? `${totalHours} மணி${mins > 0 ? ` ${mins} நிமிடம்` : ''} கழித்து தொடங்கும்`
      : `Starts in ${totalHours} h${mins > 0 ? ` ${mins} m` : ''}`;
  }
  return language === 'ta'
    ? `${Math.max(totalMinutes, 1)} நிமிடத்தில் தொடங்கும்`
    : `Starts in ${Math.max(totalMinutes, 1)} m`;
}
