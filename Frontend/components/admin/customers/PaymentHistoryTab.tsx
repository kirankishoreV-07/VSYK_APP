import ReportExport from '../../ReportExport';
import React, { useMemo, useState } from 'react';
import {
    View,
    Text,
    StyleSheet,
    TouchableOpacity,
    Alert,
    useWindowDimensions,
} from 'react-native';
import type { ChitMember, PaymentSchedule, Transaction, Auction, CashCollection, AuctionPrizeSettlement } from './types';
import {
    formatPaise,
    formatDateIST,
    formatDateTimeIST,
    exportToCSV,
    generateCSVFilename,
    getCycleDueAmount,
    paymentMethodLabel,
} from './utils';
import { getCashCycleDueAmount, participationShareOf, scaleCyclesToShare } from '../../../lib/chitPayments';
import { getMemberWonAuctionNumbers } from '../../../lib/auctionWinner';
import { shareCsvFile } from '../../../lib/csvExport';
import { AdminColors } from './adminStyles';
import { Chips, Empty, Icon, InfoRow, Pill, Section, type Tone } from '../ui';

type StatusFilter = 'All' | 'Paid' | 'Pending' | 'Overdue' | 'Partial';
type MethodFilter = 'All' | 'Recorded by office' | 'UPI' | 'Bank Transfer' | 'Cash' | 'Cheque' | 'Online';

interface PaymentRowData {
    schedule: PaymentSchedule;
    cycleDue: number | null;
    dueKnown: boolean;
    cashCollection?: CashCollection;
    completedTxs: Transaction[];
    failedTxs: Transaction[];
    refundedTxs: Transaction[];
    netPaid: number;
    remaining: number;
    status: string;
    isOverdue: boolean;
    isLate: boolean;
    daysLate: number;
    isWonMonth: boolean;
    paidOn: string | null;
    method: string;
}

interface PaymentHistoryTabProps {
    membership: ChitMember;
    schedules: PaymentSchedule[];
    transactions: Transaction[];
    cashCollections: CashCollection[];
    groupAuctions: Auction[];
    prizeSettlements?: AuctionPrizeSettlement[];
    customerName: string;
    onEditCash: (collection: CashCollection) => void;
    onDeleteCash: (collection: CashCollection) => void;
}

const PAGE_SIZE = 12;
const ROADMAP_COLS = 6;
const H_PAD = 68;
const GRID_GAP = 8;

const getMethodFromTxs = (txs: Transaction[]) => (txs.length ? paymentMethodLabel(txs[0]) : '—');

function getRoadmapStatus(row: PaymentRowData): 'paid' | 'partial' | 'overdue' | 'future' {
    if (!row.dueKnown || row.status === 'Pending') return 'future';
    if (row.status === 'Full') return 'paid';
    if (row.status === 'Partial') return 'partial';
    if (row.isOverdue) return 'overdue';
    return 'future';
}

