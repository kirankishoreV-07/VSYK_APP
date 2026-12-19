import { useState, useEffect } from 'react';
import { View, ScrollView, TouchableOpacity, StyleSheet, Alert, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LocalizedText as Text } from '../../components/LocalizedText';
import { ErrorState } from '../../components/ErrorState';
import { useRouter } from 'expo-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Svg, { Path } from 'react-native-svg';
import * as Haptics from 'expo-haptics';
import { supabase } from '../../lib/supabase';
import { Colors, Shadows } from '../../lib/constants';
import { formatPaise } from '../../lib/hooks/useDashboard';
import { useParentBack } from '../../lib/hooks/useParentBack';
import { apiPostAuthed } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import { MaterialCommunityIcons } from '@expo/vector-icons';

type FilterKey = 'short' | 'high_return' | 'all';

type ChitGroup = {
  id: string; name: string; value: number;
  duration_months: number; monthly_installment: number; status: string;
};

/** Transparent, rule-based fit labels — not a score, not "AI". Each label
 * states the real fact it's based on so nothing is presented as inferred. */
function fitLabels(g: ChitGroup, filter: FilterKey): string[] {
  const labels: string[] = [];
  if (g.duration_months <= 12) labels.push('shortTenure');
  if (g.value >= 500000) labels.push('highValue');
  if (filter === 'short' && g.duration_months <= 12) labels.push('matchesFilter');
  if (filter === 'high_return' && g.value >= 500000) labels.push('matchesFilter');
  return labels;
}

function sortWeight(g: ChitGroup, filter: FilterKey): number {
  if (filter === 'short') return g.duration_months <= 12 ? 1 : 0;
  if (filter === 'high_return') return g.value >= 500000 ? 1 : 0;
  return 0;
}

/** Illustrative payout range, not a fake-precise figure — the real payout
 * depends on auction bidding and is never knowable in advance. */
function payoutRange(value: number): { low: number; high: number } {
  return { low: Math.round(value * 0.85), high: Math.round(value * 0.95) };
}

import { useMemberSession } from '../../lib/MemberSessionContext';

function useAvailableChits() {
  const { memberId } = useMemberSession();
  return useQuery<ChitGroup[]>({
    queryKey: ['available-chits', memberId],
    queryFn: async () => {
      if (!memberId) return [];
      
      // Get groups the member is NOT already in
      const { data: mine, error: mineError } = await supabase.from('chit_members').select('chit_group_id').eq('customer_id', memberId);
      if (mineError) throw mineError;
      const joined = (mine ?? []).map((m: any) => m.chit_group_id);
      
      let q = supabase.from('chit_groups').select('id, name, value, duration_months, monthly_installment, status').eq('status', 'active').order('value', { ascending: false });
      if (joined.length > 0) q = q.not('id', 'in', `(${joined.join(',')})`);
      
      const { data, error } = await q.limit(10);
      if (error) throw error;
      return (data ?? []) as ChitGroup[];
    },
    enabled: !!memberId,
  });
}

function useJoinChit() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { memberId } = useMemberSession();

  return useMutation({
    mutationFn: async (chitGroupId: string) => {
      if (!memberId) throw new Error(t('errors.notAuthenticated'));
      
      return apiPostAuthed<{
        ok: boolean;
        memberId: string;
        notification: string;
        notificationMessage: string;
      }>('/api/memberships/join', { groupId: chitGroupId });
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ['active-chits'] });
      qc.invalidateQueries({ queryKey: ['available-chits'] });
      qc.invalidateQueries({ queryKey: ['dashboard-stats'] });
      Alert.alert(t('join.joinedTitle'), result.notificationMessage);
    },
    onError: (e: Error) => Alert.alert(t('common.error'), e.message),
  });
}

const FILTERS: { key: FilterKey; icon: keyof typeof MaterialCommunityIcons.glyphMap }[] = [
  { key: 'short', icon: 'calendar-range' },
  { key: 'high_return', icon: 'trending-up' },
  { key: 'all', icon: 'filter-variant' },
];

