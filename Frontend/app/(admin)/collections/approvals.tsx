import { useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import ReportExport from '../../../components/ReportExport';
import { ErrorState } from '../../../components/ErrorState';
import { AdminHeader, Chips } from '../../../components/admin/ui';
import { CollectionTabs } from '../../../components/admin/CollectionTabs';
import { apiPostAdmin } from '../../../lib/api';
import { Colors, Shadows } from '../../../lib/constants';
import { useAdminParentBack } from '../../../lib/hooks/admin/useAdminParentBack';
import { supabase } from '../../../lib/supabase';

type StaffCollection = {
  id: string; chit_member_id: string; amount: number; payment_method: string; reference: string | null; notes: string | null;
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled'; review_reason: string | null; created_at: string;
  staff_members: { full_name: string } | null;
  payment_schedules: { month_number: number } | null;
  chit_members: { customers: { full_name: string; phone: string } | null; chit_groups: { name: string } | null } | null;
};

const METHOD: Record<string, string> = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank transfer', cheque: 'Cheque' };
const COLOR = { pending: '#B45309', confirmed: '#15803D', rejected: '#B91C1C', cancelled: '#64748B' };
const exact = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** Money reported by staff. The instalment is marked paid only on Confirm. */
export default function StaffCollectionsScreen() {
  const handleBack = useAdminParentBack('/(admin)/collections/followups');
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'pending' | 'reviewed'>('pending');
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const { data = [], isLoading, isRefetching, error, refetch } = useQuery<StaffCollection[]>({
    queryKey: ['admin', 'staff-collections', tab],
    queryFn: async () => {
      const query = supabase.from('staff_collections').select(`
        id, chit_member_id, amount, payment_method, reference, notes, status, review_reason, created_at,
        staff_members ( full_name ), payment_schedules ( month_number ),
        chit_members ( customers ( full_name, phone ), chit_groups ( name ) )
      `);
      const { data: rows, error: loadError } = await (tab === 'pending'
        ? query.eq('status', 'pending').order('created_at', { ascending: true })
        : query.neq('status', 'pending').order('created_at', { ascending: false })).limit(300);
      if (loadError) throw loadError;
      return (rows ?? []) as unknown as StaffCollection[];
    },
    staleTime: 0,
    refetchInterval: 30_000,
  });

  const { mutate: review, isPending, variables } = useMutation({
    mutationFn: (v: { row: StaffCollection; confirm: boolean; reason?: string }) =>
      apiPostAdmin(`/api/admin/staff-collections/${v.row.id}/review`, { confirm: v.confirm, reason: v.reason }),
    onSuccess: () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setRejecting(null);
      setReason('');
    },
    onError: (e: Error) => Alert.alert('Could not save', e.message),
    // Balances appear on most admin screens, so reload everything.
    onSettled: () => queryClient.invalidateQueries(),
  });

  const confirm = (row: StaffCollection) => Alert.alert(
    `Confirm ${exact(row.amount)}?`,
    `Confirm only after the office has received this money from ${row.staff_members?.full_name ?? 'the staff member'}. It will be recorded as paid for ${row.chit_members?.customers?.full_name ?? 'the customer'}.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Money received', onPress: () => review({ row, confirm: true }) },
    ],
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AdminHeader title="Collections" subtitle="Confirm money your staff collected" onBack={handleBack} backLabel="Back to follow-ups" />
      <CollectionTabs active="approvals" pending={tab === 'pending' ? data.length : 0} />

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={Colors.primary} />}
        >
          <Chips active={tab} onChange={setTab} options={[{ key: 'pending', label: 'To confirm' }, { key: 'reviewed', label: 'Done' }]} />
          {isLoading ? (
            <ActivityIndicator size="large" color={Colors.primary} style={{ marginTop: 48 }} />
          ) : error ? (
            <ErrorState onRetry={() => { void refetch(); }} retrying={isRefetching} />
          ) : data.length === 0 ? (
            <Text style={styles.empty}>{tab === 'pending' ? 'No staff collections are waiting for you.' : 'Nothing has been reviewed yet.'}</Text>
          ) : data.map((row) => {
            const busy = isPending && variables?.row.id === row.id;
            return (
              <View key={row.id} style={styles.card}>
                <View style={styles.row}>
                  <Text style={[styles.name, { flex: 1 }]}>{row.chit_members?.customers?.full_name ?? 'Customer'}</Text>
                  <Text style={styles.name}>{exact(row.amount)}</Text>
                </View>
                <Text style={styles.meta}>{row.chit_members?.chit_groups?.name} · Instalment {row.payment_schedules?.month_number}</Text>
                <Text style={styles.meta}>{METHOD[row.payment_method]}{row.reference ? ` · Ref ${row.reference}` : ''}</Text>
                <Text style={styles.meta}>
                  Collected by {row.staff_members?.full_name} · {new Date(row.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
                </Text>
                {!!row.notes && <Text style={styles.meta}>Note: {row.notes}</Text>}
                {row.status !== 'pending' ? (
                  <>
                  <Text style={[styles.status, { color: COLOR[row.status] }]}>
                    {row.status[0].toUpperCase() + row.status.slice(1)}{row.review_reason ? ` · ${row.review_reason}` : ''}
                  </Text>
                  {row.status === 'confirmed' && !!row.payment_schedules && (
                    <ReportExport admin membershipId={row.chit_member_id} cycle={row.payment_schedules.month_number} />
                  )}
                  </>
                ) : rejecting === row.id ? (
                  <View style={{ gap: 8, marginTop: 8 }}>
                    <TextInput
                      style={styles.input}
                      placeholder="Why are you rejecting this?"
                      accessibilityLabel="Reason for rejecting"
                      placeholderTextColor="#64748B"
                      value={reason}
                      onChangeText={setReason}
                      maxLength={300}
                      autoFocus
                    />
                    <View style={styles.row}>
                      <TouchableOpacity style={styles.secondary} disabled={isPending} onPress={() => { setRejecting(null); setReason(''); }} accessibilityRole="button">
                        <Text style={styles.secondaryText}>Cancel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.reject, (isPending || !reason.trim()) && { opacity: 0.5 }]}
                        disabled={isPending || !reason.trim()}
                        onPress={() => review({ row, confirm: false, reason: reason.trim() })}
                        accessibilityRole="button"
                      >
                        {busy ? <ActivityIndicator color="#B91C1C" /> : <Text style={styles.rejectText}>Reject entry</Text>}
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : (
                  <View style={[styles.row, { marginTop: 8 }]}>
                    <TouchableOpacity style={styles.secondary} disabled={isPending} onPress={() => { setRejecting(row.id); setReason(''); }} accessibilityRole="button">
                      <Text style={styles.secondaryText}>Reject</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.primary, isPending && { opacity: 0.6 }]} disabled={isPending} onPress={() => confirm(row)} accessibilityRole="button">
                      {busy ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.primaryText}>Confirm</Text>}
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            );
          })}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const button = { flex: 1, minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' } as const;
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  scroll: { padding: 16, gap: 12, paddingBottom: 120 },
  empty: { fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 22, color: '#475569', textAlign: 'center', marginTop: 48 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16, gap: 4, ...Shadows.subtle },
  row: { flexDirection: 'row', gap: 10 },
  name: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 17, color: '#0B1C30' },
  meta: { fontFamily: 'Inter_400Regular', fontSize: 13.5, lineHeight: 20, color: '#475569' },
  status: { fontFamily: 'Inter_600SemiBold', fontSize: 13.5, marginTop: 4 },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 12, paddingHorizontal: 14, fontSize: 15, color: '#0B1C30' },
  primary: { ...button, backgroundColor: Colors.primary },
  primaryText: { fontFamily: 'Inter_700Bold', fontSize: 15, color: '#FFFFFF' },
  secondary: { ...button, borderWidth: 1, borderColor: '#CBD5E1' },
  secondaryText: { fontFamily: 'Inter_600SemiBold', fontSize: 15, color: Colors.primary },
  reject: { ...button, borderWidth: 1, borderColor: '#FECACA', backgroundColor: '#FEF2F2' },
  rejectText: { fontFamily: 'Inter_700Bold', fontSize: 15, color: '#B91C1C' },
});
