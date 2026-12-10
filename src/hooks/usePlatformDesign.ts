import { useEffect, useState, useCallback } from 'react';

export type MobilePlatform = 'ios' | 'android' | 'web';

export interface PlatformDesignTokens {
  platform: MobilePlatform;
  isNative: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  triggerTabHaptic: () => void;
  triggerActionHaptic: () => void;
}

/**
 * Provides platform-specific design tokens & subtle tactile feedback
 * aligned with Apple Human Interface Guidelines (iOS) and Material Design 3 (Android).
 */
export function usePlatformDesign(): PlatformDesignTokens {
  const [platform, setPlatform] = useState<MobilePlatform>('web');

  useEffect(() => {
    if (typeof navigator !== 'undefined') {
      const ua = navigator.userAgent || '';
      if (/iPad|iPhone|iPod/.test(ua)) {
        setPlatform('ios');
      } else if (/Android/i.test(ua)) {
        setPlatform('android');
      } else {
        setPlatform('web');
      }
    }
  }, []);

  const triggerTabHaptic = useCallback(() => {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(8);
      } catch {
        // Ignore if blocked by browser policy
      }
    }
  }, []);

  const triggerActionHaptic = useCallback(() => {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(14);
      } catch {
        // Ignore if blocked by browser policy
      }
    }
  }, []);

  return {
    platform,
    isNative: false,
    isIOS: platform === 'ios',
    isAndroid: platform === 'android',
    triggerTabHaptic,
    triggerActionHaptic,
  };
}
