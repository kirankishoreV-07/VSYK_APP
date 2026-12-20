import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Linking, Modal, Platform, RefreshControl,
  ScrollView, StyleSheet, TextInput, TouchableOpacity, View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import * as Haptics from 'expo-haptics';
import { LocalizedText as Text } from '../../components/LocalizedText';
import { ErrorState } from '../../components/ErrorState';
import { ApiError, apiGetAuthed, apiPostAuthed } from '../../lib/api';
import { setAppLanguage } from '../../lib/i18n';
import { supabase } from '../../lib/supabase';
import { Colors, Shadows } from '../../lib/constants';

type Task = {
  id: string; customerName: string; phone: string; address: string; ticket: number | null;
  instalment: number; dueDate: string; daysOverdue: number; toCollect: number; awaiting: number;
  status: string; notes: string;
};
type Entry = {
  id: string; customerName: string; instalment: number; amount: number; method: string;
  reference: string | null; status: 'pending' | 'confirmed' | 'rejected' | 'cancelled'; reason: string | null; createdAt: string;
};

const METHODS = ['cash', 'upi', 'bank_transfer', 'cheque'] as const;
const OUTCOMES = ['contacted', 'promised', 'no_response'] as const;
const ENTRY_COLORS = { pending: '#B45309', confirmed: '#15803D', rejected: '#B91C1C', cancelled: '#64748B' };

