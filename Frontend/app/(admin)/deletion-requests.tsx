import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import Svg, { Path } from 'react-native-svg';
import { ErrorState } from '../../components/ErrorState';
import { apiPostAdmin } from '../../lib/api';
import { Colors, Shadows } from '../../lib/constants';
import { useAdminParentBack } from '../../lib/hooks/admin/useAdminParentBack';
import { supabase } from '../../lib/supabase';

type DeletionRequest = {
  id: string;
  customer_id: string;
  full_name: string;
  phone: string;
  deletion_requested_at: string;
  chit_members: { bid_status: string; chit_groups: { name: string; status: string } | null }[];
};

const QUERY_KEY = ['admin', 'deletion-requests'];

/** Customers who asked for their account to be deleted and are still waiting. */
export default function DeletionRequestsScreen() {
  const handleBack = useAdminParentBack('/(admin)/settings');
  const queryClient = useQueryClient();

  const { data = [], isLoading, isRefetching, error, refetch } = useQuery<DeletionRequest[]>({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const { data: rows, error: loadError } = await supabase
        .from('customers')
        .select('id, customer_id, full_name, phone, deletion_requested_at, chit_members(bid_status, chit_groups(name, status))')
        .not('deletion_requested_at', 'is', null)
        .is('deletion_processed_at', null)
        .order('deletion_requested_at', { ascending: true });
      if (loadError) throw loadError;
      return (rows ?? []) as unknown as DeletionRequest[];
    },
    staleTime: 0,
  });

  const { mutate: process, isPending, variables } = useMutation({
    mutationFn: (request: DeletionRequest) => apiPostAdmin('/api/account/process-deletion', { customerId: request.id }),
    onSuccess: (_result, request) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      queryClient.invalidateQueries({ queryKey: ['admin'] });
      Alert.alert('Account deleted', `${request.full_name}'s login and personal details were removed. Their chit and payment records were kept.`);
    },
    onError: (e: Error) => Alert.alert('Could not delete account', e.message),
  });

  const confirm = (request: DeletionRequest, activeGroups: string[]) => {
    Alert.alert(
      `Delete ${request.full_name}'s account?`,
      (activeGroups.length
        ? `They are still in ${activeGroups.join(', ')}. Settle anything owed first.\n\n`
        : '')
        + 'Their login, name, phone, address and ID details are erased for good. Chit and payment records stay. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete account', style: 'destructive', onPress: () => process(request) },
      ],
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.appBar}>
        <TouchableOpacity onPress={handleBack} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back to settings">
          <Svg width={24} height={24} viewBox="0 0 24 24" fill={Colors.primary}>
            <Path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" />
          </Svg>
        </TouchableOpacity>
        <Text style={styles.title}>Deletion Requests</Text>
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={Colors.primary} />}
      >
        {isLoading ? (
          <ActivityIndicator size="large" color={Colors.primary} style={{ marginTop: 48 }} />
        ) : error ? (
          <ErrorState onRetry={() => { void refetch(); }} retrying={isRefetching} />
        ) : data.length === 0 ? (
          <Text style={styles.empty}>No customers are waiting for their account to be deleted.</Text>
        ) : data.map((request) => {
          const activeGroups = request.chit_members
            .filter((m) => ['active', 'bidding'].includes(m.bid_status) && m.chit_groups?.status !== 'completed')
            .map((m) => m.chit_groups?.name || 'a chit group');
          const busy = isPending && variables?.id === request.id;
          return (
            <View key={request.id} style={styles.card}>
              <Text style={styles.name}>{request.full_name}</Text>
              <Text style={styles.meta}>{request.customer_id} · {request.phone}</Text>
              <Text style={styles.meta}>
                Asked on {new Date(request.deletion_requested_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
              </Text>
              {activeGroups.length > 0 && (
                <Text style={styles.warning}>Still active in: {activeGroups.join(', ')}</Text>
              )}
              <TouchableOpacity
                style={[styles.deleteBtn, isPending && { opacity: 0.6 }]}
                disabled={isPending}
                onPress={() => confirm(request, activeGroups)}
                accessibilityRole="button"
              >
                {busy ? <ActivityIndicator color="#B91C1C" /> : <Text style={styles.deleteText}>Delete account</Text>}
              </TouchableOpacity>
            </View>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  appBar: {
    height: 64, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12,
    backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#F1F5F9',
  },
  backBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  title: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 20, color: '#0B1C30' },
  scroll: { padding: 20, gap: 14, paddingBottom: 120 },
  empty: { fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 22, color: '#475569', textAlign: 'center', marginTop: 48 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 18, gap: 4, borderWidth: 1, borderColor: '#F1F5F9', ...Shadows.subtle },
  name: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 17, color: '#0B1C30' },
  meta: { fontFamily: 'Inter_400Regular', fontSize: 14, color: '#475569' },
  warning: { fontFamily: 'Inter_500Medium', fontSize: 14, color: '#B45309', marginTop: 4 },
  deleteBtn: { minHeight: 48, marginTop: 12, borderRadius: 12, borderWidth: 1, borderColor: '#FECACA', backgroundColor: '#FEF2F2', alignItems: 'center', justifyContent: 'center' },
  deleteText: { fontFamily: 'Inter_700Bold', fontSize: 15, color: '#B91C1C' },
});
