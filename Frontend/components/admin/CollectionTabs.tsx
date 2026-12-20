import { useRouter } from 'expo-router';
import { SectionTabs } from './ui';

/** The two sides of collecting: what is still owed, and what staff brought in. */
export function CollectionTabs({ active, pending }: { active: 'followups' | 'approvals'; pending: number }) {
  const router = useRouter();
  return (
    <SectionTabs
      active={active}
      tabs={[{ key: 'followups', label: 'Follow-ups' }, { key: 'approvals', label: 'Staff money', count: pending }]}
      onChange={(key) => { if (key !== active) router.navigate(`/(admin)/collections/${key}` as any); }}
    />
  );
}
