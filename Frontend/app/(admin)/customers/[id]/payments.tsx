import { Redirect, useLocalSearchParams } from 'expo-router';

/** Older link: this is now the Payments section of the customer page. */
export default function CustomerSectionRedirect() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={`/(admin)/customers/${id}?tab=payments` as any} />;
}
