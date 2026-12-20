import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Linking, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { supabase } from '../../../lib/supabase';
import { useCustomerDetailData } from '../../../lib/hooks/admin/useCustomerDetailData';
import { useParentBack } from '../../../lib/hooks/useParentBack';
import { computeCustomerUpcomingDues } from '../../../lib/memberGroupHistory';
import { getFullyCollectedMonths, participationShareOf, scaleCyclesToShare } from '../../../lib/chitPayments';
import { isMemberAuctionWinner } from '../../../lib/auctionWinner';
import { ErrorState } from '../../ErrorState';
import ReportExport from '../../ReportExport';
import { DestructiveDeleteCard } from '../DestructiveDeleteCard';
import {
  AdminHeader, Chips, Empty, Figures, HeaderAction, Icon, InfoRow, ListRow, Pill, Section, SectionTabs, toneColor, type IconName, type Tone,
} from '../ui';
import { AdminColors } from './adminStyles';
import { DiagnosticsTab } from './DiagnosticsTab';
import { PaymentHistoryTab } from './PaymentHistoryTab';
import { RecordCashCollectionModal } from './RecordCashCollectionModal';
import { dedupeAuctionCycles, deriveRiskLevel, formatDateIST, formatDueShort, formatPaise, paymentMethodLabel } from './utils';
import type { Auction, CashCollection, ChitMember, Transaction } from './types';

type Tab = 'overview' | 'chits' | 'payments' | 'auctions' | 'ledger' | 'docs' | 'checks';
const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: 'overview', label: 'Overview', icon: 'account-details' },
  { key: 'chits', label: 'Chits', icon: 'cash-multiple' },
  { key: 'payments', label: 'Payments', icon: 'credit-card-check-outline' },
  { key: 'auctions', label: 'Auctions', icon: 'gavel' },
  { key: 'ledger', label: 'Ledger', icon: 'book-open-variant' },
  { key: 'docs', label: 'Docs', icon: 'file-document-outline' },
];

type Data = NonNullable<ReturnType<typeof useCustomerDetailData>['data']>;
type Ctx = { data: Data; chit: string; setChit: (id: string) => void; open: (tab: Tab, chit?: string) => void };

const isCash = (m: ChitMember) => m.chit_groups.accounting_type === 'unaccounted';
const isRunning = (m: ChitMember) => m.bid_status === 'active' || m.bid_status === 'bidding';
const sum = <T,>(rows: T[], of: (row: T) => number) => rows.reduce((total, row) => total + Number(of(row) || 0), 0);
const isDone = (t: Transaction) => t.status === 'completed' || t.status === 'success';
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1).replace(/_/g, ' ');

function duesOf(data: Data) {
  return computeCustomerUpcomingDues({
    memberships: data.memberships, schedules: data.schedules, cashCollections: data.cashCollections,
    transactions: data.transactions, auctions: data.auctions, limit: 1000,
  });
}

/** Everything about one customer, in one place. `?tab=` and `?chit=` open a section directly. */
export function CustomerWorkspace({ customerId }: { customerId: string }) {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string; chit?: string; at?: string }>();
  const wanted = TABS.find((t) => t.key === params.tab)?.key ?? 'overview';
  const [tab, setTab] = useState<Tab>(wanted);
  const [chit, setChit] = useState(params.chit || 'all');
  useEffect(() => { setTab(wanted); setChit(params.chit || 'all'); }, [wanted, params.chit, params.at]);

  // Back goes to the overview first, then to the customer list.
  const handleBack = useParentBack('/(admin)/customers', () => {
    if (tab === 'overview') return false;
    setTab('overview');
    return true;
  });
  const { data, isLoading, error, isRefetching, refetch } = useCustomerDetailData(customerId);
  const open = (next: Tab, nextChit?: string) => { if (nextChit) setChit(nextChit); setTab(next); };

  const customer = data?.customer;
  const call = () => { Linking.openURL(`tel:+91${customer?.phone}`).catch(() => Alert.alert('Not available', 'This phone has no app that can open this.')); };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <AdminHeader
        title={customer?.full_name || 'Customer'}
        subtitle={customer ? [customer.customer_id, customer.phone].filter(Boolean).join('  ·  ') : undefined}
        onBack={handleBack}
        backLabel={tab === 'overview' ? 'Back to customers' : 'Back to customer overview'}
      >
        {!!customer?.phone && <HeaderAction icon="phone" label={`Call ${customer.full_name}`} onPress={call} />}
      </AdminHeader>
      {isLoading ? (
        <ActivityIndicator size="large" color={AdminColors.primaryContainer} style={{ marginTop: 100 }} />
      ) : error || !data || !customer ? (
        <ErrorState onRetry={() => { void refetch(); }} retrying={isRefetching} title="Unable to load customer" message={(error as Error)?.message} />
      ) : (
        <>
          {tab === 'checks'
            ? <Text style={styles.subpage}>Account checks</Text>
            : <SectionTabs tabs={TABS} active={tab} onChange={setTab} />}
          {tab === 'checks' ? (
            <DiagnosticsTab transactions={data.transactions} schedules={data.schedules} memberships={data.memberships} />
          ) : (
            <ScrollView
              key={tab}
              contentContainerStyle={styles.content}
              keyboardShouldPersistTaps="handled"
              refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={AdminColors.primaryContainer} />}
            >
              {tab === 'overview' && <Overview data={data} chit={chit} setChit={setChit} open={open} onDeleted={() => router.replace('/(admin)/customers')} />}
              {tab === 'chits' && <Chits data={data} chit={chit} setChit={setChit} open={open} />}
              {tab === 'payments' && <Payments data={data} chit={chit} setChit={setChit} open={open} refetch={() => { void refetch(); }} />}
              {tab === 'auctions' && <Auctions data={data} chit={chit} setChit={setChit} open={open} />}
              {tab === 'ledger' && <Ledger data={data} chit={chit} setChit={setChit} open={open} />}
              {tab === 'docs' && <Docs data={data} chit={chit} setChit={setChit} open={open} />}
            </ScrollView>
          )}
        </>
      )}
    </SafeAreaView>
  );
}

