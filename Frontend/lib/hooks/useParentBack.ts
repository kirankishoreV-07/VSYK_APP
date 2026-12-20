import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Platform } from 'react-native';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { usePreventRemove } from '@react-navigation/native';

/**
 * Gives a nested screen one deterministic parent on every platform.
 * This prevents a directly opened/refreshed detail route from navigating to
 * login (or leaving the app) when browser or Android Back is pressed.
 *
 * Screens inside a tab navigator stay mounted after you leave them, so
 * everything here is tied to focus: the hardware-back listener only exists
 * while the screen is showing, and each visit starts fresh. Without that, Back
 * worked once and was dead on every later visit.
 *
 * `intercept` may handle Back inside the screen (e.g. return to its first
 * section) by returning true.
 */
export function useParentBack(parent: Href, intercept?: () => boolean) {
  const router = useRouter();
  const [allowRemoval, setAllowRemoval] = useState(false);
  const [request, setRequest] = useState(0);
  const handled = useRef(0);

  const interceptRef = useRef(intercept);
  interceptRef.current = intercept;

  const goToParent = useCallback(() => {
    if (interceptRef.current?.()) return;
    setAllowRemoval(true);
    setRequest((n) => n + 1);
  }, []);

  // Keep native-stack and JavaScript navigation state in sync. Calling
  // preventDefault directly from beforeRemove can remove the native screen
  // first and was the cause of the iOS "removed natively" red screen.
  usePreventRemove(!allowRemoval, goToParent);

  useEffect(() => {
    if (!allowRemoval || request === handled.current) return;
    handled.current = request;
    router.replace(parent);
  }, [allowRemoval, request, parent, router]);

  useFocusEffect(useCallback(() => {
    setAllowRemoval(false);
    if (Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      goToParent();
      return true;
    });
    return () => subscription.remove();
  }, [goToParent]));

  return goToParent;
}
