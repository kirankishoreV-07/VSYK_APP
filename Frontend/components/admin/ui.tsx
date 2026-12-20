import type { ComponentProps, ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { AdminColors as C } from './customers/adminStyles';

/**
 * The few building blocks every admin page is made of, so headers, sections,
 * rows and empty states look and behave the same everywhere.
 */

export type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];
export const Icon = ({ name, size = 22, color = C.primaryContainer }: { name: IconName; size?: number; color?: string }) => (
  <MaterialCommunityIcons name={name} size={size} color={color} />
);

const tone = {
  good: { color: '#15803D', backgroundColor: '#F0FDF4' },
  warn: { color: '#B45309', backgroundColor: '#FFFBEB' },
  bad: { color: '#B91C1C', backgroundColor: '#FEF2F2' },
  info: { color: '#005E7D', backgroundColor: '#E8F5FA' },
  muted: { color: '#475569', backgroundColor: '#F1F5F9' },
} as const;
export type Tone = keyof typeof tone;
export const toneColor = (t: Tone) => tone[t].color;

export function Pill({ label, tone: t = 'muted' }: { label: string; tone?: Tone }) {
  return (
    <View style={[s.pill, { backgroundColor: tone[t].backgroundColor }]}>
      <Text style={[s.pillText, { color: tone[t].color }]}>{label}</Text>
    </View>
  );
}

/** Page header: what this page is, the way back, and its main actions. */
export function AdminHeader({ title, subtitle, onBack, backLabel, children }: {
  title: string; subtitle?: string; onBack?: () => void; backLabel?: string; children?: ReactNode;
}) {
  return (
    <View style={s.header}>
      {onBack && (
        <TouchableOpacity onPress={onBack} style={s.headerIcon} accessibilityRole="button" accessibilityLabel={backLabel || 'Back'}>
          <Icon name="arrow-left" size={24} />
        </TouchableOpacity>
      )}
      <View style={[s.headerText, !onBack && { paddingLeft: 8 }]}>
        <Text style={s.headerTitle} numberOfLines={1} accessibilityRole="header">{title}</Text>
        {!!subtitle && <Text style={s.headerSub} numberOfLines={1}>{subtitle}</Text>}
      </View>
      {children}
    </View>
  );
}

export function HeaderAction({ icon, label, text, onPress }: { icon: IconName; label: string; text?: string; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={text ? s.headerButton : s.headerIcon}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon name={icon} size={text ? 18 : 23} color={text ? '#FFFFFF' : C.primaryContainer} />
      {!!text && <Text style={s.headerButtonText}>{text}</Text>}
    </TouchableOpacity>
  );
}

