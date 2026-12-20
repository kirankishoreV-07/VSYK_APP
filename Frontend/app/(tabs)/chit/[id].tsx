import ReportExport, { downloadReport } from '../../../components/ReportExport';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase';
import { formatPaise } from '../../../lib/hooks/useDashboard';
import {
  View, ScrollView, TouchableOpacity,
  StyleSheet, Alert, ActivityIndicator, NativeModules, Modal, TextInput, KeyboardAvoidingView, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LocalizedText as Text } from '../../../components/LocalizedText';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Svg, { Path, Circle } from 'react-native-svg';
import * as Haptics from 'expo-haptics';
import { Colors, Shadows } from '../../../lib/constants';
import { useMemberSession } from '../../../lib/MemberSessionContext';
import { ApiError, apiPostAuthed } from '../../../lib/api';
import { ErrorState } from '../../../components/ErrorState';
import { ONLINE_PAYMENTS_ENABLED, openSupport } from '../../../lib/support';
import { dedupeAuctionCycles, getCycleDueAmount, roundCashPaise, toDateString } from '../../../lib/chitPayments';
import { isMemberAuctionWinner, WINNER_HIGHLIGHT } from '../../../lib/auctionWinner';
import type { AuctionPrizeSettlement } from '../../../components/admin/customers/types';
import { MemberPrizePayoutDetailsModal } from '../../../components/member/MemberPrizePayoutDetailsModal';
import { useParentBack } from '../../../lib/hooks/useParentBack';
import { useTranslation } from 'react-i18next';
import { localeForLanguage } from '../../../lib/i18n';

type PaymentRow = {
  id: string;
  month_number: number;
  due_date: string;
  amount: number;
  paid_amount?: number;
  paid: boolean;
  paid_at: string | null;
  dividend_amount?: number;
};

type AuctionSettlement = {
  id: string;
  auction_number: number | null;
  installment_due: number | null;
  final_due_amount: number | null;
  scheduled_at: string | null;
  closes_at: string | null;
  status: string; // 'upcoming' | 'live' | 'completed'
  winner_member_id?: string | null;
  winner_prize_amount?: number | null;
};

type CashCollectionRow = {
  id: string;
  month_number: number;
  amount: number; // paise
  recorded_at: string;
};

type ChitDetailData = {
  id: string;
  current_month: number;
  bid_status: string;
  chit_group: {
    id: string;
    name: string;
    value: number;
    duration_months: number;
    monthly_installment: number;
    status: string;
    start_date?: string | null;
    accounting_type: 'accounted' | 'unaccounted';
  };
  payments: PaymentRow[];
};

/** Auto-generate and save payment schedule rows if they don't exist yet */
async function ensurePaymentSchedules(membershipId: string, group: ChitDetailData['chit_group']): Promise<PaymentRow[]> {
  const { data: existing, error: existingError } = await supabase.from('payment_schedules')
    .select('*').eq('chit_member_id', membershipId).order('month_number');
  // A failed read is not "no schedule yet".
  if (existingError) throw existingError;

  if (existing && existing.length > 0) return existing as PaymentRow[];

  // Generate based on chit group start_date
  const base = group.start_date ? new Date(group.start_date) : new Date();
  base.setDate(1); // Always start from the 1st

  const rows: Omit<PaymentRow, 'id'>[] = [];
  for (let i = 0; i < group.duration_months; i++) {
    const dueDate = new Date(base);
    dueDate.setMonth(dueDate.getMonth() + i + 1);
    dueDate.setDate(0); // Last day of the month
    rows.push({
      month_number: i + 1,
      due_date: toDateString(dueDate),
      amount: group.monthly_installment,
      paid: false,
      paid_at: null,
      dividend_amount: 0,
    } as any);
  }

  const toInsert = rows.map(r => ({ ...r, chit_member_id: membershipId }));
  const { data: inserted, error } = await supabase.from('payment_schedules').insert(toInsert).select();
  if (error) {
    // Return virtual rows if insert fails (e.g., RLS)
    return rows.map((r, idx) => ({ ...r, id: `virtual-${idx}` } as PaymentRow));
  }
  return (inserted ?? []) as PaymentRow[];
}

function useChitDetail(membershipId: string, memberId: string | null) {
  return useQuery<ChitDetailData | null>({
    queryKey: ['chit-detail', membershipId, memberId],
    queryFn: async () => {
      if (!memberId) return null;
      const { data: m, error } = await supabase.from('chit_members')
        .select('id, current_month, bid_status, chit_group:chit_groups(id,name,value,duration_months,monthly_installment,status,start_date,accounting_type)')
        .eq('id', membershipId)
        .eq('customer_id', memberId)
        .maybeSingle();
      if (error) throw error;
      if (!m) return null;
      const group = (m as any).chit_group;
      const payments = await ensurePaymentSchedules(membershipId, group);
      return { ...(m as any), payments };
    },
    enabled: !!membershipId && !!memberId,
  });
}

function useGroupAuctions(groupId?: string) {
  return useQuery<AuctionSettlement[]>({
    queryKey: ['chit-auctions', groupId],
    queryFn: async () => {
      if (!groupId) return [];
      const { data, error } = await supabase
        .from('auctions')
        .select('id, auction_number, installment_due, final_due_amount, scheduled_at, closes_at, status, winner_member_id, winner_prize_amount')
        .eq('chit_group_id', groupId)
        .order('auction_number', { ascending: true });
      if (error) throw error;

      return dedupeAuctionCycles((data ?? []) as AuctionSettlement[]) as AuctionSettlement[];
    },
    enabled: !!groupId,
  });
}

function useCashCollections(membershipId: string | undefined, isUnaccounted: boolean) {
  return useQuery<Record<number, CashCollectionRow>>({
    queryKey: ['cash-collections', membershipId],
    queryFn: async () => {
      if (!membershipId) return {};
      const { data, error } = await supabase
        .from('cash_collections')
        .select('id, month_number, amount, recorded_at')
        .eq('chit_member_id', membershipId);
      if (error) throw error;
      const byMonth: Record<number, CashCollectionRow> = {};
      (data ?? []).forEach((row: any) => {
        byMonth[row.month_number] = row as CashCollectionRow;
      });
      return byMonth;
    },
    enabled: !!membershipId && isUnaccounted,
    refetchInterval: isUnaccounted ? 10_000 : false,
  });
}

const addMonthsKeepDay = (date: Date, months: number) => {
  const year = date.getFullYear();
  const month = date.getMonth() + months;
  const day = date.getDate();
  const lastDay = new Date(year, month + 1, 0).getDate();
  const targetDay = Math.min(day, lastDay);
  return new Date(year, month, targetDay);
};