export default function JoinChitScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const handleBack = useParentBack('/(tabs)/chits');
  const [filter, setFilter] = useState<FilterKey>('short');
  const queryClient = useQueryClient();
  const { data: chits, isLoading, isRefetching, error, refetch } = useAvailableChits();
  const { mutate: joinChit, isPending } = useJoinChit();

  useEffect(() => {
    const invalidate = () => {
      queryClient.invalidateQueries({ queryKey: ['available-chits'] });
      queryClient.invalidateQueries({ queryKey: ['active-chits'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
    };

    const channel = supabase
      .channel('member-join-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chit_groups' }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chit_members' }, invalidate)
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [queryClient]);

  const sorted = [...(chits ?? [])].sort((a, b) => sortWeight(b, filter) - sortWeight(a, filter));

  const handleJoin = (chit: ChitGroup) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    Alert.alert(
      t('join.confirmTitle'),
      t('join.confirmMessage', { name: chit.name, amount: formatPaise(chit.monthly_installment), months: chit.duration_months }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.join'), style: 'default', onPress: () => joinChit(chit.id) },
      ]
    );
  };

  return (
    <SafeAreaView style={s.safe} edges={['top']}>
      <View style={s.appBar}>
        <TouchableOpacity onPress={() => { Haptics.selectionAsync(); handleBack(); }} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }} accessibilityRole="button" accessibilityLabel={t('common.backToChits')}>
          <Svg width={24} height={24} viewBox="0 0 24 24" fill={Colors.primary}><Path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" /></Svg>
        </TouchableOpacity>
        <Text style={s.appBarTitle}>{t('join.title')}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView
        contentContainerStyle={s.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={Colors.primary} />}
      >
        {/* Header */}
        <View style={s.aiHeader}>
          <View style={s.aiIconRow}>
            <View style={s.aiIcon}>
              <MaterialCommunityIcons name="clipboard-search-outline" size={20} color={Colors.primary} />
            </View>
            <Text style={s.aiLabel}>{t('join.recommended')}</Text>
          </View>
          <Text style={s.heroTitle}>{t('join.availableGroups')}</Text>
          <Text style={s.heroSub}>{t('join.availableGroupsHelp')}</Text>
        </View>

        {/* Filter Chips */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.filterRow}>
          {FILTERS.map(f => (
            <TouchableOpacity key={f.key} style={[s.chip, filter === f.key && s.chipActive]}
              onPress={() => { Haptics.selectionAsync(); setFilter(f.key); }} activeOpacity={0.8}>
              <MaterialCommunityIcons name={f.icon} size={16} color={filter === f.key ? '#FFFFFF' : '#64748B'} />
              <Text style={[s.chipTxt, filter === f.key && s.chipTxtActive]}>{t(`join.filters.${f.key}`)}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        {/* Cards */}
        <Text style={s.sectionTitle}>{t('join.bestForYou')}</Text>

        {isLoading ? (
          <View style={{ alignItems: 'center', paddingVertical: 40 }}>
            <ActivityIndicator color={Colors.primary} size="large" />
          </View>
        ) : error ? (
          <ErrorState onRetry={() => { void refetch(); }} retrying={isRefetching} />
        ) : sorted.length === 0 ? (
          <View style={s.empty}>
            <MaterialCommunityIcons name="check-decagram-outline" size={36} color={Colors.secondary} />
            <Text style={s.emptyTitle}>{t('join.allJoined')}</Text>
            <Text style={s.emptySub}>{t('join.checkLater')}</Text>
          </View>
        ) : (
          sorted.map((chit, idx) => {
            const labels = fitLabels(chit, filter);
            const isTop = idx === 0 && sortWeight(chit, filter) > 0;
            const range = payoutRange(chit.value);
            return (
              <View key={chit.id} style={[s.card, isTop && s.cardTop]}>
                {/* Fit labels — plain facts, not a score */}
                {labels.length > 0 && (
                  <View style={s.fitLabelRow}>
                    {labels.map((label) => (
                      <View key={label} style={[s.fitChip, isTop && s.fitChipTop]}>
                        <Text style={[s.fitChipText, isTop && s.fitChipTextTop]}>{t(`join.labels.${label}`)}</Text>
                      </View>
                    ))}
                  </View>
                )}

                {/* Header */}
                <Text style={s.cardCategory}>{chit.name.toUpperCase().substring(0, 20)}</Text>
                <Text style={s.cardValue}>{t('join.totalValue', { amount: formatPaise(chit.value) })}</Text>

                {/* Stats */}
                <View style={s.statsGrid}>
                  <View style={s.statCol}>
                    <Text style={s.statLabel}>{t('join.tenure')}</Text>
                    <Text style={s.statVal}>{t('common.monthCount', { count: chit.duration_months })}</Text>
                  </View>
                  <View style={s.statCol}>
                    <Text style={s.statLabel}>{t('join.illustrativePayout')}</Text>
                    <Text style={s.statVal}>{formatPaise(range.low)}–{formatPaise(range.high)}</Text>
                  </View>
                  <View style={s.statCol}>
                    <Text style={s.statLabel}>{t('join.monthly')}</Text>
                    <Text style={s.statVal}>{formatPaise(chit.monthly_installment)}</Text>
                  </View>
                </View>

                {/* CTA */}
                <TouchableOpacity
                  style={[s.joinBtn, isTop && s.joinBtnPrimary]}
                  onPress={() => handleJoin(chit)}
                  disabled={isPending}
                  activeOpacity={0.85}
                >
                  {isPending
                    ? <ActivityIndicator color={isTop ? Colors.primary : Colors.primary} size="small" />
                    : <Text style={[s.joinTxt, isTop && s.joinTxtPrimary]}>{t('join.joinThisChit')}</Text>
                  }
                </TouchableOpacity>
              </View>
            );
          })
        )}

        {/* Explanation */}
        <View style={s.aiCard}>
          <View style={s.aiCardIcon}>
            <MaterialCommunityIcons name="information-outline" size={22} color={Colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.aiCardTitle}>{t('join.orderingTitle')}</Text>
            <Text style={s.aiCardSub}>{t('join.orderingHelp')}</Text>
          </View>
        </View>

        <View style={{ height: 100 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F8FAFC' },
  appBar: { height: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, backgroundColor: 'rgba(255,255,255,0.92)', borderBottomWidth: 1, borderBottomColor: 'rgba(226,232,240,0.5)', ...Shadows.subtle },
  appBarTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 18, color: '#0B1C30' },
  scroll: { paddingHorizontal: 20, paddingTop: 16, gap: 16 },

  aiHeader: { gap: 6 },
  aiIconRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  aiIcon: { width: 32, height: 32, borderRadius: 16, backgroundColor: Colors.secondary, alignItems: 'center', justifyContent: 'center' },
  aiLabel: { fontFamily: 'Inter_700Bold', fontSize: 11, color: Colors.secondary, letterSpacing: 1 },
  heroTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 26, color: '#0B1C30', letterSpacing: -0.5 },
  heroSub: { fontFamily: 'Inter_400Regular', fontSize: 14, color: '#64748B', lineHeight: 21 },

  filterRow: { gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 100, backgroundColor: '#FFF', borderWidth: 1, borderColor: '#E2E8F0' },
  chipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  chipTxt: { fontFamily: 'Inter_600SemiBold', fontSize: 12, color: '#64748B' },
  chipTxtActive: { color: '#FFF' },

  sectionTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 18, color: '#0B1C30' },

  card: { backgroundColor: '#FFF', borderRadius: 20, padding: 18, gap: 12, borderWidth: 1, borderColor: '#F1F5F9', position: 'relative', overflow: 'hidden', ...Shadows.subtle },
  cardTop: { borderColor: Colors.secondary, borderWidth: 2 },
  fitLabelRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  fitChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 100, backgroundColor: '#F1F5F9' },
  fitChipTop: { backgroundColor: 'rgba(1,120,158,0.12)' },
  fitChipText: { fontFamily: 'Inter_600SemiBold', fontSize: 10, color: '#64748B' },
  fitChipTextTop: { color: Colors.secondary },
  cardCategory: { fontFamily: 'Inter_600SemiBold', fontSize: 10, color: Colors.primary, letterSpacing: 1, textTransform: 'uppercase' },
  cardValue: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 22, color: '#0B1C30', letterSpacing: -0.5 },

  statsGrid: { flexDirection: 'row', gap: 0 },
  statCol: { flex: 1, gap: 2 },
  statLabel: { fontFamily: 'Inter_600SemiBold', fontSize: 9, color: '#94A3B8', letterSpacing: 0.8, textTransform: 'uppercase' },
  statVal: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: '#0B1C30' },

  joinBtn: { width: '100%', paddingVertical: 13, borderRadius: 14, alignItems: 'center', backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0' },
  joinBtnPrimary: { backgroundColor: Colors.secondary, borderColor: Colors.secondary },
  joinTxt: { fontFamily: 'Inter_700Bold', fontSize: 13, color: '#64748B', letterSpacing: 0.5, textTransform: 'uppercase' },
  joinTxtPrimary: { color: Colors.primary },

  aiCard: { backgroundColor: 'rgba(1,120,158,0.05)', borderRadius: 20, padding: 16, flexDirection: 'row', gap: 14, borderWidth: 1, borderColor: 'rgba(1,120,158,0.1)' },
  aiCardIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: Colors.secondary, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  aiCardTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 15, color: '#0B1C30', marginBottom: 4 },
  aiCardSub: { fontFamily: 'Inter_400Regular', fontSize: 13, color: '#64748B', lineHeight: 20 },

  empty: { alignItems: 'center', gap: 8, paddingVertical: 40 },
  emptyTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 18, color: Colors.primary },
  emptySub: { fontFamily: 'Inter_400Regular', fontSize: 13, color: '#94A3B8' },
});