export function PaymentHistoryTab({
    membership,
    schedules,
    transactions,
    cashCollections,
    groupAuctions,
    prizeSettlements = [],
    customerName,
    onEditCash,
    onDeleteCash,
}: PaymentHistoryTabProps) {
    const { width: screenWidth } = useWindowDimensions();
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('All');
    const [yearFilter, setYearFilter] = useState<string>('All');
    const [methodFilter, setMethodFilter] = useState<MethodFilter>('All');
    const [page, setPage] = useState(0);
    const [expandedMonth, setExpandedMonth] = useState<number | null>(null);

    const cellSize = Math.min(52, Math.floor(
        (screenWidth - H_PAD - GRID_GAP * (ROADMAP_COLS - 1)) / ROADMAP_COLS,
    ));

    const isUnaccounted = membership.chit_groups.accounting_type === 'unaccounted';
    const share = participationShareOf(membership);
    const memberInstallment = Math.round(membership.chit_groups.monthly_installment * share);
    const memberAuctions = useMemo(() => scaleCyclesToShare(groupAuctions, share), [groupAuctions, share]);
    const wonMonths = useMemo(
        () => getMemberWonAuctionNumbers(groupAuctions, membership.id),
        [groupAuctions, membership.id],
    );

    const paymentRows: PaymentRowData[] = useMemo(() => {
        return [...schedules]
            .sort((a, b) => a.month_number - b.month_number)
            .map((schedule) => {
                if (isUnaccounted) {
                    const cashCollection = cashCollections.find((c) => c.month_number === schedule.month_number);
                    const netPaid = cashCollection?.amount || 0;
                    const cycleDue = getCashCycleDueAmount(
                        schedule.month_number,
                        memberInstallment,
                        memberAuctions,
                    );
                    const dueKnown = cycleDue != null;
                    const remaining = dueKnown ? Math.max(0, cycleDue - netPaid) : 0;
                    const status = !dueKnown
                        ? 'Pending'
                        : netPaid >= cycleDue
                          ? 'Full'
                          : netPaid > 0
                            ? 'Partial'
                            : 'Unpaid';
                    const isOverdue = dueKnown && !cashCollection && new Date(schedule.due_date) < new Date();

                    return {
                        schedule: { ...schedule, amount: cycleDue ?? 0 },
                        cycleDue,
                        dueKnown,
                        cashCollection,
                        completedTxs: [],
                        failedTxs: [],
                        refundedTxs: [],
                        netPaid,
                        remaining,
                        status,
                        isOverdue,
                        isLate: false,
                        daysLate: 0,
                        isWonMonth: wonMonths.has(schedule.month_number),
                        paidOn: cashCollection?.recorded_at || null,
                        method: 'Cash',
                    };
                }

                const cycleDue = getCycleDueAmount(
                    schedule.month_number,
                    memberInstallment,
                    memberAuctions,
                );
                const dueKnown = cycleDue != null;
                const monthTxs = transactions.filter(
                    (t) => {
                        if (t.payment_type !== 'installment') return false;
                        if (t.payment_schedule_id) return t.payment_schedule_id === schedule.id;
                        if (t.auction_id) {
                            return groupAuctions.some(
                                (a) => a.id === t.auction_id && a.auction_number === schedule.month_number,
                            );
                        }
                        const notedMonth = t.notes?.match(/Month\s+(\d+)/i)?.[1];
                        return notedMonth ? Number(notedMonth) === schedule.month_number : false;
                    },
                );
                const completedTxs = monthTxs.filter((t) => t.status === 'completed' || t.status === 'success');
                const failedTxs = monthTxs.filter((t) => t.status === 'failed');
                const refundedTxs = monthTxs.filter((t) => t.status === 'refunded');
                const totalPaid = completedTxs.reduce((sum, t) => sum + t.amount, 0);
                const refunded = refundedTxs.reduce((sum, t) => sum + t.amount, 0);
                const netPaid = totalPaid - refunded;
                const remaining = dueKnown ? Math.max(0, cycleDue - netPaid) : 0;
                const status = !dueKnown
                    ? 'Pending'
                    : netPaid >= cycleDue
                      ? 'Full'
                      : netPaid > 0
                        ? 'Partial'
                        : 'Unpaid';
                const isOverdue = dueKnown && !schedule.paid && new Date(schedule.due_date) < new Date();
                const latestCompletedTx = completedTxs.sort(
                    (a, b) => new Date(b.transaction_date).getTime() - new Date(a.transaction_date).getTime(),
                )[0];
                const isLate =
                    !!latestCompletedTx && new Date(latestCompletedTx.transaction_date) > new Date(schedule.due_date);
                const daysLate = isLate
                    ? Math.floor(
                          (new Date(latestCompletedTx!.transaction_date).getTime() -
                              new Date(schedule.due_date).getTime()) /
                              (24 * 60 * 60 * 1000),
                      )
                    : 0;

                return {
                    schedule: { ...schedule, amount: cycleDue ?? 0 },
                    cycleDue,
                    dueKnown,
                    completedTxs,
                    failedTxs,
                    refundedTxs,
                    netPaid,
                    remaining,
                    status,
                    isOverdue,
                    isLate,
                    daysLate,
                    isWonMonth: wonMonths.has(schedule.month_number),
                    paidOn: latestCompletedTx?.transaction_date || schedule.paid_at,
                    method: getMethodFromTxs(completedTxs),
                };
            });
    }, [schedules, transactions, cashCollections, groupAuctions, membership, isUnaccounted, wonMonths]);

    const availableYears = useMemo(() => {
        const years = new Set<string>();
        paymentRows.forEach((r) => {
            if (r.schedule.due_date) {
                years.add(new Date(r.schedule.due_date).getFullYear().toString());
            }
        });
        return Array.from(years).sort((a, b) => Number(b) - Number(a));
    }, [paymentRows]);

    const filteredRows = useMemo(() => {
        return paymentRows.filter((row) => {
            if (statusFilter === 'Paid' && row.status !== 'Full') return false;
            if (statusFilter === 'Partial' && row.status !== 'Partial') return false;
            if (statusFilter === 'Pending' && row.status !== 'Pending' && row.status !== 'Unpaid') return false;
            if (statusFilter === 'Overdue' && !row.isOverdue) return false;

            if (yearFilter !== 'All' && row.schedule.due_date) {
                const year = new Date(row.schedule.due_date).getFullYear().toString();
                if (year !== yearFilter) return false;
            }

            if (methodFilter !== 'All' && (row.netPaid <= 0 || row.method !== methodFilter)) return false;

            return true;
        });
    }, [paymentRows, statusFilter, yearFilter, methodFilter]);

    const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
    const currentPage = Math.min(page, totalPages - 1);
    const pageRows = filteredRows.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
    const paidCount = paymentRows.filter((r) => r.status === 'Full').length;

    const handleExport = async () => {
        const csv = exportToCSV(
            paymentRows.map((r) => ({
                cycle: r.schedule.month_number,
                dueDate: r.schedule.due_date,
                originalAmount: r.cycleDue ?? r.schedule.amount,
                dividendApplied: r.schedule.dividend_amount,
                netDue: r.cycleDue ?? r.schedule.amount,
                paidOn: r.paidOn,
                paidAmount: r.netPaid,
                remaining: r.remaining,
                method: r.method,
                status: r.isWonMonth ? 'Won Cycle' : r.status,
                refId: r.cashCollection?.id || r.completedTxs[0]?.id || null,
                winner: r.isWonMonth,
            })),
            customerName,
            membership.chit_groups.name,
            {
                ticketNumber: membership.ticket_number,
                accountingType: membership.chit_groups.accounting_type,
            },
        );
        try {
            await shareCsvFile({
                filename: generateCSVFilename(membership.customer_id, membership.chit_groups.name),
                content: csv,
                dialogTitle: `${customerName} — ${membership.chit_groups.name} payment history`,
            });
        } catch {
            Alert.alert('Export failed', 'Could not export payment history file.');
        }
    };

    if (schedules.length === 0) {
        return <Section><Empty text="Payment schedules for this chit have not been generated yet." /></Section>;
    }

    const setFilter = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPage(0); };
    const methods = METHODS.filter((m) => m === 'All' || paymentRows.some((r) => r.netPaid > 0 && r.method === m));

    return (
        <View style={{ gap: 18 }}>
            <Section title="Month by month" hint={`${paidCount} of ${paymentRows.length} months paid`}>
                <View style={styles.roadmapGrid}>
                    {paymentRows.map((row) => {
                        const status = getRoadmapStatus(row);
                        const isWinner = row.isWonMonth && row.status === 'Full';
                        return (
                            <TouchableOpacity
                                key={row.schedule.id}
                                onPress={() => {
                                    setStatusFilter('All'); setYearFilter('All'); setMethodFilter('All');
                                    setPage(Math.floor(paymentRows.indexOf(row) / PAGE_SIZE));
                                    setExpandedMonth(row.schedule.month_number);
                                }}
                                accessibilityRole="button"
                                accessibilityLabel={`Month ${row.schedule.month_number}, ${status === 'future' ? 'not due yet' : status}${isWinner ? ', won auction' : ''}`}
                                style={[styles.roadmapCell, { width: cellSize, height: cellSize }, styles[status], isWinner && styles.roadmapWinner]}
                            >
                                {status === 'paid'
                                    ? <Icon name="check-bold" size={14} color="#FFFFFF" />
                                    : <Text style={[styles.roadmapCellText, { color: ROADMAP_TEXT[status] }]}>{row.schedule.month_number}</Text>}
                            </TouchableOpacity>
                        );
                    })}
                </View>
                <View style={styles.legendRow}>
                    {([['paid', 'Paid'], ['partial', 'Part paid'], ['overdue', 'Overdue'], ['future', 'Not due yet']] as const).map(([key, label]) => (
                        <View key={key} style={styles.legendItem}>
                            <View style={[styles.legendDot, styles[key]]} />
                            <Text style={styles.legendText}>{label}</Text>
                        </View>
                    ))}
                </View>
            </Section>

            <Section title="Payment details" hint="Tap a month for the full details">
                <View style={{ paddingVertical: 10, gap: 8 }}>
                    <Chips<StatusFilter>
                        active={statusFilter}
                        onChange={setFilter(setStatusFilter)}
                        options={(['All', 'Paid', 'Partial', 'Pending', 'Overdue'] as const).map((key) => ({ key, label: key === 'Partial' ? 'Part paid' : key }))}
                    />
                    {availableYears.length > 1 && (
                        <Chips active={yearFilter} onChange={setFilter(setYearFilter)} options={['All', ...availableYears].map((key) => ({ key, label: key === 'All' ? 'All years' : key }))} />
                    )}
                    {methods.length > 2 && (
                        <Chips<MethodFilter> active={methodFilter} onChange={setFilter(setMethodFilter)} options={methods.map((key) => ({ key, label: key === 'All' ? 'All methods' : key }))} />
                    )}
                </View>
                {pageRows.length === 0 && <Empty text="No months match these filters." />}
                {pageRows.map((row, index) => {
                    const month = row.schedule.month_number;
                    const isExpanded = expandedMonth === month;
                    const pill: { label: string; tone: Tone } =
                        row.status === 'Full' ? { label: 'Paid', tone: 'good' }
                            : !row.dueKnown ? { label: 'Awaiting auction', tone: 'muted' }
                                : row.status === 'Partial' ? { label: row.isOverdue ? 'Part paid, overdue' : 'Part paid', tone: 'warn' }
                                    : row.isOverdue ? { label: 'Overdue', tone: 'bad' } : { label: 'Due', tone: 'info' };
                    return (
                        <View key={row.schedule.id}>
                            <TouchableOpacity
                                style={[styles.month, (isExpanded || index === pageRows.length - 1) && { borderBottomWidth: 0 }]}
                                onPress={() => setExpandedMonth(isExpanded ? null : month)}
                                accessibilityRole="button"
                                accessibilityState={{ expanded: isExpanded }}
                            >
                                <View style={{ flex: 1, gap: 2 }}>
                                    <Text style={styles.monthTitle}>Month {month}{row.isWonMonth ? ' · Won auction' : ''}</Text>
                                    <Text style={styles.monthSub}>
                                        {row.netPaid > 0 && row.paidOn
                                            ? `${formatPaise(row.netPaid)} paid on ${formatDateIST(row.paidOn)}`
                                            : `Due ${formatDateIST(row.schedule.due_date)}`}
                                    </Text>
                                </View>
                                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                                    <Text style={styles.monthTitle}>{row.dueKnown ? formatPaise(row.schedule.amount) : '—'}</Text>
                                    <Pill {...pill} />
                                </View>
                                <Icon name={isExpanded ? 'chevron-up' : 'chevron-down'} color="#94A3B8" />
                            </TouchableOpacity>
                            {isExpanded && (
                                <View style={styles.expanded}>
                                    <InfoRow label="Due date" value={formatDateIST(row.schedule.due_date)} />
                                    <InfoRow label="Instalment" value={row.dueKnown ? formatPaise(row.schedule.amount) : 'Set after the auction'} />
                                    <InfoRow label="Amount paid" value={formatPaise(row.netPaid)} tone="good" />
                                    <InfoRow label="Remaining" value={row.dueKnown ? formatPaise(row.remaining) : '—'} tone={row.remaining > 0 ? 'bad' : undefined} />
                                    {row.netPaid > 0 && <InfoRow label="Method" value={row.method} />}
                                    {row.isLate && <InfoRow label="Paid late by" value={`${row.daysLate} day${row.daysLate === 1 ? '' : 's'}`} tone="warn" />}
                                    {!isUnaccounted && row.completedTxs.map((tx) => (
                                        <InfoRow key={tx.id} label={formatDateTimeIST(tx.transaction_date)} value={`${formatPaise(tx.amount)} · ${paymentMethodLabel(tx)}`} />
                                    ))}
                                    <View style={styles.actions}>
                                        {row.netPaid > 0 && <ReportExport admin membershipId={membership.id} cycle={month} style={styles.action}><Text style={styles.actionText}>Receipt</Text></ReportExport>}
                                        {isUnaccounted && row.cashCollection && (
                                            <>
                                                <TouchableOpacity style={styles.action} onPress={() => onEditCash(row.cashCollection!)} accessibilityRole="button">
                                                    <Text style={styles.actionText}>Edit Cash</Text>
                                                </TouchableOpacity>
                                                <TouchableOpacity style={[styles.action, { borderColor: '#FECACA' }]} onPress={() => onDeleteCash(row.cashCollection!)} accessibilityRole="button">
                                                    <Text style={[styles.actionText, { color: '#B91C1C' }]}>Delete</Text>
                                                </TouchableOpacity>
                                            </>
                                        )}
                                    </View>
                                </View>
                            )}
                        </View>
                    );
                })}
                {totalPages > 1 && (
                    <View style={styles.pages}>
                        <TouchableOpacity style={[styles.action, currentPage === 0 && { opacity: 0.4 }]} disabled={currentPage === 0} onPress={() => setPage(currentPage - 1)} accessibilityRole="button">
                            <Text style={styles.actionText}>Earlier</Text>
                        </TouchableOpacity>
                        <Text style={styles.monthSub}>Page {currentPage + 1} of {totalPages}</Text>
                        <TouchableOpacity style={[styles.action, currentPage >= totalPages - 1 && { opacity: 0.4 }]} disabled={currentPage >= totalPages - 1} onPress={() => setPage(currentPage + 1)} accessibilityRole="button">
                            <Text style={styles.actionText}>Later</Text>
                        </TouchableOpacity>
                    </View>
                )}
            </Section>

            <ReportExport admin membershipId={membership.id} csv={handleExport} style={styles.export}>
                <Icon name="download" />
                <Text style={styles.actionText}>Download PDF / CSV</Text>
            </ReportExport>
        </View>
    );
}

