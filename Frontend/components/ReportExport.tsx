import React, { useState } from 'react';
import { ActivityIndicator, Alert, Modal, Platform, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { LocalizedText as Text } from './LocalizedText';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { useTranslation } from 'react-i18next';
import { apiPostAuthed } from '../lib/api';
import i18n from '../lib/i18n';

type Scope = { admin?: boolean; membershipId?: string; groupId?: string };
type Receipt = { reference: string; date: string; amount: string; cycle?: number };
type Props = Scope & {
  /** Offer only the receipts of this instalment. */
  cycle?: number;
  csv?: () => Promise<void>;
  children?: React.ReactNode;
  style?: React.ComponentProps<typeof TouchableOpacity>['style'];
};

function request<T>(scope: Scope, kind: string, period?: string, reference?: string, cycle?: number) {
  // A long statement can take a while on a small server.
  return apiPostAuthed<T>(scope.admin ? '/api/reports/admin' : '/api/reports/member', {
    membershipId: scope.membershipId, groupId: scope.groupId, kind, period, reference, cycle,
  }, 60_000);
}

export async function downloadReport(scope: Scope, kind: string, period?: string, reference?: string, cycle?: number) {
  try {
    const { pdf } = await request<{ pdf: string }>(scope, kind, period, reference, cycle);
    const name = ['VSYK', kind, period, cycle && 'cycle' + cycle, reference?.slice(-8), Date.now()].filter(Boolean).join('-') + '.pdf';
    if (Platform.OS === 'web') {
      const link = document.createElement('a');
      const bytes = Uint8Array.from(atob(pdf), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } else {
      if (!(await Sharing.isAvailableAsync())) throw Error(i18n.t('reports.noSharing'));
      const file = new File(Paths.cache, name);
      file.create();
      try {
        file.write(pdf, { encoding: 'base64' });
        await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: name });
      } finally {
        if (file.exists) file.delete();
      }
    }
  } catch (error: any) {
    Alert.alert(i18n.t('historyDetail.exportFailed'), error.message || i18n.t('historyDetail.exportFailedHelp'));
  }
}

export default function ReportExport({ csv, children, style, cycle, ...scope }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [kind, setKind] = useState('');
  const collections = scope.admin && !scope.membershipId;
  const close = () => { if (!busy) setOpen(false); };
  const start = async () => {
    setReceipts(null);
    if (cycle) {
      // Straight to the receipt when this instalment was paid in one go.
      setBusy(true);
      try {
        const list = (await request<{ receipts: Receipt[] }>(scope, 'receipts', undefined, undefined, cycle)).receipts;
        if (list.length === 1) await downloadReport(scope, 'receipt', undefined, list[0].reference);
        else { setReceipts(list); setKind('receipts'); setOpen(true); }
      } catch (error: any) {
        Alert.alert(t('historyDetail.exportFailed'), error.message);
      } finally { setBusy(false); }
      return;
    }
    setKind(collections && !csv ? 'collections' : '');
    setOpen(true);
  };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); setOpen(false); }
    finally { setBusy(false); }
  };
  const select = async (key: string) => {
    if (key === 'csv' && csv) return run(csv);
    if (key === 'cycles') return run(() => downloadReport(scope, key));
    if (key === 'receipts') {
      setBusy(true);
      try {
        setReceipts((await request<{ receipts: Receipt[] }>(scope, key)).receipts);
      } catch (error: any) {
        Alert.alert(t('historyDetail.exportFailed'), error.message);
        return;
      } finally { setBusy(false); }
    }
    setKind(key);
  };
  const options = collections ? ['collections'] : [
    ...(scope.membershipId ? ['receipts', 'cycles'] : []), 'payments', 'transactions',
  ];
  if (csv) options.push('csv');
  const label = cycle ? t('reports.receipt') : scope.groupId ? t('reports.group') : t('reports.export');
  const row = (key: string, title: string, onPress: () => void) => (
    <TouchableOpacity key={key} accessibilityRole="button" style={s.row} onPress={onPress}>
      <Text style={s.action}>{title}</Text>
    </TouchableOpacity>
  );
  return <>
    <TouchableOpacity style={style || s.link} onPress={() => { void start(); }} disabled={busy} accessibilityRole="button" accessibilityLabel={label}>
      {children || (busy && !open ? <ActivityIndicator color="#01789E" /> : <Text style={s.action}>{label}</Text>)}
    </TouchableOpacity>
    <Modal transparent visible={open} animationType="fade" onRequestClose={close}>
      <View style={s.overlay}>
        <View style={s.panel}>
          <Text style={s.title}>{kind ? t('reports.' + kind) : label}</Text>
          {busy ? <ActivityIndicator color="#01789E" style={{ margin: 32 }} /> :
            <ScrollView>
              {receipts ? receipts.length ? receipts.map(r => row(r.reference,
                [r.amount, r.cycle && t('reports.cycle', { n: r.cycle }), r.date + ' IST', r.reference.slice(-8)].filter(Boolean).join('  ·  '),
                () => run(() => downloadReport(scope, 'receipt', undefined, r.reference)))) :
                <Text style={s.row}>{t('reports.empty')}</Text>
                : kind ? ['week','lastWeek','month','lastMonth','all'].map(p => row(p, t('reports.' + p),
                  () => run(() => downloadReport(scope, kind, p))))
                : options.map(key => row(key, t('reports.' + key), () => select(key)))}
            </ScrollView>}
          <View style={s.bottom}>
            {!!kind && !cycle && !(collections && !csv) && <TouchableOpacity disabled={busy} onPress={() => { setReceipts(null); setKind(''); }}>
              <Text style={s.action}>{t('reports.back')}</Text>
            </TouchableOpacity>}
            <TouchableOpacity disabled={busy} onPress={close}><Text style={s.action}>{t('reports.close')}</Text></TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  </>;
}

const s = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(13,24,48,0.5)', padding: 20 },
  panel: { width: '100%', maxWidth: 440, maxHeight: '80%', backgroundColor: 'white', borderRadius: 20, padding: 22 },
  title: { fontSize: 20, color: '#221B59', fontWeight: '700', marginBottom: 12 },
  row: { paddingVertical: 15, borderBottomWidth: 1, borderBottomColor: '#DDE9EC' },
  action: { fontSize: 15, fontWeight: '600', color: '#01688A', lineHeight: 22 },
  link: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  bottom: { flexDirection: 'row', justifyContent: 'flex-end', gap: 26, paddingTop: 18 },
});
