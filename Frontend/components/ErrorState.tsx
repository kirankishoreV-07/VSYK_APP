import { ActivityIndicator, StyleSheet, TouchableOpacity, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Colors } from '../lib/constants';
import { LocalizedText as Text } from './LocalizedText';

interface ErrorStateProps {
  onRetry: () => void;
  retrying?: boolean;
  title?: string;
  message?: string;
  /** Optional second way out, e.g. "Sign out". */
  secondaryLabel?: string;
  onSecondary?: () => void;
}

/** Shown instead of an empty or endless-loading screen when data cannot load. */
export function ErrorState({ onRetry, retrying = false, title, message, secondaryLabel, onSecondary }: ErrorStateProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.wrap} accessibilityLiveRegion="polite">
      <MaterialCommunityIcons name="wifi-alert" size={40} color="#64748B" />
      <Text style={styles.title}>{title ?? t('errors.loadFailed')}</Text>
      <Text style={styles.message}>{message ?? t('errors.loadFailedHelp')}</Text>
      <TouchableOpacity style={styles.button} onPress={onRetry} disabled={retrying} accessibilityRole="button">
        {retrying
          ? <ActivityIndicator color="#FFFFFF" />
          : <Text style={styles.buttonText}>{t('common.retry')}</Text>}
      </TouchableOpacity>
      {secondaryLabel && onSecondary && (
        <TouchableOpacity style={styles.secondary} onPress={onSecondary} accessibilityRole="button">
          <Text style={styles.secondaryText}>{secondaryLabel}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', paddingVertical: 48, paddingHorizontal: 28, gap: 8 },
  title: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 18, color: '#0B1C30', textAlign: 'center', marginTop: 8 },
  message: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, color: '#475569', textAlign: 'center' },
  button: {
    marginTop: 12, minHeight: 48, minWidth: 160, paddingHorizontal: 24, borderRadius: 14,
    backgroundColor: Colors.primary, alignItems: 'center', justifyContent: 'center',
  },
  buttonText: { fontFamily: 'Inter_700Bold', fontSize: 15, color: '#FFFFFF' },
  secondary: { minHeight: 48, paddingHorizontal: 16, justifyContent: 'center' },
  secondaryText: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: Colors.primary },
});
