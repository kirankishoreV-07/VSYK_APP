import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

/** Says that figures on an admin screen could not be refreshed. */
export function LoadErrorBanner({ visible, onRetry }: { visible: boolean; onRetry: () => void }) {
  if (!visible) return null;
  return (
    <View style={styles.banner} accessibilityLiveRegion="polite">
      <Text style={styles.text}>Could not load the latest data. What you see may be out of date or incomplete.</Text>
      <TouchableOpacity style={styles.button} onPress={onRetry} accessibilityRole="button">
        <Text style={styles.buttonText}>Try again</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { backgroundColor: '#FEF2F2', borderColor: '#FECACA', borderWidth: 1, borderRadius: 14, padding: 14, gap: 4, marginBottom: 16 },
  text: { fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20, color: '#7F1D1D' },
  button: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  buttonText: { fontFamily: 'Inter_700Bold', fontSize: 14, color: '#B91C1C' },
});