function ChitPicker({ data, chit, setChit }: Pick<Ctx, 'data' | 'chit' | 'setChit'>) {
  if (data.memberships.length < 2) return null;
  return (
    <Chips
      active={chit}
      onChange={setChit}
      options={[
        { key: 'all', label: 'All chits' },
        ...data.memberships.map((m) => ({
          key: m.id,
          // The same customer can hold two tickets in one group.
          label: data.memberships.some((x) => x.id !== m.id && x.chit_group_id === m.chit_group_id)
            ? `${m.chit_groups.name} · #${m.ticket_number}` : m.chit_groups.name,
        })),
      ]}
    />
  );
}

// ── Overview ────────────────────────────────────────────────

type DueFilter = 'all' | 'overdue' | 'partial' | 'pending';

function Overview({ data, open, onDeleted }: Ctx & { onDeleted: () => void }) {
  const { customer, memberships, transactions, cashCollections, kpiMetrics } = data;
  const [filter, setFilter] = useState<DueFilter>('all');
  const dues = useMemo(() => duesOf(data), [data]);
  const count = (status: string) => dues.filter((d) => d.status === status).length;
  const shown = filter === 'all' ? dues : dues.filter((d) => d.status === filter);
  const risk = deriveRiskLevel(count('overdue'), kpiMetrics.onTimePercentage);
  const running = memberships.filter(isRunning);
  const recent = moneyRows(data).slice(0, 5);
  if (!customer) return null;

  return (
    <>
      <View style={styles.identity}>
        <View style={styles.pills}>
          <Pill label={`KYC ${customer.kyc_status}`} tone={customer.kyc_status === 'verified' ? 'good' : customer.kyc_status === 'rejected' ? 'bad' : 'warn'} />
          <Pill label={`${capital(risk)} risk`} tone={risk === 'low' ? 'good' : risk === 'medium' ? 'warn' : 'bad'} />
          <Pill label={customer.customer_type} />
        </View>
        <Text style={styles.muted}>Customer since {formatDateIST(customer.created_at)}</Text>
        {!!customer.email && (
          <TouchableOpacity style={styles.inlineLink} accessibilityRole="button" onPress={() => { Linking.openURL(`mailto:${customer.email}`).catch(() => Alert.alert('Not available', 'This phone has no app that can open this.')); }}>
            <Icon name="email-outline" size={18} />
            <Text style={styles.linkText}>{customer.email}</Text>
          </TouchableOpacity>
        )}
      </View>

      <Figures items={[
        { label: 'Outstanding now', value: formatPaise(sum(dues, (d) => d.amountDue)), tone: dues.length ? 'bad' : 'good' },
        { label: 'Paid so far', value: formatPaise(kpiMetrics.lifetimePaid) },
        { label: 'Overdue instalments', value: String(count('overdue')), tone: count('overdue') ? 'bad' : undefined },
        { label: 'Active chits', value: String(kpiMetrics.activeChits) },
      ]} />

      <Section title="Dues to collect" hint={dues.length ? 'Tap one to collect or see the payments' : undefined}>
        {dues.length > 1 && (
          <View style={{ paddingVertical: 10 }}>
            <Chips<DueFilter>
              active={filter}
              onChange={setFilter}
              options={[
                { key: 'all', label: 'All', count: dues.length },
                { key: 'overdue', label: 'Overdue', count: count('overdue') },
                { key: 'partial', label: 'Part paid', count: count('partial') },
                { key: 'pending', label: 'Due', count: count('pending') },
              ]}
            />
          </View>
        )}
        {shown.length === 0 ? <Empty text={dues.length ? 'No dues match this filter.' : 'Nothing to collect. All settled months are paid.'} /> : shown.map((d, i) => (
          <ListRow
            key={d.id}
            title={d.groupName}
            detail={`Month ${d.monthNumber} · due ${formatDueShort(d.dueDate)}${d.status === 'partial' ? `\n${formatPaise(d.paidAmount)} paid of ${formatPaise(d.fullDueAmount)}` : ''}`}
            value={formatPaise(d.amountDue)}
            pill={d.status === 'overdue' ? { label: 'Overdue', tone: 'bad' } : d.status === 'partial' ? { label: 'Part paid', tone: 'warn' } : { label: 'Due', tone: 'info' }}
            onPress={() => open('payments', d.membershipId)}
            last={i === shown.length - 1}
          />
        ))}
      </Section>

      <Section title="Active chits" action={memberships.length ? 'See all' : undefined} onAction={() => open('chits', 'all')}>
        {running.length === 0 ? <Empty text="No active chits." /> : running.map((m, i) => (
          <ListRow
            key={m.id}
            title={m.chit_groups.name}
            detail={`${formatPaise(m.chit_groups.value)} · month ${m.current_month} of ${m.chit_groups.duration_months}`}
            value={`${formatPaise(paidFor(data, m))} paid`}
            onPress={() => open('chits', m.id)}
            last={i === running.length - 1}
          />
        ))}
      </Section>

      <Section title="Recent transactions" action={transactions.length || cashCollections.length ? 'See all' : undefined} onAction={() => open('payments', 'all')}>
        {recent.length === 0 ? <Empty text="No transactions yet." /> : recent.map((r, i) => <MoneyRow key={r.id} row={r} last={i === recent.length - 1} />)}
      </Section>

      <Section>
        <ListRow icon="shield-check-outline" title="Account checks" detail="Online payment orders, failed payments and record problems" onPress={() => open('checks')} last />
      </Section>

      <DestructiveDeleteCard
        resourceType="customer"
        resourceId={customer.id}
        inset={false}
        onDeleted={(result) => {
          Alert.alert(
            'Customer deleted',
            result.warning || 'The customer and all linked records were permanently deleted.',
            [{ text: 'OK', onPress: onDeleted }],
            { cancelable: false },
          );
        }}
      />
    </>
  );
}