/** Calculate the display period based on month_number and group start_date */
function getMonthPeriod(payment: PaymentRow, groupStartDate?: string | null, locale = 'en-IN'): { from: string; to: string; monthName: string; endDate: Date } {
  // Use group start_date + month offset for accurate per-month dates
  // Fallback to payment.due_date if no group start_date available
  let startDate: Date;
  if (groupStartDate) {
    const base = new Date(groupStartDate);
    // Month 1 starts on group start_date, Month 2 = +1 month, etc.
    startDate = addMonthsKeepDay(base, payment.month_number - 1);
  } else {
    // Fallback: derive from due_date by going back one month
    const due = new Date(payment.due_date);
    startDate = addMonthsKeepDay(due, -1);
    startDate.setDate(1);
  }
  const endDate = addMonthsKeepDay(startDate, 1);
  const fmt = (d: Date) => d.toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' });
  const monthName = startDate.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
  return { from: fmt(startDate), to: fmt(endDate), monthName, endDate };
}

function MonthTimelineItem({
  p, isCurrentDue, onPay, paying, payableAmount, groupStartDate, auctionStatus, partialPaid, isUnaccountedGroup, cashCollection, isMemberWinner, winnerPrizeAmount, prizeSettlements = [], wonAuction, onShowPrizeDetails, receiptFor,
}: {
  /** The membership to fetch this month's receipts for, once something is paid. */
  receiptFor?: string;
  p: PaymentRow;
  isCurrentDue: boolean;
  onPay: (p: PaymentRow, payableAmount: number) => void;
  paying: boolean;
  payableAmount: number | null;
  groupStartDate?: string | null;
  auctionStatus?: string | null;
  partialPaid?: number;
  isUnaccountedGroup?: boolean;
  cashCollection?: CashCollectionRow;
  isMemberWinner?: boolean;
  winnerPrizeAmount?: number | null;
  prizeSettlements?: any[];
  wonAuction?: any;
  onShowPrizeDetails?: (auction: any) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = localeForLanguage(i18n.resolvedLanguage);
  const period = getMonthPeriod(p, groupStartDate, locale);
  const dueKnown = payableAmount != null;
  // For unaccounted groups, cash_collections is the source of truth (not payment_schedules.paid).
  const cashFull = dueKnown && isUnaccountedGroup && !!cashCollection && cashCollection.amount >= payableAmount;
  const cashPartial = dueKnown && isUnaccountedGroup && !!cashCollection && cashCollection.amount > 0 && cashCollection.amount < payableAmount;
  const isPaid = p.paid || cashFull;
  const today = Date.now();
  // The schedule's due date is what reminders use, so count down to the end of that day.
  const daysLeft = Math.floor((new Date(`${p.due_date}T23:59:59`).getTime() - today) / 86400000);
  const overdue = dueKnown && daysLeft < 0 && !isPaid;

  // Calculate if this is a partial payment scenario
  const cashPartialPaid = cashPartial ? (cashCollection?.amount ?? 0) : 0;
  const effectivePartialPaid = cashPartialPaid || (partialPaid || 0);
  const hasPartialPayment = dueKnown && !isPaid && effectivePartialPaid > 0;
  const remainingAmount = dueKnown
    ? (hasPartialPayment ? Math.max(0, payableAmount - effectivePartialPaid) : payableAmount)
    : 0;

  // Payable only after prior auction settlement defines the installment amount
  const auctionStarted = auctionStatus === 'live' || auctionStatus === 'completed';
  const isDue = dueKnown && (isCurrentDue || auctionStarted || overdue) && !isPaid;
  const canPay = isDue && ONLINE_PAYMENTS_ENABLED;
  const isUpcoming = !isPaid && !isDue;
  const awaitingSettlement = !dueKnown && !isPaid;

  // Label shown in the action row when auction is live but not yet settled
  const auctionLiveLabel = auctionStatus === 'live' && !isPaid;

  return (
    <View style={ts.item}>
      {/* Dot */}
      <View style={ts.lineCol}>
        <View style={[
          ts.dot,
          isMemberWinner && ts.dotWinner,
          isPaid && !isMemberWinner && ts.dotPaid,
          canPay && !isMemberWinner && ts.dotCurrent,
          isUpcoming && !isMemberWinner && ts.dotUpcoming,
        ]}>
          {isPaid && <Svg width={10} height={10} viewBox="0 0 24 24" fill="#FFF"><Path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></Svg>}
          {canPay && <View style={ts.dotInner} />}
        </View>
      </View>

      {/* Card */}
      <View style={[
        ts.card,
        isMemberWinner && ts.cardWinner,
        isPaid && !isMemberWinner && ts.cardPaid,
        canPay && !overdue && !auctionLiveLabel && !isMemberWinner && ts.cardCurrent,
        auctionLiveLabel && !isMemberWinner && ts.cardLive,
        overdue && !isMemberWinner && ts.cardOverdue,
        isUpcoming && !isMemberWinner && ts.cardUpcoming,
      ]}>
        {/* Month name + amount */}
        <View style={ts.cardTop}>
          <View style={{ flex: 1 }}>
            <Text style={[ts.monthName, isUpcoming && { color: '#94A3B8' }, overdue && { color: '#B91C1C' }]}>
              {period.monthName}
            </Text>
            <Text style={[ts.monthNumber, isUpcoming && { color: '#CBD5E1' }]}>
              {t('chitDetail.monthPeriod', { month: p.month_number, from: period.from, to: period.to })}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 4 }}>
            <Text style={[
              ts.amount,
              isPaid && { color: Colors.secondary },
              canPay && { color: overdue ? '#EF4444' : Colors.primary, fontSize: 20 },
              auctionLiveLabel && { color: '#F59E0B', fontSize: 20 },
              isUpcoming && { color: '#94A3B8' },
              awaitingSettlement && { color: '#94A3B8', fontSize: 16 },
            ]}>
              {awaitingSettlement
                ? '—'
                : hasPartialPayment
                  ? formatPaise(remainingAmount)
                  : formatPaise(payableAmount!)}
            </Text>
            {overdue && <View style={ts.overdueBadge}><Text style={ts.overdueText}>{t('common.overdue')}</Text></View>}
            {auctionLiveLabel && (
              <View style={ts.liveBadge}><Text style={ts.liveText}>{t('auctions.liveAuction')}</Text></View>
            )}
            {isCurrentDue && !overdue && !auctionLiveLabel && daysLeft >= 0 && (
              <View style={ts.dueBadge}><Text style={ts.dueText}>{t('chitDetail.dueInDays', { days: daysLeft })}</Text></View>
            )}
            {isMemberWinner && (
              <View style={ts.winnerBadge}>
                <Text style={ts.winnerBadgeText}>{t('common.winner')}</Text>
              </View>
            )}
          </View>
        </View>

        {hasPartialPayment && (
          <View style={ts.partialBadge}>
            <Text style={ts.partialText}>
              {t('chitDetail.paidRemaining', { paid: formatPaise(effectivePartialPaid), remaining: formatPaise(remainingAmount) })}
            </Text>
          </View>
        )}

        {isMemberWinner && winnerPrizeAmount != null && winnerPrizeAmount > 0 && (
          <View style={ts.prizeInfoContainer}>
            <Text style={ts.winnerPrizeText}>
              {t('chitDetail.prize', { amount: formatPaise(winnerPrizeAmount) })}
              {(prizeSettlements || []).length > 0 && (() => {
                const received = (prizeSettlements || []).reduce((s, p) => s + (p.amount || 0), 0);
                const pending = Math.max(0, winnerPrizeAmount - received);
                return pending > 0 
                  ? t('chitDetail.receivedPending', { received: formatPaise(received), pending: formatPaise(pending) })
                  : t('chitDetail.fullySettled');
              })()}
            </Text>
            {(prizeSettlements || []).length > 0 && wonAuction && onShowPrizeDetails && (
              <TouchableOpacity
                onPress={() => onShowPrizeDetails(wonAuction)}
                style={ts.detailsButton}
                activeOpacity={0.7}
              >
                <Text style={ts.detailsButtonText}>{t('common.details')}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Divider */}
        <View style={ts.innerDivider} />

        {/* Action */}
        {!!receiptFor && <ReportExport membershipId={receiptFor} cycle={p.month_number} />}
        {isPaid ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Svg width={16} height={16} viewBox="0 0 24 24" fill={Colors.secondary}>
              <Path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10 10-4.5 10-10S17.5 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
            </Svg>
            <Text style={ts.statusPaid}>
              {isUnaccountedGroup && cashCollection
                ? t('chitDetail.paidCashDetails', { date: new Date(cashCollection.recorded_at).toLocaleDateString(locale, { day: 'numeric', month: 'short' }), amount: formatPaise(cashCollection.amount) })
                : isUnaccountedGroup
                  ? t('chitDetail.paidCash')
                  : t('common.paid')}
            </Text>
            {(p.dividend_amount ?? 0) > 0 && (
              <View style={ts.dividendBadge}>
                <Text style={ts.dividendText}>{t('chitDetail.dividend', { amount: formatPaise(p.dividend_amount!) })}</Text>
              </View>
            )}
          </View>
        ) : isUnaccountedGroup && cashPartial && cashCollection ? (
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Svg width={16} height={16} viewBox="0 0 24 24" fill="#F59E0B">
                <Path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10 10-4.5 10-10S17.5 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
              </Svg>
              <Text style={[ts.statusPaid, { color: '#D97706' }]}>
                {t('chitDetail.partialCash', { date: new Date(cashCollection.recorded_at).toLocaleDateString(locale, { day: 'numeric', month: 'short' }), amount: formatPaise(cashCollection.amount) })}
              </Text>
            </View>
            <View style={ts.remainingCashBadge}>
              <Text style={ts.remainingCashText}>
                {t('chitDetail.cashBalance', { amount: formatPaise(remainingAmount) })}
              </Text>
            </View>
          </View>
        ) : awaitingSettlement ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Svg width={14} height={14} viewBox="0 0 24 24" fill="#94A3B8">
              <Path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7z" />
            </Svg>
            <Text style={ts.statusScheduled}>
              {t('chitDetail.payableAfterAuction', { month: p.month_number })}
            </Text>
          </View>
        ) : isUnaccountedGroup ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Svg width={14} height={14} viewBox="0 0 24 24" fill={Colors.primary}>
              <Path d="M11.8 10.9c-2.27-.59-3-1.2-3-2.15 0-1.09 1.01-1.85 2.7-1.85 1.78 0 2.44.85 2.5 2.1h2.21c-.07-1.72-1.12-3.3-3.21-3.81V3h-3v2.16c-1.94.42-3.5 1.68-3.5 3.61 0 2.31 1.91 3.46 4.7 4.13 2.5.6 3 1.48 3 2.41 0 .69-.49 1.79-2.7 1.79-2.06 0-2.87-.92-2.98-2.1h-2.2c.12 2.19 1.76 3.42 3.68 3.83V21h3v-2.15c1.95-.37 3.5-1.5 3.5-3.55 0-2.84-2.43-3.81-4.7-4.4z" />
            </Svg>
            <Text style={ts.statusScheduled}>
              {hasPartialPayment
                ? t('chitDetail.cashDue', { amount: formatPaise(remainingAmount) })
                : t('chitDetail.cashStaffRecord')}
            </Text>
          </View>
        ) : isDue && !ONLINE_PAYMENTS_ENABLED ? (
          <Text style={ts.statusScheduled}>{t('chitDetail.payThroughStaff')}</Text>
        ) : canPay ? (
          <TouchableOpacity
            style={[
              ts.payBtn,
              auctionLiveLabel && ts.payBtnLive,
              overdue && ts.payBtnOverdue,
              paying && { opacity: 0.6 },
            ]}
            onPress={() => onPay(p, remainingAmount)}
            disabled={paying}
            activeOpacity={0.85}
          >
            {paying ? <ActivityIndicator color="#FFF" size="small" /> : (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, justifyContent: 'center' }}>
                <Svg width={18} height={18} viewBox="0 0 24 24" fill="#FFF">
                  <Path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z" />
                </Svg>
                <Text style={ts.payBtnText}>
                  {hasPartialPayment ? t('chitDetail.payRemaining') : overdue ? t('chitDetail.payOverdue') : t('common.payNow')}
                </Text>
                <View style={ts.payBtnAmtBadge}>
                  <Text style={ts.payBtnAmt}>{formatPaise(hasPartialPayment ? remainingAmount : payableAmount)}</Text>
                </View>
              </View>
            )}
          </TouchableOpacity>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Svg width={14} height={14} viewBox="0 0 24 24" fill="#94A3B8">
              <Path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7z" />
            </Svg>
            <Text style={ts.statusScheduled}>{t('chitDetail.scheduledNotDue')}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

export default function ChitDetailScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const handleBack = useParentBack('/(tabs)/chits');
  const { id } = useLocalSearchParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { memberId, memberProfile } = useMemberSession();
  const { data, isLoading, error: detailError, isRefetching: detailRefreshing, refetch: refetchDetail } = useChitDetail(id ?? '', memberId);
  const { data: auctions = [], error: auctionsError, isRefetching: auctionsRefreshing, refetch: refetchAuctions } = useGroupAuctions(data?.chit_group?.id);
  const isUnaccounted = data?.chit_group?.accounting_type === 'unaccounted';
  const { data: cashByMonth = {}, error: cashError, isRefetching: cashRefreshing, refetch: refetchCash } = useCashCollections(id, isUnaccounted);

  // Load prize settlements (the actual money paid out to this member as auction winner, supporting partials)
  // This powers the "Received X · Pending Y" / "Fully settled" text for the winning month.
  const [prizeSettlements, setPrizeSettlements] = useState<any[]>([]);

  // For member-side prize payout details modal (equivalent to admin "DETAILS" button)
  const [showPrizeDetailsModal, setShowPrizeDetailsModal] = useState(false);
  const [selectedPrizeAuctionForDetails, setSelectedPrizeAuctionForDetails] = useState<any>(null);

  const onShowPrizeDetails = (auction: any) => {
    setSelectedPrizeAuctionForDetails(auction);
    setShowPrizeDetailsModal(true);
  };
  useEffect(() => {
    const mid = data?.id;
    if (!mid) {
      setPrizeSettlements([]);
      return;
    }
    const load = async () => {
      const { data: ps, error } = await supabase
        .from('auction_prize_settlements')
        .select('*')
        .eq('chit_member_id', mid)
        .order('recorded_at', { ascending: false });
      if (!error) setPrizeSettlements(ps || []);
    };
    load();

    const ch = supabase
      .channel(`prize-settlements-${mid}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'auction_prize_settlements',
        filter: `chit_member_id=eq.${mid}`,
      }, load)
      .subscribe();

    return () => { supabase.removeChannel(ch); };
  }, [data?.id]);

  const [payingId, setPayingId] = useState<string | null>(null);

  useEffect(() => {
    if (!memberId || !data?.chit_group?.id) return;
    const invalidate = () => {
      queryClient.invalidateQueries({ queryKey: ['chit-detail', id, memberId] });
      queryClient.invalidateQueries({ queryKey: ['chit-auctions', data.chit_group.id] });
    };

    const channel = supabase
      .channel('member-chit-detail-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payment_schedules' }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chit_members', filter: `id=eq.${id}` }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'auctions' }, invalidate)
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [data?.chit_group?.id, id, memberId, queryClient]);
  const [paySheetVisible, setPaySheetVisible] = useState(false);
  const [selectedPayment, setSelectedPayment] = useState<PaymentRow | null>(null);
  const [selectedPayable, setSelectedPayable] = useState(0);
  const [payMode, setPayMode] = useState<'full' | 'partial'>('full');
  const [partialAmount, setPartialAmount] = useState('');

  // ── Real-time subscription ───────────────────────────────────
  useEffect(() => {
    if (!id) return;
    const invalidate = () => {
      queryClient.invalidateQueries({ queryKey: ['chit-detail', id, memberId] });
      queryClient.invalidateQueries({ queryKey: ['active-chits', memberId] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-stats', memberId] });
      queryClient.invalidateQueries({ queryKey: ['cash-collections', id] });
    };
    const channel = supabase
      .channel(`chit-detail-${id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chit_members', filter: `id=eq.${id}` }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payment_schedules', filter: `chit_member_id=eq.${id}` }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chit_member_transactions', filter: `chit_member_id=eq.${id}` }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_collections', filter: `chit_member_id=eq.${id}` }, invalidate)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [id, memberId, queryClient]);

  const refreshAll = () => Promise.all([refetchDetail(), refetchAuctions(), refetchCash()]);

  const refreshAfterPayment = () => {
    queryClient.invalidateQueries({ queryKey: ['chit-detail', id, memberId] });
    queryClient.invalidateQueries({ queryKey: ['active-chits', memberId] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-stats', memberId] });
    queryClient.invalidateQueries({ queryKey: ['member-group-history', memberId] });
    queryClient.invalidateQueries({ queryKey: ['group-history', id, memberId] });
  };

  // ── Razorpay Payment ─────────────────────────────────────────
  // Payment state is written ONLY by the backend after Razorpay verification
  // (see Backend/src/payments/payments.ts). The client refreshes its cached
  // views once the server confirms the recorded payment.
  type PaymentResult = {
    verified?: boolean; paymentReference?: string; fullyPaid?: boolean; remaining?: number;
    appliedAmount?: number; pending?: boolean; nothingToRecover?: boolean; error?: string;
  };

  const showPaymentRecorded = (payment: PaymentRow, result: PaymentResult) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    refreshAfterPayment();
    const buttons = result.paymentReference ? [
      { text: t('common.ok'), style: 'cancel' as const },
      { text: t('reports.download'), onPress: () => { void downloadReport({ membershipId: id }, 'receipt', undefined, result.paymentReference); } },
    ] : undefined;
    if (result.fullyPaid) {
      Alert.alert(t('chitDetail.paymentSuccessful'), t('chitDetail.monthFullyPaid', { month: payment.month_number }), buttons);
    } else {
      Alert.alert(t('chitDetail.partialRecorded'), t('chitDetail.partialRecordedMessage', {
        amount: formatPaise(result.appliedAmount ?? 0), remaining: formatPaise(result.remaining ?? 0),
      }), buttons);
    }
  };

  // Money may have left the customer's account but we could not confirm it.
  // Never call that "failed": they would pay again.
  const showPaymentUnconfirmed = (payment: PaymentRow, message?: string) => {
    refreshAfterPayment();
    Alert.alert(t('chitDetail.confirmingTitle'), message || t('chitDetail.confirmingHelp'), [
      { text: t('common.ok'), style: 'cancel' },
      { text: t('chitDetail.checkStatus'), onPress: () => { void checkPaymentStatus(payment); } },
    ]);
  };

  const checkPaymentStatus = async (payment: PaymentRow) => {
    setPayingId(payment.id);
    try {
      const result = await apiPostAuthed<PaymentResult>('/api/payments/razorpay/recover', { paymentScheduleId: payment.id });
      if (result.verified) showPaymentRecorded(payment, result);
      else if (result.pending) showPaymentUnconfirmed(payment, result.error);
      else {
        refreshAfterPayment();
        Alert.alert(
          result.fullyPaid ? t('chitDetail.paymentSuccessful') : t('chitDetail.noPaymentFound'),
          result.fullyPaid
            ? t('chitDetail.monthFullyPaid', { month: payment.month_number })
            : t('chitDetail.noPaymentFoundHelp', { remaining: formatPaise(result.remaining ?? 0) }),
        );
      }
    } catch (error: any) {
      showPaymentProblem(payment, error);
    } finally {
      setPayingId(null);
    }
  };

  const showPaymentProblem = (payment: PaymentRow, error: any) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    if (error instanceof ApiError && error.data?.reconciliationRequired) {
      Alert.alert(t('chitDetail.confirmingTitle'), error.message, [
        { text: t('common.ok'), style: 'cancel' },
        { text: t('login.contactSupport'), onPress: () => { openSupport().catch(() => Alert.alert(t('login.contactSupport'), t('errors.supportUnavailable'))); } },
      ]);
      return;
    }
    showPaymentUnconfirmed(payment, error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : undefined);
  };

  const handlePayment = async (payment: PaymentRow, amountInPaise: number) => {
    if (payingId) return; // ignore double taps
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    // Only present in a real build: not in Expo Go or on the web.
    let RazorpayCheckout: any = null;
    if (NativeModules.RNRazorpayCheckout) {
      try {
        RazorpayCheckout = require('react-native-razorpay').default;
      } catch (e) { console.warn('Razorpay is not available:', e); }
    }
    if (!RazorpayCheckout?.open) {
      Alert.alert(t('chitDetail.paymentUnavailable'), t('chitDetail.paymentUnavailableHelp'));
      return;
    }

    setPayingId(payment.id);
    try {
      // 1. The server works out the real balance and ties the order to this
      // instalment. It also notices if an earlier attempt already went through.
      let order: { id: string; keyId: string; amount: number; alreadyPaid?: boolean } & PaymentResult;
      try {
        order = await apiPostAuthed('/api/payments/razorpay/order', { paymentScheduleId: payment.id, amount: amountInPaise });
      } catch (error: any) {
        if (error instanceof ApiError && error.data?.reconciliationRequired) showPaymentProblem(payment, error);
        else Alert.alert(t('chitDetail.orderFailed'), error?.message || t('common.tryAgain'));
        return;
      }
      if (order.alreadyPaid) {
        showPaymentRecorded(payment, order);
        return;
      }
      if (order.pending) {
        showPaymentUnconfirmed(payment, order.error);
        return;
      }
      if (!order.id || !order.keyId || !Number.isSafeInteger(Number(order.amount)) || Number(order.amount) <= 0) {
        Alert.alert(t('chitDetail.orderFailed'), t('common.tryAgain'));
        return;
      }

      // 2. Checkout.
      let receipt: { razorpay_order_id?: string; razorpay_payment_id?: string; razorpay_signature?: string };
      try {
        receipt = await RazorpayCheckout.open({
          description: `${data?.chit_group?.name ?? 'Chit'} - Month ${payment.month_number}`,
          currency: 'INR',
          key: order.keyId,
          order_id: order.id,
          amount: Number(order.amount),
          name: 'VSYK Chits',
          prefill: {
            ...(memberProfile?.email ? { email: memberProfile.email } : {}),
            contact: memberProfile?.phone ?? '',
            name: memberProfile?.full_name ?? '',
          },
          theme: { color: '#0B1C30' },
        });
      } catch (checkoutError) {
        // Closed, declined or lost signal. UPI money can still have moved, so
        // ask the server before telling the customer anything.
        console.warn('Checkout ended without a receipt:', (checkoutError as any)?.code);
        try {
          const result = await apiPostAuthed<PaymentResult>('/api/payments/razorpay/recover', { paymentScheduleId: payment.id });
          if (result.verified) showPaymentRecorded(payment, result);
          else if (result.pending) showPaymentUnconfirmed(payment, result.error);
          else Alert.alert(t('chitDetail.notCompleted'), t('chitDetail.notCompletedHelp'));
        } catch (recoverError: any) {
          showPaymentProblem(payment, recoverError);
        }
        return;
      }

      // 3. The backend verifies the signature, re-reads the payment from
      // Razorpay and records it. It is the ONLY writer of payment state.
      try {
        const result = await apiPostAuthed<PaymentResult>('/api/payments/razorpay/verify', {
          orderId: receipt.razorpay_order_id,
          paymentId: receipt.razorpay_payment_id,
          signature: receipt.razorpay_signature,
        });
        if (result.verified) showPaymentRecorded(payment, result);
        else showPaymentUnconfirmed(payment, result.error);
      } catch (error: any) {
        showPaymentProblem(payment, error);
      }
    } finally {
      setPayingId(null);
    }
  };

  /** @param balance what is still owed for the month, after part payments */
  const openPaySheet = (payment: PaymentRow, balance: number) => {
    setSelectedPayment(payment);
    setSelectedPayable(balance);
    setPayMode('full');
    setPartialAmount('');
    setPaySheetVisible(true);
  };

  const submitPay = async () => {
    if (!selectedPayment) return;
    let payAmount = selectedPayable;

    if (payMode === 'partial') {
      payAmount = Math.round(Number(partialAmount) * 100);
      if (!Number.isSafeInteger(payAmount) || payAmount < 100 || payAmount > selectedPayable) {
        Alert.alert(t('errors.invalidAmount'), t('chitDetail.invalidPartial', { amount: formatPaise(selectedPayable) }));
        return;
      }
    }

    setPaySheetVisible(false);
    await handlePayment(selectedPayment, payAmount);
  };

  if (isLoading) {
    return (
      <SafeAreaView style={s.safe}>
        <ActivityIndicator style={{ flex: 1 }} color={Colors.primary} size="large" />
      </SafeAreaView>
    );
  }
  const loadError = detailError || auctionsError || cashError;
  if (!data || loadError) {
    return (
      <SafeAreaView style={s.safe} edges={['top']}>
        <View style={s.appBar}>
          <TouchableOpacity onPress={handleBack} style={s.backBtn} accessibilityRole="button" accessibilityLabel={t('common.backToChits')}>
            <Svg width={24} height={24} viewBox="0 0 24 24" fill={Colors.primary}>
              <Path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" />
            </Svg>
          </TouchableOpacity>
          <Text style={s.appBarTitle}>{t('chitDetail.title')}</Text>
          <View style={{ width: 40 }} />
        </View>
        {loadError
          ? <ErrorState onRetry={() => { void refreshAll(); }} retrying={detailRefreshing || auctionsRefreshing || cashRefreshing} />
          : (
            <Text style={{ textAlign: 'center', marginTop: 80, color: '#64748B', fontFamily: 'Inter_400Regular' }}>
              {t('chitDetail.notFound')}
            </Text>
          )}
      </SafeAreaView>
    );
  }

  const group = data.chit_group;
  const payments: PaymentRow[] = data.payments;
  const currentMonth: number = data.current_month;

  const settlementByMonth = new Map<number, AuctionSettlement>();
  auctions.forEach(a => {
    if (a.auction_number) settlementByMonth.set(a.auction_number, a);
  });

  // An amount is payable once the month's auction is settled (month 1 is
  // payable from the start). The figure itself is this member's own schedule:
  // the server charges exactly that, and it already allows for half tickets.
  const getPayable = (p: PaymentRow): number | null => {
    const known = getCycleDueAmount(p.month_number, group.monthly_installment, Array.from(settlementByMonth.values())) != null;
    if (!known) return null;
    return isUnaccounted ? roundCashPaise(Number(p.amount)) : Number(p.amount);
  };
  const paidSoFar = (p: PaymentRow) => (isUnaccounted
    ? cashByMonth[p.month_number]?.amount ?? 0
    : Number(p.paid_amount ?? (p.paid ? p.amount : 0)));

  // First unpaid month — for unaccounted, a month is covered when cash paid >= payable amount.
  const isCovered = (p: PaymentRow) => {
    if (p.paid) return true;
    const payable = getPayable(p);
    if (payable == null) return false;
    if (isUnaccounted) {
      const cc = cashByMonth[p.month_number];
      if (cc && cc.amount >= payable) return true;
    }
    return false;
  };
  const firstUnpaid = payments.find(p => !isCovered(p));

  const totalPaid = payments.reduce((sum, p) => sum + paidSoFar(p), 0);
  const totalDue = payments.reduce((sum, p) => {
    const payable = getPayable(p);
    return payable == null || isCovered(p) ? sum : sum + Math.max(0, payable - paidSoFar(p));
  }, 0);

  const paidCount = payments.filter(isCovered).length;

  // isCurrentDue: true only for the very first unpaid month (used for the overdue/due-date badge logic)
  const isCurrentDue = (p: PaymentRow) =>
    firstUnpaid?.id === p.id;

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      {/* App Bar */}
      <View style={s.appBar}>
        <TouchableOpacity onPress={() => { Haptics.selectionAsync(); handleBack(); }} style={s.backBtn} accessibilityRole="button" accessibilityLabel={t('common.backToChits')}>
          <Svg width={24} height={24} viewBox="0 0 24 24" fill={Colors.primary}>
            <Path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" />
          </Svg>
        </TouchableOpacity>
        <Text style={s.appBarTitle} numberOfLines={1}>{group.name}</Text>
        <ReportExport membershipId={id} style={s.backBtn}>
          <Svg width={22} height={22} viewBox="0 0 24 24" fill={Colors.primary}>
            <Path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" />
          </Svg>
        </ReportExport>
      </View>

      <ScrollView
        contentContainerStyle={s.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={detailRefreshing || auctionsRefreshing || cashRefreshing}
            onRefresh={() => { void refreshAll(); }}
            tintColor={Colors.primary}
          />
        }
      >

        {/* Hero Stats */}
        <View style={s.heroCard}>
          <View style={s.heroTop}>
            <View>
              <Text style={s.heroLabel}>{t('chitDetail.chitValue')}</Text>
              <Text style={s.heroValue}>{formatPaise(group.value)}</Text>
            </View>
            <View style={[s.statusPill, group.status === 'active' && { backgroundColor: '#DCFCE7' }]}>
              <Text style={[s.statusPillText, group.status === 'active' && { color: '#16A34A' }]}>
                {t(`common.${group.status}`, { defaultValue: group.status })}
              </Text>
            </View>
          </View>
          <View style={s.heroStats}>
            <View style={s.heroStat}>
              <Text style={s.heroStatLabel}>{t('chitDetail.monthlyDue')}</Text>
              <Text style={s.heroStatVal}>{formatPaise(group.monthly_installment)}</Text>
            </View>
            <View style={s.heroStatDivider} />
            <View style={s.heroStat}>
              <Text style={s.heroStatLabel}>{t('chitDetail.duration')}</Text>
              <Text style={s.heroStatVal}>{t('common.monthCount', { count: group.duration_months })}</Text>
            </View>
            <View style={s.heroStatDivider} />
            <View style={s.heroStat}>
              <Text style={s.heroStatLabel}>{t('common.progress')}</Text>
              <Text style={s.heroStatVal}>{paidCount}/{group.duration_months}</Text>
            </View>
          </View>
          {/* Progress bar */}
          <View style={s.progressTrack}>
            <View style={[s.progressFill, { width: `${Math.min((paidCount / group.duration_months) * 100, 100)}%` as any }]} />
          </View>
        </View>

        {/* Summary Cards */}
        <View style={s.summaryRow}>
          <View style={[s.summaryCard, { borderLeftColor: Colors.secondary }]}>
            <Text style={s.summaryLabel}>{t('common.totalPaid')}</Text>
            <Text style={[s.summaryVal, { color: Colors.secondary }]}>{formatPaise(totalPaid)}</Text>
          </View>
          <View style={[s.summaryCard, { borderLeftColor: '#EF4444' }]}>
            <Text style={s.summaryLabel}>{t('common.remaining')}</Text>
            <Text style={[s.summaryVal, { color: '#EF4444' }]}>{formatPaise(totalDue)}</Text>
          </View>
        </View>

        {/* Timeline Header */}
        <View style={s.sectionHeader}>
          <Text style={s.sectionTitle}>{t('chitDetail.paymentTimeline')}</Text>
          <Text style={s.sectionSub}>{t('chitDetail.installmentCount', { count: payments.length })}</Text>
        </View>

        {/* Timeline */}
        <View style={ts.container}>
          {payments.length === 0 ? (
            <Text style={{ color: '#94A3B8', textAlign: 'center', padding: 24, fontFamily: 'Inter_400Regular' }}>
              {t('chitDetail.noSchedule')}
            </Text>
          ) : (
            payments.map((p, idx) => {
              const auction = settlementByMonth.get(p.month_number);
              const partialPaid = isUnaccounted ? 0 : paidSoFar(p);
              const cashCollection = cashByMonth[p.month_number];
              const membershipId = data?.id ?? null;
              const memberWonThisMonth = isMemberAuctionWinner(auction, membershipId);
              return (
                <View key={p.id}>
                  <MonthTimelineItem
                    p={p}
                    isCurrentDue={isCurrentDue(p)}
                    onPay={openPaySheet}
                    paying={payingId === p.id}
                    payableAmount={getPayable(p)}
                    groupStartDate={group?.start_date ?? null}
                    auctionStatus={auction?.status ?? null}
                    partialPaid={partialPaid}
                    isUnaccountedGroup={isUnaccounted}
                    cashCollection={cashCollection}
                    isMemberWinner={memberWonThisMonth}
                    winnerPrizeAmount={memberWonThisMonth ? (auction?.winner_prize_amount ?? null) : null}
                    prizeSettlements={prizeSettlements}
                    wonAuction={memberWonThisMonth ? auction : undefined}
                    onShowPrizeDetails={memberWonThisMonth ? onShowPrizeDetails : undefined}
                    receiptFor={partialPaid > 0 || cashCollection ? id : undefined}
                  />
                  {idx < payments.length - 1 && <View style={ts.connector} />}
                </View>
              );
            })
          )}
        </View>

        <View style={{ height: 40 }} />
      </ScrollView>

      <Modal visible={paySheetVisible} transparent animationType="fade" onRequestClose={() => setPaySheetVisible(false)}>
        <KeyboardAvoidingView
          behavior="padding"
          style={s.payOverlay}
        >
          <ScrollView
            contentContainerStyle={{ justifyContent: 'flex-end', flexGrow: 1 }}
            keyboardShouldPersistTaps="handled"
          >
            <View style={s.paySheet}>
              <Text style={s.payTitle}>{t('chitDetail.payInstallment')}</Text>
              <Text style={s.paySub}>
                {t('common.monthNumber', { month: selectedPayment?.month_number ?? '-' })}
                {selectedPayment && paidSoFar(selectedPayment) > 0 ? (
                  <Text style={{ color: '#B45309' }}>{t('chitDetail.alreadyPaid', { amount: formatPaise(paidSoFar(selectedPayment)) })}</Text>
                ) : null}
              </Text>
              <Text style={[s.paySub, { marginTop: -8 }]}>
                {t('chitDetail.dueAmount', { amount: formatPaise(selectedPayable) })}
              </Text>

              <View style={s.payModeRow}>
                <TouchableOpacity
                  style={[s.payModeBtn, payMode === 'full' && s.payModeBtnActive]}
                  onPress={() => setPayMode('full')}
                >
                  <Text style={s.payModeText}>{t('chitDetail.payFull')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.payModeBtn, payMode === 'partial' && s.payModeBtnActive]}
                  onPress={() => setPayMode('partial')}
                >
                  <Text style={s.payModeText}>{t('chitDetail.payPartial')}</Text>
                </TouchableOpacity>
              </View>

              {payMode === 'partial' && (
                <View style={{ gap: 8 }}>
                  <TextInput
                    style={s.payInput}
                    placeholder={t('chitDetail.amountPlaceholder')}
                    keyboardType="decimal-pad"
                    accessibilityLabel={t('chitDetail.amountPlaceholder')}
                    value={partialAmount}
                    onChangeText={setPartialAmount}
                  />
                  <Text style={s.payHint}>
                    {t('chitDetail.maximumAmount', { amount: formatPaise(selectedPayable) })}
                  </Text>
                </View>
              )}

              <View style={s.payActions}>
                <TouchableOpacity style={s.payCancelBtn} onPress={() => setPaySheetVisible(false)}>
                  <Text style={s.payCancelText}>{t('common.cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.payConfirmBtn} onPress={submitPay}>
                  <Text style={s.payConfirmText}>{t('common.payNow')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      {/* Member-side Prize Payout Details (opened via small "Details" button on winning month) */}
      <MemberPrizePayoutDetailsModal
        visible={showPrizeDetailsModal}
        onClose={() => {
          setShowPrizeDetailsModal(false);
          setSelectedPrizeAuctionForDetails(null);
        }}
        auction={selectedPrizeAuctionForDetails}
        prizeSettlements={prizeSettlements}
        group={group}
      />
    </SafeAreaView>
  );
}

// ── Timeline Styles ───────────────────────────────────────────
const ts = StyleSheet.create({
  container: { paddingHorizontal: 4 },
  item: { flexDirection: 'row', gap: 12 },
  lineCol: { width: 28, alignItems: 'center', paddingTop: 8 },
  connector: { width: 2, height: 14, backgroundColor: '#E2E8F0', marginLeft: 13 },
  dot: {
    width: 28, height: 28, borderRadius: 14,
    backgroundColor: '#F1F5F9', borderWidth: 2, borderColor: '#E2E8F0',
    alignItems: 'center', justifyContent: 'center',
  },
  dotPaid: { backgroundColor: Colors.secondary, borderColor: Colors.secondary },
  dotCurrent: { backgroundColor: '#FFF', borderColor: Colors.primary, borderWidth: 2.5 },
  dotUpcoming: { backgroundColor: '#F8FAFC', borderColor: '#CBD5E1' },
  dotWinner: { backgroundColor: WINNER_HIGHLIGHT.badgeBg, borderColor: WINNER_HIGHLIGHT.borderStrong, borderWidth: 2.5 },
  dotInner: { width: 10, height: 10, borderRadius: 5, backgroundColor: Colors.primary },

  card: {
    flex: 1, backgroundColor: '#FFF', borderRadius: 18,
    padding: 16, marginBottom: 0, borderWidth: 1, borderColor: '#F1F5F9',
    ...Shadows.subtle,
  },
  cardPaid: { backgroundColor: '#F0FDF4', borderColor: '#BBF7D0' },
  cardCurrent: { borderColor: Colors.primary, borderWidth: 1.5 },
  cardOverdue: { borderColor: '#FECACA', backgroundColor: '#FFF5F5', borderWidth: 1.5 },
  cardUpcoming: { backgroundColor: 'rgba(255,255,255,0.55)', borderStyle: 'dashed' },
  cardLive: { borderColor: '#F59E0B', borderWidth: 1.5, backgroundColor: '#FFFBEB' },
  cardWinner: {
    borderColor: WINNER_HIGHLIGHT.borderStrong,
    borderWidth: 2,
    backgroundColor: WINNER_HIGHLIGHT.bg,
  },

  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  monthName: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 16, color: '#0B1C30' },
  monthNumber: { fontFamily: 'Inter_400Regular', fontSize: 11, color: '#6B7280', marginTop: 3 },
  amount: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 16, color: Colors.primary, textAlign: 'right' },

  innerDivider: { height: 1, backgroundColor: '#F1F5F9', marginVertical: 12 },

  statusPaid: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#16A34A' },
  statusScheduled: { fontFamily: 'Inter_400Regular', fontSize: 12, color: '#94A3B8' },

  // Full-width pay button — hard to miss
  payBtn: {
    width: '100%', paddingVertical: 14, paddingHorizontal: 14, borderRadius: 14,
    backgroundColor: Colors.primary, alignItems: 'center',
    shadowColor: Colors.primary, shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3, shadowRadius: 10, elevation: 6,
  },
  payBtnOverdue: { backgroundColor: '#EF4444', shadowColor: '#EF4444' },
  payBtnLive: { backgroundColor: '#D97706', shadowColor: '#D97706' },
  payBtnDisabled: { backgroundColor: '#CBD5E1', shadowColor: '#CBD5E1' },
  payBtnText: { flexShrink: 1, fontFamily: 'Inter_700Bold', fontSize: 14, color: '#FFF' },
  payBtnAmtBadge: {
    backgroundColor: 'rgba(255,255,255,0.25)', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 20,
  },
  payBtnAmt: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 13, color: '#FFF' },

  overdueBadge: { backgroundColor: '#FEE2E2', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
  overdueText: { fontFamily: 'Inter_700Bold', fontSize: 9, color: '#B91C1C', letterSpacing: 0.5 },
  liveBadge: { backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
  liveText: { fontFamily: 'Inter_700Bold', fontSize: 9, color: '#D97706', letterSpacing: 0.5 },
  dueBadge: { backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
  dueText: { fontFamily: 'Inter_700Bold', fontSize: 9, color: '#92400E', letterSpacing: 0.5 },
  dividendBadge: { backgroundColor: '#DBEAFE', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  dividendText: { fontFamily: 'Inter_500Medium', fontSize: 11, color: '#1E40AF' },
  partialBadge: { backgroundColor: '#FEF3C7', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, marginTop: 10, alignSelf: 'flex-start' },
  partialText: { fontFamily: 'Inter_600SemiBold', fontSize: 12, color: '#92400E' },
  winnerBadge: {
    backgroundColor: WINNER_HIGHLIGHT.badgeBg,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: WINNER_HIGHLIGHT.border,
  },
  winnerBadgeText: {
    fontFamily: 'Inter_700Bold',
    fontSize: 9,
    color: WINNER_HIGHLIGHT.badgeText,
    letterSpacing: 0.6,
  },
  winnerPrizeText: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 11,
    color: WINNER_HIGHLIGHT.text,
    flex: 1,
  },
  prizeInfoContainer: {
    marginTop: 4,
    marginBottom: 4,
  },
  detailsButton: {
    alignSelf: 'flex-start',
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#E0F2FE',
    borderWidth: 1,
    borderColor: '#0EA5E9',
  },
  detailsButtonText: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 10,
    color: '#0369A1',
  },
  remainingCashBadge: { backgroundColor: '#FEF3C7', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#FDE68A' },
  remainingCashText: { fontFamily: 'Inter_600SemiBold', fontSize: 12, color: '#92400E' },
});

// ── Screen Styles ─────────────────────────────────────────────
const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F8FAFC' },
  appBar: {
    height: 64, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', paddingHorizontal: 16,
    backgroundColor: 'rgba(255,255,255,0.95)', borderBottomWidth: 1,
    borderBottomColor: 'rgba(226,232,240,0.6)', ...Shadows.subtle,
  },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  appBarTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 18, color: '#0B1C30', flex: 1, textAlign: 'center' },

  scroll: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 40, gap: 16 },

  heroCard: {
    backgroundColor: Colors.primary, borderRadius: 24, padding: 20, gap: 16,
    shadowColor: Colors.primary, shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25, shadowRadius: 16, elevation: 10,
  },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  heroLabel: { fontFamily: 'Inter_600SemiBold', fontSize: 10, color: 'rgba(255,255,255,0.6)', letterSpacing: 1 },
  heroValue: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 32, color: '#FFF', letterSpacing: -1, marginTop: 4 },
  statusPill: { backgroundColor: 'rgba(255,255,255,0.15)', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20 },
  statusPillText: { fontFamily: 'Inter_700Bold', fontSize: 10, color: '#FFF', letterSpacing: 1 },

  heroStats: { flexDirection: 'row', justifyContent: 'space-between' },
  heroStat: { flex: 1, alignItems: 'center', gap: 4 },
  heroStatLabel: { fontFamily: 'Inter_600SemiBold', fontSize: 9, color: 'rgba(255,255,255,0.55)', letterSpacing: 0.8 },
  heroStatVal: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 16, color: '#FFF' },
  heroStatDivider: { width: 1, backgroundColor: 'rgba(255,255,255,0.15)' },

  progressTrack: { height: 4, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 100, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: Colors.secondary, borderRadius: 100 },

  summaryRow: { flexDirection: 'row', gap: 12 },
  summaryCard: {
    flex: 1, backgroundColor: '#FFF', borderRadius: 16, padding: 16,
    borderWidth: 1, borderColor: '#F1F5F9', borderLeftWidth: 3, gap: 6, ...Shadows.subtle,
  },
  summaryLabel: { fontFamily: 'Inter_600SemiBold', fontSize: 9, color: '#94A3B8', letterSpacing: 0.8, textTransform: 'uppercase' },
  summaryVal: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 20, letterSpacing: -0.5 },

  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 18, color: '#0B1C30' },
  sectionSub: { fontFamily: 'Inter_500Medium', fontSize: 12, color: '#94A3B8' },
  payOverlay: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.45)', justifyContent: 'flex-end' },
  paySheet: {
    backgroundColor: '#FFFFFF',
    padding: 20,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    gap: 16,
  },
  payTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 18, color: '#0B1C30' },
  paySub: { fontFamily: 'Inter_500Medium', fontSize: 12, color: '#64748B' },
  payModeRow: { flexDirection: 'row', gap: 12 },
  payModeBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
  },
  payModeBtnActive: { backgroundColor: '#E0F2FE', borderColor: '#38BDF8' },
  payModeText: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#0B1C30' },
  payInput: {
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontFamily: 'Inter_500Medium',
    fontSize: 14,
    color: '#0B1C30',
  },
  payHint: { fontFamily: 'Inter_500Medium', fontSize: 11, color: '#94A3B8' },
  payActions: { flexDirection: 'row', gap: 12, marginTop: 4 },
  payCancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
  },
  payConfirmBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: Colors.primary,
    alignItems: 'center',
  },
  payCancelText: { fontFamily: 'Inter_600SemiBold', fontSize: 12, color: '#64748B' },
  payConfirmText: { fontFamily: 'Inter_700Bold', fontSize: 12, color: '#FFFFFF', letterSpacing: 0.5 },
});
