import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert } from 'react-native';
import i18n from '../i18n';
import { supabase } from '../supabase';

/**
 * Toggle a reminder for an upcoming auction.
 * If the reminder exists → delete it (cancel reminder)
 * If it doesn't exist → insert it (set reminder)
 */
export function useToggleReminder() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      auctionId,
      hasReminder,
    }: {
      auctionId: string;
      hasReminder: boolean;
    }) => {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) throw new Error(i18n.t('errors.notAuthenticated'));

      if (hasReminder) {
        // Cancel reminder
        const { error } = await supabase
          .from('auction_reminders')
          .delete()
          .eq('auction_id', auctionId)
          .eq('user_id', user.id);
        if (error) throw new Error(error.message);
      } else {
        // Set reminder
        const { error } = await supabase
          .from('auction_reminders')
          .insert({ auction_id: auctionId, user_id: user.id });
        // 23505: already set, e.g. by a double tap. That is what was asked for.
        if (error && error.code !== '23505') throw new Error(error.message);
      }
    },
    onSuccess: () => {
      // Refetch auctions so reminder state updates immediately
      queryClient.invalidateQueries({ queryKey: ['upcoming-auctions'] });
    },
    onError: (error: Error) => {
      console.warn('Reminder change failed:', error.message);
      Alert.alert(i18n.t('common.error'), i18n.t('errors.actionFailed'));
    },
  });
}