// ── Chits ───────────────────────────────────────────────────

/** Instalments received for one chit. Cash chits keep theirs in cash records. */
function paidFor(data: Data, m: ChitMember) {
  return isCash(m)
    ? sum(data.cashCollections.filter((c) => c.chit_member_id === m.id), (c) => c.amount)
    : sum(data.transactions.filter((t) => t.chit_member_id === m.id && isDone(t) && t.payment_type === 'installment'), (t) => t.amount);
}

function Chits({ data, chit, setChit, open }: Ctx) {
  const router = useRouter();
  const dues = useMemo(() => duesOf(data), [data]);
  const list = [...data.memberships].sort((a, b) => Number(isRunning(b)) - Number(isRunning(a)) || a.chit_groups.name.localeCompare(b.chit_groups.name));
  const [closed, setClosed] = useState(false);
  const openId = closed ? null : chit === 'all' ? list[0]?.id : chit;
  if (!list.length) return <Section><Empty text="This customer has not joined any chit yet." /></Section>;

  return (
    <>
      {list.map((m) => {
        const g = m.chit_groups;
        const expanded = m.id === openId;
        const mine = dues.filter((d) => d.membershipId === m.id);
        const schedules = data.schedules.filter((x) => x.chit_member_id === m.id);
        const paidMonths = schedules.filter((x) => x.paid);
        const onTime = paidMonths.filter((x) => x.paid_at && new Date(x.paid_at) <= new Date(x.due_date)).length;
        const next = schedules.filter((x) => !x.paid && new Date(x.due_date) >= new Date()).sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
        const won = auctionsOf(data, m).filter((a) => isMemberAuctionWinner(a, m.id));
        const share = participationShareOf(m);
        return (
          <Section key={m.id}>
            <TouchableOpacity
              style={styles.chitHead}
              onPress={() => { setClosed(expanded); setChit(m.id); }}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={styles.chitName}>{g.name}</Text>
                <Text style={styles.muted}>{formatPaise(g.value)} · Ticket {m.ticket_number ?? '—'}{share < 1 ? ` · ${share * 100}% share` : ''}</Text>
                <View style={styles.pills}>
                  <Pill label={m.bid_status === 'foreclosed' ? 'Foreclosed' : capital(g.status)} tone={m.bid_status === 'foreclosed' ? 'bad' : isRunning(m) ? 'good' : 'muted'} />
                  {isCash(m) && <Pill label="Cash only" tone="info" />}
                  {won.length > 0 && <Pill label="Won auction" tone="warn" />}
                </View>
              </View>
              <Icon name={expanded ? 'chevron-up' : 'chevron-down'} color="#64748B" size={26} />
            </TouchableOpacity>
            {expanded && (
              <View style={{ paddingBottom: 12 }}>
                {m.bid_status === 'foreclosed' && <Text style={styles.warning}>This chit was foreclosed. Settlement details may apply.</Text>}
                <InfoRow label="Paid so far" value={formatPaise(paidFor(data, m))} tone="good" />
                <InfoRow label="Outstanding now" value={formatPaise(sum(mine, (d) => d.amountDue))} tone={mine.length ? 'bad' : 'good'} />
                <InfoRow label="Overdue instalments" value={String(mine.filter((d) => d.status === 'overdue').length)} />
                <InfoRow label="Monthly instalment" value={formatPaise(Math.round(g.monthly_installment * share))} />
                <InfoRow label="Progress" value={`Month ${m.current_month} of ${g.duration_months}`} />
                <InfoRow label="Started on" value={g.start_date ? formatDateIST(g.start_date) : 'Not started'} />
                {next && <InfoRow label="Next due date" value={`${formatDateIST(next.due_date)} (month ${next.month_number})`} />}
                {!isCash(m) && <InfoRow label="Paid on time / late" value={`${onTime} / ${paidMonths.length - onTime}`} />}
                {won.map((a) => (
                  <InfoRow key={a.id} label={`Won auction ${a.auction_number}`} value={`${formatPaise(a.winner_prize_amount || 0)} · ${formatDateIST(a.ended_at || a.scheduled_at)}`} tone="warn" />
                ))}
                <View style={styles.buttons}>
                  <SmallButton label="Payments" onPress={() => open('payments', m.id)} main />
                  <SmallButton label="Auctions" onPress={() => open('auctions', m.id)} />
                  <SmallButton label="Ledger" onPress={() => open('ledger', m.id)} />
                  <SmallButton label="Open chit group" onPress={() => router.push(`/(admin)/groups/${m.chit_group_id}`)} />
                </View>
              </View>
            )}
          </Section>
        );
      })}
    </>
  );
}

