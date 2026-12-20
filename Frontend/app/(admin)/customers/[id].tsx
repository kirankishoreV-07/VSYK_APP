import { useLocalSearchParams } from 'expo-router';
import { CustomerWorkspace } from '../../../components/admin/customers/CustomerWorkspace';

export default function CustomerScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // The tab navigator keeps this screen mounted, so start fresh per customer.
  return <CustomerWorkspace key={id} customerId={String(id || '')} />;
}
