import type { ComponentProps } from 'react';
import { StyleSheet, Text as NativeText } from 'react-native';
import { useTranslation } from 'react-i18next';

type NativeTextProps = ComponentProps<typeof NativeText>;

function tamilFontFor(style: NativeTextProps['style']): string {
  const flattened = StyleSheet.flatten(style);
  const family = flattened?.fontFamily ?? '';
  const weight = String(flattened?.fontWeight ?? '');

  if (family.includes('700') || family.includes('Bold') || weight === '700' || weight === 'bold') {
    return 'HindMadurai_700Bold';
  }
  if (family.includes('600') || family.includes('SemiBold') || weight === '600') {
    return 'HindMadurai_600SemiBold';
  }
  if (family.includes('500') || family.includes('Medium') || weight === '500') {
    return 'HindMadurai_500Medium';
  }
  return 'HindMadurai_400Regular';
}

/**
 * Tamil words are much longer than their English equivalents, so headings are
 * set a little smaller to keep words whole on narrow phones.
 */
function tamilSizeFor(style: NativeTextProps['style']) {
  const flattened = StyleSheet.flatten(style);
  const size = flattened?.fontSize;
  if (!size || size < 18) return null;
  const fontSize = Math.round(size * 0.82);
  return { fontSize, lineHeight: Math.round(fontSize * 1.4) };
}

/** Customer-facing text that uses the bundled Tamil typeface when Tamil is active. */
export function LocalizedText({ style, ...props }: NativeTextProps) {
  const { i18n } = useTranslation();
  const isTamil = i18n.resolvedLanguage === 'ta' || i18n.language.startsWith('ta');

  return (
    <NativeText
      {...props}
      style={isTamil ? [style, { fontFamily: tamilFontFor(style) }, tamilSizeFor(style)] : style}
    />
  );
}