function SmallButton({ label, onPress, main }: { label: string; onPress: () => void; main?: boolean }) {
  return (
    <TouchableOpacity style={[styles.small, main && styles.smallMain]} onPress={onPress} accessibilityRole="button">
      <Text style={[styles.smallText, main && { color: '#FFFFFF' }]}>{label}</Text>
    </TouchableOpacity>
  );
}

// ── Payments ────────────────────────────────────────────────

type MoneyEntry = { id: string; chitId: string; title: string; detail: string; amount: number; date: string; status: string; tone: Tone };

/** Every payment and credit, newest first. Cash chits keep theirs separately. */
function moneyRows(data: Data): MoneyEntry[] {
  const name = (id: string) => data.memberships.find((m) => m.id === id)?.chit_groups.name || 'Unknown chit';
  const rows: MoneyEntry[] = data.transactions.map((t) => ({
    id: t.id, chitId: t.chit_member_id, title: name(t.chit_member_id), amount: t.amount, date: t.transaction_date,
    status: isDone(t) ? 'completed' : t.status,
    detail: `${t.payment_type === 'installment' ? `Instalment · ${paymentMethodLabel(t)}` : capital(t.payment_type)} · ${formatDateIST(t.transaction_date)}`,
    tone: t.status === 'failed' ? 'bad' : t.payment_type === 'installment' ? 'good' : 'info',
  }));
  for (const c of data.cashCollections) {
    rows.push({ id: c.id, chitId: c.chit_member_id, title: name(c.chit_member_id), amount: c.amount, date: c.recorded_at, status: 'completed', detail: `Month ${c.month_number} · Cash · ${formatDateIST(c.recorded_at)}`, tone: 'good' });
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

const MoneyRow = ({ row, last }: { row: MoneyEntry; last?: boolean }) => (
  <ListRow title={row.title} detail={row.detail} value={formatPaise(row.amount)} valueTone={row.tone} pill={row.status === 'completed' ? undefined : { label: capital(row.status), tone: row.status === 'failed' ? 'bad' : 'warn' }} last={last} />
);

type StatusFilter = 'all' | 'completed' | 'pending' | 'failed';

function Payments({ data, chit, setChit, open, refetch }: Ctx & { refetch: () => void }) {
  const router = useRouter();
  const [status, setStatus] = useState<StatusFilter>('all');
  const [limit, setLimit] = useState(15);
  const [modal, setModal] = useState<{ editing: CashCollection | null } | null>(null);
  const only = data.memberships.length === 1 ? data.memberships[0] : undefined;
  const member = data.memberships.find((m) => m.id === chit) ?? only;
  const cash = member ? data.cashCollections.filter((c) => c.chit_member_id === member.id) : [];
  const cycles = member ? auctionsOf(data, member) : [];
  const covered = member ? getFullyCollectedMonths(
    cash, Math.round(member.chit_groups.monthly_installment * participationShareOf(member)),
    scaleCyclesToShare(cycles, participationShareOf(member)), modal?.editing?.id,
  ) : [];

  if (!data.memberships.length) return <Section><Empty text="This customer has not joined any chit yet." /></Section>;

  if (!member) {
    const dues = duesOf(data);
    const year = new Date().getFullYear();
    const rows = moneyRows(data);
    const shown = rows.filter((r) => status === 'all' || r.status === status);
    const installments = data.transactions.filter((t) => isDone(t) && t.payment_type === 'installment' && new Date(t.transaction_date).getFullYear() === year);
    const monthAgo = Date.now() - 30 * 86_400_000;
    return (
      <>
        <ChitPicker data={data} chit={chit} setChit={setChit} />
        <Figures items={[
          { label: `Paid in ${year}`, value: formatPaise(sum(installments, (t) => t.amount) + sum(data.cashCollections.filter((c) => new Date(c.recorded_at).getFullYear() === year), (c) => c.amount)) },
          { label: 'Outstanding now', value: formatPaise(sum(dues, (d) => d.amountDue)), tone: dues.length ? 'bad' : 'good' },
          { label: 'Overdue instalments', value: String(dues.filter((d) => d.status === 'overdue').length) },
          { label: 'Failed in 30 days', value: String(data.transactions.filter((t) => t.status === 'failed' && Date.parse(t.transaction_date) >= monthAgo).length) },
        ]} />
        <Section title="All transactions" hint="Choose a chit above to see it month by month">
          <View style={{ paddingVertical: 10 }}>
            <Chips<StatusFilter>
              active={status}
              onChange={(v) => { setStatus(v); setLimit(15); }}
              options={(['all', 'completed', 'pending', 'failed'] as const).map((key) => ({ key, label: capital(key), count: key === 'all' ? rows.length : rows.filter((r) => r.status === key).length }))}
            />
          </View>
          {shown.length === 0 ? <Empty text="No transactions match." /> : shown.slice(0, limit).map((r, i) => <MoneyRow key={r.id} row={r} last={i === Math.min(limit, shown.length) - 1} />)}
          {shown.length > limit && <ShowMore left={shown.length - limit} onPress={() => setLimit(limit + 30)} />}
        </Section>
      </>
    );
  }

  const deleteCash = (row: CashCollection) => Alert.alert('Delete Collection Entry', 'Delete this cash collection entry? This cannot be undone.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Delete', style: 'destructive', onPress: async () => {
        const { error } = await supabase.from('cash_collections').delete().eq('id', row.id);
        if (error) Alert.alert('Error', 'Failed to delete collection entry.');
        else { Alert.alert('Deleted', 'Cash collection entry removed.'); refetch(); }
      },
    },
  ]);
  const canRecord = isCash(member) ? covered.length < member.chit_groups.duration_months : isRunning(member);

  return (
    <>
      <ChitPicker data={data} chit={member.id} setChit={setChit} />
      {canRecord && (
        <TouchableOpacity
          style={styles.record}
          accessibilityRole="button"
          onPress={() => (isCash(member)
            ? setModal({ editing: null })
            : router.push(`/(admin)/groups/${member.chit_group_id}/members?member=${member.id}&from=${member.customer_id}` as any))}
        >
          <Icon name="plus-circle" color="#FFFFFF" />
          <Text style={styles.recordText}>{isCash(member) ? 'Record Cash Collection' : 'Record Payment'}</Text>
        </TouchableOpacity>
      )}
      <PaymentHistoryTab
        key={member.id}
        membership={member}
        schedules={data.schedules.filter((x) => x.chit_member_id === member.id)}
        transactions={data.transactions.filter((t) => t.chit_member_id === member.id)}
        cashCollections={cash}
        groupAuctions={cycles}
        prizeSettlements={data.prizeSettlements}
        customerName={data.customer?.full_name || 'Customer'}
        onEditCash={(row) => setModal({ editing: row })}
        onDeleteCash={deleteCash}
      />
      {isCash(member) && (
        <RecordCashCollectionModal
          visible={!!modal}
          onClose={() => setModal(null)}
          membership={member}
          auctions={cycles}
          cashCollections={cash}
          coveredMonths={covered}
          onSuccess={async () => { setModal(null); refetch(); }}
          existingCollection={modal?.editing ?? null}
        />
      )}
    </>
  );
}