const ROADMAP_TEXT = { paid: '#FFFFFF', partial: '#854D0E', overdue: '#B91C1C', future: '#64748B' } as const;
const METHODS: MethodFilter[] = ['All', 'Recorded by office', 'Cash', 'UPI', 'Bank Transfer', 'Cheque', 'Online'];

const styles = StyleSheet.create({
    roadmapGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: GRID_GAP, paddingVertical: 12 },
    roadmapCell: { borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
    roadmapCellText: { fontFamily: 'Inter_700Bold', fontSize: 13 },
    roadmapWinner: { borderWidth: 2.5, borderColor: '#F59E0B' },
    paid: { backgroundColor: '#15803D', borderColor: '#15803D' },
    partial: { backgroundColor: '#FEF3C7', borderColor: '#FACC15' },
    overdue: { backgroundColor: '#FEE2E2', borderColor: '#F87171' },
    future: { backgroundColor: '#F1F5F9', borderColor: '#E2E8F0' },
    legendRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 6, paddingBottom: 12 },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    legendDot: { width: 12, height: 12, borderRadius: 4, borderWidth: 1 },
    legendText: { fontFamily: 'Inter_500Medium', fontSize: 12, color: '#475569' },
    month: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#EEF2F6' },
    monthTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 15, color: '#0B1C30' },
    monthSub: { fontFamily: 'Inter_400Regular', fontSize: 13, color: '#475569' },
    expanded: { marginBottom: 12, paddingHorizontal: 12, paddingBottom: 10, borderRadius: 12, backgroundColor: '#F8FAFC' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 10 },
    action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 11, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
    actionText: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: AdminColors.primaryContainer },
    pages: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12 },
    export: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 50, borderRadius: 13, borderWidth: 1, borderColor: AdminColors.primaryContainer, backgroundColor: '#FFFFFF' },
});