/** Sections of one page. All of them stay visible: nothing to scroll for. */
export function SectionTabs<K extends string>({ tabs, active, onChange }: {
  tabs: { key: K; label: string; icon?: IconName; count?: number }[]; active: K; onChange: (key: K) => void;
}) {
  const narrow = useWindowDimensions().width < 350;
  return (
    <View style={s.tabs} accessibilityRole="tablist">
      {tabs.map((tab) => {
        const on = tab.key === active;
        return (
          <TouchableOpacity
            key={tab.key}
            style={[s.tab, tab.icon && s.tabTall, on && s.tabOn]}
            onPress={() => { Haptics.selectionAsync(); onChange(tab.key); }}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected: on }}
          >
            {tab.icon && <Icon name={tab.icon} size={21} color={on ? C.primary : '#64748B'} />}
            <Text style={[s.tabText, tab.icon && s.tabTextSmall, tab.icon && narrow && { fontSize: 9.5 }, on && s.tabTextOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {tab.label}{tab.count ? ` (${tab.count})` : ''}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

/** A row of choices that filters what is below it. */
export function Chips<K extends string>({ options, active, onChange }: {
  options: { key: K; label: string; count?: number }[]; active: K; onChange: (key: K) => void;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} style={{ flexGrow: 0 }}>
      {options.map((o) => {
        const on = o.key === active;
        return (
          <TouchableOpacity
            key={o.key}
            style={[s.chip, on && s.chipOn]}
            onPress={() => { Haptics.selectionAsync(); onChange(o.key); }}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
          >
            <Text style={[s.chipText, on && { color: '#FFFFFF' }]}>{o.label}{o.count === undefined ? '' : ` · ${o.count}`}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

export function Section({ title, hint, action, onAction, children, flush }: {
  title?: string; hint?: string; action?: string; onAction?: () => void; children: ReactNode; flush?: boolean;
}) {
  return (
    <View style={s.section}>
      {(title || action) && (
        <View style={s.sectionHead}>
          <View style={{ flex: 1 }}>
            {!!title && <Text style={s.sectionTitle} accessibilityRole="header">{title}</Text>}
            {!!hint && <Text style={s.sectionHint}>{hint}</Text>}
          </View>
          {!!action && (
            <TouchableOpacity onPress={onAction} style={s.sectionAction} accessibilityRole="button">
              <Text style={s.sectionActionText}>{action}</Text>
            </TouchableOpacity>
          )}
        </View>
      )}
      <View style={[s.card, flush && { paddingHorizontal: 0, paddingVertical: 0 }]}>{children}</View>
    </View>
  );
}

/** Label on the left, value on the right. */
export function InfoRow({ label, value, tone: t, last }: { label: string; value: string; tone?: Tone; last?: boolean }) {
  return (
    <View style={[s.info, last && { borderBottomWidth: 0 }]}>
      <Text style={s.infoLabel}>{label}</Text>
      <Text style={[s.infoValue, t && { color: tone[t].color }]}>{value}</Text>
    </View>
  );
}

/** One line in a list: what it is, the detail under it, and the figure. */
export function ListRow({ title, detail, value, valueTone, pill, icon, onPress, last, children }: {
  title: string; detail?: string; value?: string; valueTone?: Tone; pill?: { label: string; tone?: Tone };
  icon?: IconName; onPress?: () => void; last?: boolean; children?: ReactNode;
}) {
  const body = (
    <>
      {icon && <View style={s.rowIcon}><Icon name={icon} size={20} /></View>}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.rowTitle}>{title}</Text>
        {!!detail && <Text style={s.rowDetail}>{detail}</Text>}
        {children}
      </View>
      <View style={{ alignItems: 'flex-end', gap: 4 }}>
        {!!value && <Text style={[s.rowValue, valueTone && { color: tone[valueTone].color }]}>{value}</Text>}
        {pill && <Pill {...pill} />}
      </View>
      {onPress && <Icon name="chevron-right" size={22} color="#94A3B8" />}
    </>
  );
  const style = [s.row, last && { borderBottomWidth: 0 }];
  return onPress
    ? <TouchableOpacity style={style} onPress={onPress} accessibilityRole="button" accessibilityLabel={[title, detail, value].filter(Boolean).join(', ')}>{body}</TouchableOpacity>
    : <View style={style}>{body}</View>;
}

/** Up to four key figures, two to a line. */
export function Figures({ items }: { items: { label: string; value: string; tone?: Tone }[] }) {
  return (
    <View style={s.figures}>
      {items.map((item) => (
        <View key={item.label} style={s.figure}>
          <Text style={s.figureLabel}>{item.label}</Text>
          <Text style={[s.figureValue, item.tone && { color: tone[item.tone].color }]} numberOfLines={1} adjustsFontSizeToFit>{item.value}</Text>
        </View>
      ))}
    </View>
  );
}

export const Empty = ({ text }: { text: string }) => <Text style={s.empty}>{text}</Text>;

const s = StyleSheet.create({
  pill: { alignSelf: 'flex-start', borderRadius: 100, paddingHorizontal: 9, paddingVertical: 3 },
  pillText: { fontFamily: 'Inter_600SemiBold', fontSize: 11.5 },
  header: {
    minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 6,
    backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#E7EDF3',
  },
  headerIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerText: { flex: 1, paddingLeft: 2 },
  headerTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 20, color: C.textPrimary },
  headerSub: { fontFamily: 'Inter_400Regular', fontSize: 13, color: '#475569' },
  headerButton: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, marginRight: 8,
    borderRadius: 12, backgroundColor: C.primaryContainer,
  },
  headerButtonText: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: '#FFFFFF' },
  tabs: { flexDirection: 'row', backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#E7EDF3' },
  tab: { flex: 1, minHeight: 46, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2, borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabTall: { minHeight: 58, gap: 3, paddingTop: 4 },
  tabOn: { borderBottomColor: C.primaryContainer },
  tabText: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: '#64748B' },
  tabTextSmall: { fontSize: 11.5 },
  tabTextOn: { color: C.primary },
  chips: { gap: 8, paddingVertical: 2 },
  chip: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 20, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D5DEE7' },
  chipOn: { backgroundColor: C.primaryContainer, borderColor: C.primaryContainer },
  chipText: { fontFamily: 'Inter_600SemiBold', fontSize: 13, color: '#334155' },
  section: { gap: 8 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  sectionTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 17, color: C.textPrimary },
  sectionHint: { fontFamily: 'Inter_400Regular', fontSize: 13, color: '#475569', marginTop: 1 },
  sectionAction: { minHeight: 44, justifyContent: 'center', paddingLeft: 8 },
  sectionActionText: { fontFamily: 'Inter_600SemiBold', fontSize: 14, color: C.primaryContainer },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, borderWidth: 1, borderColor: '#E7EDF3', paddingHorizontal: 16, paddingVertical: 4, overflow: 'hidden' },
  info: { flexDirection: 'row', justifyContent: 'space-between', gap: 16, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: '#EEF2F6' },
  infoLabel: { fontFamily: 'Inter_400Regular', fontSize: 14, color: '#475569' },
  infoValue: { flex: 1, textAlign: 'right', fontFamily: 'Inter_600SemiBold', fontSize: 14, color: C.textPrimary },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: '#EEF2F6' },
  rowIcon: { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: '#E8F5FA' },
  rowTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 15, color: C.textPrimary },
  rowDetail: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 18, color: '#475569' },
  rowValue: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 15.5, color: C.textPrimary },
  figures: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  figure: { flexGrow: 1, flexBasis: '46%', padding: 14, borderRadius: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E7EDF3' },
  figureLabel: { fontFamily: 'Inter_500Medium', fontSize: 12.5, color: '#475569' },
  figureValue: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 20, color: C.textPrimary, marginTop: 3 },
  empty: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20, color: '#475569', textAlign: 'center', paddingVertical: 24 },
});