const ShowMore = ({ left, onPress }: { left: number; onPress: () => void }) => (
  <TouchableOpacity style={styles.more} onPress={onPress} accessibilityRole="button">
    <Text style={styles.linkText}>Show more ({left} left)</Text>
  </TouchableOpacity>
);

// ── Auctions ────────────────────────────────────────────────

const auctionsOf = (data: Data, m: ChitMember) =>
  dedupeAuctionCycles(data.auctions.filter((a) => a.chit_group_id === m.chit_group_id)) as Auction[];

type Outcome = 'won' | 'joined' | 'missed';

function Auctions({ data, chit, setChit }: Ctx) {
  const [filter, setFilter] = useState<'all' | Outcome>('all');
  const members = data.memberships.filter((m) => chit === 'all' || m.id === chit);
  const rows = members.flatMap((m) => auctionsOf(data, m).map((a) => {
    const outcome: Outcome = isMemberAuctionWinner(a, m.id) ? 'won' : data.participants.some((p) => p.auction_id === a.id) ? 'joined' : 'missed';
    return { key: `${m.id}:${a.id}`, m, a, outcome };
  }));
  const finished = rows.filter((r) => r.a.status === 'completed')
    .sort((x, y) => (y.a.ended_at || y.a.scheduled_at).localeCompare(x.a.ended_at || x.a.scheduled_at) || (y.a.auction_number || 0) - (x.a.auction_number || 0));
  // Auctions nobody has scheduled yet carry a 1970 date.
  const coming = rows.filter((r) => r.a.status === 'live' || (r.a.status === 'upcoming' && new Date(r.a.scheduled_at).getFullYear() > 1970))
    .sort((x, y) => x.a.scheduled_at.localeCompare(y.a.scheduled_at));
  const count = (o: Outcome) => finished.filter((r) => r.outcome === o).length;
  const shown = filter === 'all' ? finished : finished.filter((r) => r.outcome === filter);

  return (
    <>
      <ChitPicker data={data} chit={chit} setChit={setChit} />
      {coming.length > 0 && (
        <Section title="Live and scheduled">
          {coming.map(({ key, m, a }, i) => (
            <ListRow key={key} title={`${m.chit_groups.name} · Auction ${a.auction_number}`} detail={a.status === 'live' ? 'Bidding is open now' : `Starts ${formatDateIST(a.scheduled_at)}`} pill={a.status === 'live' ? { label: 'Live', tone: 'good' } : { label: 'Scheduled', tone: 'warn' }} last={i === coming.length - 1} />
          ))}
        </Section>
      )}
      <Section title="Auction history">
        {finished.length > 0 && (
          <View style={{ paddingVertical: 10 }}>
            <Chips
              active={filter}
              onChange={setFilter}
              options={[
                { key: 'all', label: 'All', count: finished.length },
                { key: 'won', label: 'Won', count: count('won') },
                { key: 'joined', label: 'Participated', count: count('joined') },
                { key: 'missed', label: 'Did not bid', count: count('missed') },
              ]}
            />
          </View>
        )}
        {shown.length === 0 ? <Empty text={finished.length ? 'No auctions match this filter.' : 'No completed auctions yet.'} /> : shown.map(({ key, m, a, outcome }, i) => {
          const share = participationShareOf(m);
          const payouts = data.prizeSettlements.filter((p) => p.auction_id === a.id && p.chit_member_id === m.id);
          const paidOut = sum(payouts, (p) => p.amount);
          const left = Math.max(0, (a.winner_prize_amount || 0) - paidOut);
          return (
            <View key={key} style={[styles.auction, i === shown.length - 1 && { borderBottomWidth: 0 }]}>
              <View style={styles.auctionHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.chitName}>Auction {a.auction_number}</Text>
                  <Text style={styles.muted}>{m.chit_groups.name} · {formatDateIST(a.ended_at || a.scheduled_at)}</Text>
                </View>
                <Pill label={outcome === 'won' ? 'Won' : outcome === 'joined' ? 'Participated' : 'Did not bid'} tone={outcome === 'won' ? 'warn' : outcome === 'joined' ? 'info' : 'muted'} />
              </View>
              <InfoRow label="Winner" value={outcome === 'won' ? `${data.customer?.full_name} (this customer)` : a.winner_name || 'Not assigned'} />
              {a.discount_amount != null && <InfoRow label="Winning discount" value={formatPaise(a.discount_amount)} />}
              {outcome === 'won' && <InfoRow label="Prize amount" value={formatPaise(a.winner_prize_amount || 0)} tone="good" />}
              {outcome === 'won' && !!a.winner_prize_amount && (
                <InfoRow label="Prize paid out" value={left <= 0 ? 'Fully paid' : `${formatPaise(paidOut)} · ${formatPaise(left)} left`} tone={left <= 0 ? 'good' : 'bad'} />
              )}
              <InfoRow label="Dividend to this customer" value={formatPaise(Math.round((a.dividend_amount || 0) * share))} />
              {a.final_due_amount != null && <InfoRow label="Instalment after auction" value={formatPaise(Math.round(a.final_due_amount * share))} last />}
            </View>
          );
        })}
      </Section>
    </>
  );
}

