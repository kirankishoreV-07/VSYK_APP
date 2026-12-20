import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Alert, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { AdminHeader, ListRow, Section, type IconName } from '../../components/admin/ui';
import { useAdminParentBack } from '../../lib/hooks/admin/useAdminParentBack';
import * as Haptics from 'expo-haptics';
import { supabase } from '../../lib/supabase';
import { Colors, Shadows } from '../../lib/constants';

const MENU: { title: string; detail: string; icon: IconName; href: string }[] = [
  { title: 'Reports & Analytics', detail: 'Collections, dividends and PDF reports', icon: 'chart-box-outline', href: '/(admin)/reports' },
  { title: 'Collections Follow-ups', detail: 'Customers with unpaid dues', icon: 'phone-in-talk-outline', href: '/(admin)/collections/followups' },
  { title: 'Staff Collections to Confirm', detail: 'Money reported by your staff', icon: 'cash-check', href: '/(admin)/collections/approvals' },
  { title: 'Staff and logins', detail: 'Add staff, set passwords, remove access', icon: 'badge-account-outline', href: '/(admin)/collections/followups?staff=1' },
  { title: 'Account Deletion Requests', detail: 'Customers who asked to be deleted', icon: 'account-remove-outline', href: '/(admin)/deletion-requests' },
];

export default function AdminSettings() {
  const router = useRouter();
  const handleBack = useAdminParentBack('/(admin)/dashboard');
  const queryClient = useQueryClient();
  const [adminName, setAdminName] = useState('Administrator');
  const [refreshing, setRefreshing] = useState(false);

  const loadAdminIdentity = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data } = await supabase
      .from('admin_users')
      .select('full_name')
      .eq('id', user.id)
      .maybeSingle();
    if (data?.full_name) setAdminName(data.full_name);
  }, []);

  useEffect(() => {
    let active = true;
    if (active) void loadAdminIdentity();
    return () => { active = false; };
  }, [loadAdminIdentity]);

  const handleLogout = async () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    Alert.alert(
      "Logout",
      "Are you sure you want to log out of the Admin portal?",
      [
        { text: "Cancel", style: "cancel" },
        { 
          text: "Logout", 
          style: "destructive",
          onPress: async () => {
            // Local sign-out works even with no connection.
            await supabase.auth.signOut({ scope: 'local' });
            queryClient.clear();
            router.replace('/(auth)/login');
          }
        }
      ]
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <AdminHeader title="Settings" onBack={handleBack} backLabel="Back to home" />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await loadAdminIdentity();
              setRefreshing(false);
            }}
            tintColor={Colors.primary}
          />
        }
      >
        
        {/* Profile / Admin Info */}
        <View style={styles.profileSection}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{adminName.slice(0, 2).toUpperCase()}</Text>
          </View>
          <View>
            <Text style={styles.adminName}>{adminName}</Text>
            <Text style={styles.adminRole}>Administrator</Text>
          </View>
        </View>

        <Section title="Management">
          {MENU.map((item, index) => (
            <ListRow
              key={item.href}
              icon={item.icon}
              title={item.title}
              detail={item.detail}
              onPress={() => { Haptics.selectionAsync(); router.push((item.href + (item.href.includes('?') ? `&at=${Date.now()}` : '')) as any); }}
              last={index === MENU.length - 1}
            />
          ))}
        </Section>
        <Section title="Account">
          <ListRow icon="logout" title="Logout" detail="Sign out on this phone" onPress={handleLogout} last />
        </Section>

      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  appBar: {
    height: 64,
    justifyContent: 'center',
    paddingHorizontal: 20,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  appBarLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatarContainerHeader: {
    width: 32,
    height: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarHeader: { width: '100%', height: '100%' },
  appBarTitle: {
    fontFamily: 'SpaceGrotesk_700Bold',
    fontSize: 24,
    color: '#0B1C30',
    letterSpacing: -0.5,
  },
  scrollContent: {
    padding: 16,
    gap: 20,
    paddingBottom: 100,
  },
  profileSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    backgroundColor: '#FFFFFF',
    padding: 20,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    ...Shadows.subtle,
  },
  avatar: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#01789E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontFamily: 'SpaceGrotesk_700Bold',
    fontSize: 20,
    color: '#FFFFFF',
  },
  adminName: {
    fontFamily: 'Inter_700Bold',
    fontSize: 18,
    color: '#0B1C30',
  },
  adminRole: {
    fontFamily: 'Inter_500Medium',
    fontSize: 14,
    color: '#64748B',
    marginTop: 2,
  },
  sectionHeader: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 12,
    color: '#94A3B8',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 12,
    marginLeft: 4,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    marginBottom: 24,
  },
  menuItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuText: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 16,
    color: '#0B1C30',
  },
});
