import { Linking } from 'react-native';
import { API_BASE_URL } from './api';

// Public contact details, set per build (see eas.json / .env). Never invent a
// fallback: when they are missing the app sends people to the support page.
export const SUPPORT_PHONE = (process.env.EXPO_PUBLIC_SUPPORT_PHONE || '').trim();

export const PRIVACY_POLICY_URL = `${API_BASE_URL}/privacy-policy`;
export const SUPPORT_URL = `${API_BASE_URL}/support`;

/** False hides every "pay online" action, for a release without a gateway. */
export const ONLINE_PAYMENTS_ENABLED = process.env.EXPO_PUBLIC_ONLINE_PAYMENTS !== 'false';

export function openSupport(): Promise<unknown> {
  const phone = SUPPORT_PHONE.replace(/[^\d+]/g, '');
  return Linking.openURL(phone ? `tel:${phone}` : SUPPORT_URL);
}