// ── Ledger ──────────────────────────────────────────────────

type Movement = { id: string; date: string; title: string; chit: string; paid: number; received: number };

function Ledger({ data, chit, setChit }: Ctx) {
  const [limit, setLimit] = useState(30);
  const members = data.memberships.filter((m) => chit === 'all' || m.id === chit);
  const rows = useMemo(() => {
    const list: Movement[] = [];
    for (const m of members) {
      const name = m.chit_groups.name;
      const cycle = (auctionId: string | null) => data.auctions.find((a) => a.id === auctionId)?.auction_number;
      const month = (t: Transaction) => data.schedules.find((x) => x.id === t.payment_schedule_id)?.month_number ?? cycle(t.auction_id);
      const label = (text: string, n?: number | null) => (n ? `${text} · month ${n}` : text);
      // Cash chits keep their instalments in the cash records.
      if (isCash(m)) {
        for (const c of data.cashCollections.filter((x) => x.chit_member_id === m.id)) {
          list.push({ id: c.id, date: c.recorded_at, title: label('Cash instalment', c.month_number), chit: name, paid: c.amount, received: 0 });
        }
      }
      for (const t of data.transactions.filter((x) => x.chit_member_id === m.id)) {
        const base = { id: t.id, date: t.transaction_date, chit: name };
        if (t.status === 'refunded' || (isDone(t) && t.payment_type === 'refund')) list.push({ ...base, title: 'Refund', paid: 0, received: t.amount });
        else if (!isDone(t)) continue;
        else if (t.payment_type === 'dividend') list.push({ ...base, title: label('Dividend', month(t)), paid: 0, received: t.amount });
        else if (['installment', 'penalty', 'registration'].includes(t.payment_type)) {
          list.push({ ...base, title: t.payment_type === 'installment' ? `${label('Instalment', month(t))} · ${paymentMethodLabel(t)}` : capital(t.payment_type), paid: t.amount, received: 0 });
        }
      }
      // Only prize money that was really paid out, which can be in parts.
      for (const p of data.prizeSettlements.filter((x) => x.chit_member_id === m.id)) {
        list.push({ id: p.id, date: p.recorded_at, title: `Prize payout · auction ${cycle(p.auction_id) ?? '—'}`, chit: name, paid: 0, received: p.amount });
      }
    }
    return list.sort((a, b) => b.date.localeCompare(a.date));
  }, [data, chit]);
  const paid = sum(rows, (r) => r.paid), received = sum(rows, (r) => r.received);
  let heading = '';

  return (
    <>
      <ChitPicker data={data} chit={chit} setChit={setChit} />
      <Figures items={[
        { label: 'Paid by customer', value: formatPaise(paid), tone: 'good' },
        { label: 'Given to customer', value: formatPaise(received), tone: 'info' },
      ]} />
      <Text style={styles.note}>Given to customer includes dividends, prize payouts and refunds. Dues are in Payments.</Text>
      <Section title="All money movements">
        {rows.length === 0 ? <Empty text="No money has moved yet. Payments, dividends and prize payouts will be listed here." /> : (
          <>
            <View style={styles.ledgerHead}>
              <Text style={[styles.ledgerHeadText, { flex: 1 }]}>Entry</Text>
              <Text style={[styles.ledgerHeadText, styles.amountCell]}>Paid</Text>
              <Text style={[styles.ledgerHeadText, styles.amountCell]}>Given</Text>
            </View>
            {rows.slice(0, limit).map((r) => {
              const month = new Date(r.date).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
              const first = month !== heading;
              heading = month;
              return (
                <View key={r.id}>
                  {first && <Text style={styles.monthHead}>{month}</Text>}
                  <View style={styles.ledgerRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.ledgerTitle}>{r.title}</Text>
                      <Text style={styles.muted}>{formatDueShort(r.date)}{chit === 'all' ? ` · ${r.chit}` : ''}</Text>
                    </View>
                    <Text style={[styles.amountCell, styles.amount, r.paid ? { color: toneColor('good') } : styles.none]}>{r.paid ? formatPaise(r.paid) : '–'}</Text>
                    <Text style={[styles.amountCell, styles.amount, r.received ? { color: toneColor('info') } : styles.none]}>{r.received ? formatPaise(r.received) : '–'}</Text>
                  </View>
                </View>
              );
            })}
            {rows.length > limit && <ShowMore left={rows.length - limit} onPress={() => setLimit(limit + 50)} />}
          </>
        )}
      </Section>
    </>
  );
}