/** Unlike the dashboard's short form, staff must see the exact amount. */
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', {
  minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2,
})}`;
const formatDate = (iso: string, lang: string) => new Date(iso).toLocaleDateString(lang === 'ta' ? 'ta-IN' : 'en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata',
});
/** Identifies one entry, so a retry on a bad connection is never saved twice. */
const newRequestId = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

export default function StaffScreen() {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage === 'ta' ? 'ta' : 'en';
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'tasks' | 'entries'>('tasks');
  const [search, setSearch] = useState('');
  const [collecting, setCollecting] = useState<Task | null>(null);
  const [updating, setUpdating] = useState<Task | null>(null);
  const ended = useRef(false);

  const tasks = useQuery({
    queryKey: ['staff', 'tasks'],
    queryFn: () => apiGetAuthed<{ staffName: string; tasks: Task[] }>('/api/staff/tasks'),
    staleTime: 15_000,
    refetchInterval: 60_000,
    retry: (n, e) => n < 1 && !(e instanceof ApiError),
  });
  const entries = useQuery({
    queryKey: ['staff', 'entries'],
    queryFn: () => apiGetAuthed<{ collections: Entry[] }>('/api/staff/collections'),
    staleTime: 15_000,
    refetchInterval: 60_000,
    retry: (n, e) => n < 1 && !(e instanceof ApiError),
  });

  const signOut = async () => {
    await supabase.auth.signOut({ scope: 'local' });
    queryClient.clear();
  };

  // The admin removed this login or reset its password.
  const isEnded = [tasks.error, entries.error].some((e) => e instanceof ApiError && e.status === 401);
  useEffect(() => {
    if (!isEnded || ended.current) return;
    ended.current = true;
    Alert.alert(t('staff.title'), t('staff.ended'));
    void signOut();
  });

  const refresh = () => Promise.all([tasks.refetch(), entries.refetch()]);
  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (tasks.data?.tasks ?? []).filter((x) => !q || x.customerName.toLowerCase().includes(q) || x.phone.includes(q));
  }, [tasks.data, search]);
  const all = tasks.data?.tasks ?? [];
  const total = all.reduce((sum, x) => sum + x.toCollect, 0);
  const waiting = (entries.data?.collections ?? []).filter((x) => x.status === 'pending').reduce((sum, x) => sum + x.amount, 0);

  const cancelEntry = (entry: Entry) => Alert.alert(
    t('staff.cancelEntry'),
    t('staff.cancelQuestion', { amount: rupees(entry.amount) }),
    [
      { text: t('staff.keep'), style: 'cancel' },
      {
        text: t('staff.cancelEntry'), style: 'destructive', onPress: async () => {
          try {
            await apiPostAuthed(`/api/staff/collections/${entry.id}/cancel`, {});
          } catch (e: any) {
            Alert.alert(t('staff.error'), e.message);
          }
          await refresh();
        },
      },
    ],
  );

  const active = tab === 'tasks' ? tasks : entries;

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>{t('staff.title')}</Text>
          <Text style={styles.subtitle} numberOfLines={1}>{tasks.data?.staffName ?? ' '}</Text>
        </View>
        <TouchableOpacity
          style={styles.headerBtn}
          onPress={() => { void setAppLanguage(lang === 'ta' ? 'en' : 'ta'); }}
          accessibilityRole="button"
          accessibilityLabel={t('login.changeLanguage')}
        >
          <Text style={styles.headerBtnText}>{lang === 'ta' ? 'EN' : 'தமிழ்'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.headerBtn}
          accessibilityRole="button"
          onPress={() => Alert.alert(t('staff.signOut'), t('staff.signOutQuestion'), [
            { text: t('staff.cancel'), style: 'cancel' },
            { text: t('staff.signOut'), style: 'destructive', onPress: () => { void signOut(); } },
          ])}
        >
          <Text style={styles.headerBtnText}>{t('staff.signOut')}</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.tabs}>
        {(['tasks', 'entries'] as const).map((key) => (
          <TouchableOpacity
            key={key}
            style={[styles.tab, tab === key && styles.tabActive]}
            onPress={() => { setTab(key); Haptics.selectionAsync(); }}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === key }}
          >
            <Text style={[styles.tabText, tab === key && styles.tabTextActive]} numberOfLines={1}>
              {t(key === 'tasks' ? 'staff.toCollect' : 'staff.entries')}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {active.isPending ? (
        <View style={styles.center}><ActivityIndicator size="large" color={Colors.primary} /></View>
      ) : active.isError && !active.data ? (
        <ErrorState onRetry={() => { void refresh(); }} retrying={active.isFetching} message={(active.error as Error).message} />
      ) : tab === 'tasks' ? (
        <FlatList
          data={list}
          keyExtractor={(x) => x.id}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={tasks.isRefetching} onRefresh={() => { void refresh(); }} tintColor={Colors.primary} />}
          ListHeaderComponent={(
            <View style={{ gap: 12 }}>
              {active.isError && <Text style={styles.stale}>{(active.error as Error).message}</Text>}
              <View style={styles.summary}>
                <Summary label={t('staff.total')} value={rupees(total)} />
                <Summary label={t('staff.waitingTotal')} value={rupees(waiting)} />
              </View>
              {all.length > 0 && (
                <TextInput
                  style={styles.input}
                  placeholder={t('staff.search')}
                  accessibilityLabel={t('staff.search')}
                  placeholderTextColor="#64748B"
                  value={search}
                  onChangeText={setSearch}
                  autoCorrect={false}
                  clearButtonMode="while-editing"
                />
              )}
            </View>
          )}
          ListEmptyComponent={(
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>{all.length ? t('staff.noMatch') : t('staff.emptyTitle')}</Text>
              {!all.length && <Text style={styles.muted}>{t('staff.emptyText')}</Text>}
            </View>
          )}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <View style={styles.row}>
                <Text style={[styles.name, { flex: 1 }]}>{item.customerName}</Text>
                <Text style={styles.amount}>{rupees(item.toCollect)}</Text>
              </View>
              <Text style={styles.muted}>
                {t('staff.instalment', { n: item.instalment })}
                {item.ticket ? ` · ${t('staff.ticket', { n: item.ticket })}` : ''}
                {` · ${t(`staff.status_${item.status}`)}`}
              </Text>
              <Text style={[styles.muted, item.daysOverdue > 0 && { color: '#B91C1C' }]}>
                {item.daysOverdue > 1
                  ? t('staff.overdue', { count: item.daysOverdue })
                  : item.daysOverdue === 1 ? t('staff.overdueOne') : t('staff.due', { date: formatDate(item.dueDate, lang) })}
              </Text>
              {!!item.address && <Text style={styles.muted}>{item.address}</Text>}
              {!!item.notes && <Text style={styles.muted}>{item.notes}</Text>}
              {item.awaiting > 0 && <Text style={styles.waiting}>{t('staff.waiting', { amount: rupees(item.awaiting) })}</Text>}
              <View style={styles.actions}>
                {!!item.phone && (
                  <TouchableOpacity
                    style={styles.secondary}
                    onPress={() => { Linking.openURL(`tel:+91${item.phone}`).catch(() => Alert.alert(item.customerName, item.phone)); }}
                    accessibilityRole="button"
                    accessibilityLabel={`${t('staff.call')} ${item.customerName}`}
                  >
                    <Text style={styles.secondaryText}>{t('staff.call')}</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity style={styles.secondary} onPress={() => setUpdating(item)} accessibilityRole="button">
                  <Text style={styles.secondaryText}>{t('staff.update')}</Text>
                </TouchableOpacity>
                {item.toCollect > 0 && (
                  <TouchableOpacity style={styles.primary} onPress={() => setCollecting(item)} accessibilityRole="button">
                    <Text style={styles.primaryText}>{t('staff.record')}</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          )}
        />
      ) : (
        <FlatList
          data={entries.data?.collections ?? []}
          keyExtractor={(x) => x.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={entries.isRefetching} onRefresh={() => { void refresh(); }} tintColor={Colors.primary} />}
          ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyTitle}>{t('staff.noEntries')}</Text></View>}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <View style={styles.row}>
                <Text style={[styles.name, { flex: 1 }]}>{item.customerName}</Text>
                <Text style={styles.amount}>{rupees(item.amount)}</Text>
              </View>
              <Text style={styles.muted}>
                {`${t('staff.instalment', { n: item.instalment })} · ${t(`staff.${item.method}`)} · ${formatDate(item.createdAt, lang)}`}
              </Text>
              {!!item.reference && <Text style={styles.muted}>{item.reference}</Text>}
              <Text style={[styles.entryStatus, { color: ENTRY_COLORS[item.status] }]}>{t(`staff.entry_${item.status}`)}</Text>
              {!!item.reason && <Text style={styles.muted}>{t('staff.reason', { reason: item.reason })}</Text>}
              {item.status === 'pending' && (
                <TouchableOpacity style={styles.cancelEntry} onPress={() => cancelEntry(item)} accessibilityRole="button">
                  <Text style={styles.cancelEntryText}>{t('staff.cancelEntry')}</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        />
      )}

      {collecting && <CollectModal task={collecting} onClose={() => setCollecting(null)} onSaved={refresh} />}
      {updating && <OutcomeModal task={updating} onClose={() => setUpdating(null)} onSaved={refresh} />}
    </SafeAreaView>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.summaryCard}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={styles.summaryValue} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
    </View>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]}>
          <Text style={styles.sheetTitle}>{title}</Text>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }}>{children}</ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Choices({ values, selected, onSelect, labelKey }: {
  values: readonly string[]; selected: string | null; onSelect: (value: string) => void; labelKey: (value: string) => string;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.choices}>
      {values.map((value) => (
        <TouchableOpacity
          key={value}
          style={[styles.choice, selected === value && styles.choiceActive]}
          onPress={() => onSelect(value)}
          accessibilityRole="radio"
          accessibilityState={{ checked: selected === value }}
        >
          <Text style={[styles.choiceText, selected === value && styles.choiceTextActive]}>{t(labelKey(value))}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function SheetButtons({ onClose, onSave, saving, disabled }: { onClose: () => void; onSave: () => void; saving: boolean; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <View style={styles.actions}>
      <TouchableOpacity style={styles.secondary} onPress={onClose} disabled={saving} accessibilityRole="button">
        <Text style={styles.secondaryText}>{t('staff.cancel')}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[styles.primary, (saving || disabled) && { opacity: 0.5 }]}
        onPress={onSave}
        disabled={saving || disabled}
        accessibilityRole="button"
      >
        {saving ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.primaryText}>{t('staff.save')}</Text>}
      </TouchableOpacity>
    </View>
  );
}

function CollectModal({ task, onClose, onSaved }: { task: Task; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const requestId = useRef(newRequestId()).current;

  const save = async (paise: number) => {
    setSaving(true);
    try {
      await apiPostAuthed('/api/staff/collections', { taskId: task.id, amount: paise, method, reference, notes, requestId });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void onSaved();
      // Close after the message: iOS drops an alert shown while a sheet closes.
      Alert.alert(t('staff.done'), t('staff.saved'), [{ text: t('common.ok', 'OK'), onPress: onClose }], { cancelable: false });
    } catch (e: any) {
      Alert.alert(t('staff.error'), e.message);
      void onSaved();
    } finally {
      setSaving(false);
    }
  };

  const check = () => {
    const paise = /^\d+(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : 0;
    if (paise <= 0 || paise > task.toCollect) {
      Alert.alert(t('staff.error'), t('staff.invalidAmount', { amount: rupees(task.toCollect) }));
      return;
    }
    if (method !== 'cash' && !reference.trim()) {
      Alert.alert(t('staff.error'), t('staff.needReference'));
      return;
    }
    Alert.alert(
      t('staff.confirmTitle'),
      t('staff.confirmText', { amount: rupees(paise), name: task.customerName, method: t(`staff.${method}`) }),
      [
        { text: t('staff.cancel'), style: 'cancel' },
        { text: t('staff.save'), onPress: () => { void save(paise); } },
      ],
    );
  };

  return (
    <Sheet title={task.customerName} onClose={saving ? () => undefined : onClose}>
      <Text style={styles.label}>{t('staff.amount')}</Text>
      <TextInput
        style={[styles.input, styles.amountInput]}
        accessibilityLabel={t('staff.amount')}
        keyboardType="decimal-pad"
        value={amount}
        onChangeText={(v) => setAmount(v.replace(/[^\d.]/g, ''))}
        maxLength={12}
        autoFocus
      />
      <TouchableOpacity style={styles.fill} onPress={() => setAmount(String(task.toCollect / 100))} accessibilityRole="button">
        <Text style={styles.secondaryText}>{t('staff.fullAmount', { amount: rupees(task.toCollect) })}</Text>
      </TouchableOpacity>
      <Text style={styles.label}>{t('staff.howPaid')}</Text>
      <Choices values={METHODS} selected={method} onSelect={setMethod} labelKey={(v) => `staff.${v}`} />
      {method !== 'cash' && (
        <>
          <Text style={styles.label}>{t('staff.reference')}</Text>
          <TextInput
            style={styles.input}
            accessibilityLabel={t('staff.reference')}
            value={reference}
            onChangeText={setReference}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={100}
          />
        </>
      )}
      <Text style={styles.label}>{t('staff.notes')}</Text>
      <TextInput style={styles.input} accessibilityLabel={t('staff.notes')} value={notes} onChangeText={setNotes} maxLength={300} />
      <Text style={styles.muted}>{t('staff.explain')}</Text>
      <SheetButtons onClose={onClose} onSave={check} saving={saving} />
    </Sheet>
  );
}

function OutcomeModal({ task, onClose, onSaved }: { task: Task; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<string | null>(OUTCOMES.includes(task.status as any) ? task.status : null);
  const [notes, setNotes] = useState(task.notes);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await apiPostAuthed(`/api/staff/tasks/${task.id}/status`, { status, notes });
      onClose();
      await onSaved();
    } catch (e: any) {
      Alert.alert(t('staff.error'), e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet title={t('staff.visitTitle')} onClose={saving ? () => undefined : onClose}>
      <Text style={styles.muted}>{task.customerName}</Text>
      <Choices values={OUTCOMES} selected={status} onSelect={setStatus} labelKey={(v) => `staff.status_${v}`} />
      <Text style={styles.label}>{t('staff.notes')}</Text>
      <TextInput style={styles.input} accessibilityLabel={t('staff.notes')} value={notes} onChangeText={setNotes} maxLength={500} />
      <SheetButtons onClose={onClose} onSave={() => { void save(); }} saving={saving} disabled={!status} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: '#FFFFFF' },
  title: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 19, color: '#0B1C30' },
  subtitle: { fontFamily: 'Inter_400Regular', fontSize: 13, color: '#475569' },
  headerBtn: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  headerBtnText: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: Colors.primary },
  tabs: { flexDirection: 'row', backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' },
  tab: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabActive: { borderBottomColor: Colors.primary },
  tabText: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: '#64748B' },
  tabTextActive: { color: Colors.primary },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 16, gap: 12, paddingBottom: 40 },
  stale: { fontFamily: 'Inter_500Medium', fontSize: 13, color: '#B91C1C' },
  summary: { flexDirection: 'row', gap: 12 },
  summaryCard: { flex: 1, padding: 14, borderRadius: 14, backgroundColor: '#FFFFFF', ...Shadows.subtle },
  summaryLabel: { fontFamily: 'Inter_500Medium', fontSize: 12, color: '#475569' },
  summaryValue: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 20, color: '#0B1C30', marginTop: 4 },
  empty: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 6 },
  emptyTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#0B1C30', textAlign: 'center' },
  card: { padding: 16, borderRadius: 16, backgroundColor: '#FFFFFF', gap: 4, ...Shadows.subtle },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  name: { fontFamily: 'Inter_600SemiBold', fontSize: 16, color: '#0B1C30' },
  amount: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 17, color: '#0B1C30' },
  muted: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 20, color: '#475569' },
  waiting: { fontFamily: 'Inter_500Medium', fontSize: 13, color: '#B45309' },
  entryStatus: { fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  primary: { flexGrow: 1, minHeight: 46, paddingHorizontal: 16, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.primary },
  primaryText: { fontFamily: 'Inter_700Bold', fontSize: 14, color: '#FFFFFF' },
  secondary: { minHeight: 46, paddingHorizontal: 16, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#CBD5E1' },
  secondaryText: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: Colors.primary },
  cancelEntry: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  cancelEntryText: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#B91C1C' },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(11,28,48,0.45)' },
  sheet: { maxHeight: '90%', padding: 20, gap: 14, backgroundColor: '#FFFFFF', borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  sheetTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 20, color: '#0B1C30' },
  label: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#334155' },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 12, paddingHorizontal: 14, fontSize: 16, color: '#0B1C30', backgroundColor: '#FFFFFF' },
  amountInput: { fontSize: 22, minHeight: 56 },
  fill: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { minHeight: 46, paddingHorizontal: 16, borderRadius: 12, justifyContent: 'center', borderWidth: 1, borderColor: '#CBD5E1' },
  choiceActive: { borderColor: Colors.primary, backgroundColor: '#E8F5FA' },
  choiceText: { fontFamily: 'Inter_500Medium', fontSize: 14, color: '#334155' },
  choiceTextActive: { fontFamily: 'Inter_600SemiBold', color: Colors.primary },
});
