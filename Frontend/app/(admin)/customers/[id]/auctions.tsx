import { Redirect, useLocalSearchParams } from 'expo-router';

/** Older link: this is now the Auctions section of the customer page. */
export default function CustomerSectionRedirect() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={`/(admin)/customers/${id}?tab=auctions` as any} />;
}