// ── Docs ────────────────────────────────────────────────────

function Docs({ data, chit, setChit }: Ctx) {
  const c = data.customer;
  if (!c) return null;
  const members = data.memberships.filter((m) => chit === 'all' || m.id === chit);
  const address = [c.address_line1, c.address_line2, c.city, c.state, c.postal_code].filter(Boolean).join(', ');
  const missing = 'Not recorded';
  return (
    <>
      <Section title="Identity details">
        <InfoRow label="KYC status" value={capital(c.kyc_status)} tone={c.kyc_status === 'verified' ? 'good' : 'warn'} />
        <InfoRow label="PAN" value={c.pan_number || missing} />
        <InfoRow label="Aadhaar" value={c.aadhar_number ? `XXXX XXXX ${c.aadhar_number.slice(-4)}` : missing} />
        {(c.customer_type === 'Company' || !!c.gstin_number) && <InfoRow label="GSTIN" value={c.gstin_number || missing} />}
        <InfoRow label="Address" value={address || missing} last />
      </Section>
      <ChitPicker data={data} chit={chit} setChit={setChit} />
      {members.length === 0 && <Section><Empty text="Receipts and statements appear here once this customer joins a chit." /></Section>}
      {members.map((m) => (
        <Section key={m.id} title={m.chit_groups.name} hint={`Ticket ${m.ticket_number ?? '—'}`}>
          {!isCash(m) && <InfoRow label="Agreement number" value={[m.chit_groups.agr_number, m.chit_groups.agr_date && formatDateIST(m.chit_groups.agr_date)].filter(Boolean).join(' · ') || missing} />}
          {!isCash(m) && <InfoRow label="PSO number" value={[m.chit_groups.pso_number, m.chit_groups.pso_date && formatDateIST(m.chit_groups.pso_date)].filter(Boolean).join(' · ') || missing} />}
          <ReportExport admin membershipId={m.id} style={styles.download}>
            <Icon name="file-download-outline" />
            <View style={{ flex: 1 }}>
              <Text style={styles.linkText}>Download PDF</Text>
              <Text style={styles.muted}>Receipts, instalment statement, payment and transaction history</Text>
            </View>
          </ReportExport>
        </Section>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F8FAFC' },
  content: { padding: 16, gap: 18, paddingBottom: 120 },
  subpage: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 17, color: '#0B1C30', padding: 16, paddingBottom: 4 },
  identity: { gap: 6 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19, color: '#475569' },
  note: { fontFamily: 'Inter_400Regular', fontSize: 12.5, lineHeight: 18, color: '#475569', marginTop: -8 },
  inlineLink: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  linkText: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: AdminColors.primaryContainer },
  chitHead: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  chitName: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 16, color: '#0B1C30' },
  warning: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19, color: '#B91C1C', paddingBottom: 8 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  small: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 11, borderWidth: 1, borderColor: '#CBD5E1' },
  smallMain: { backgroundColor: AdminColors.primaryContainer, borderColor: AdminColors.primaryContainer },
  smallText: { fontFamily: 'Inter_600SemiBold', fontSize: 13.5, color: AdminColors.primaryContainer },
  record: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 50, borderRadius: 13, backgroundColor: AdminColors.primaryContainer },
  recordText: { fontFamily: 'Inter_700Bold', fontSize: 15, color: '#FFFFFF' },
  more: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  auction: { paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#DCE5EC' },
  auctionHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingBottom: 4 },
  ledgerHead: { flexDirection: 'row', gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#DCE5EC' },
  ledgerHeadText: { fontFamily: 'Inter_600SemiBold', fontSize: 12.5, color: '#475569' },
  ledgerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#EEF2F6' },
  ledgerTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: '#0B1C30' },
  monthHead: { fontFamily: 'Inter_600SemiBold', fontSize: 12.5, color: AdminColors.primary, paddingTop: 12, paddingBottom: 2 },
  amountCell: { width: 82, textAlign: 'right' },
  amount: { fontFamily: 'Inter_600SemiBold', fontSize: 13.5 },
  none: { color: '#94A3B8' },
  download: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 10 },
});
