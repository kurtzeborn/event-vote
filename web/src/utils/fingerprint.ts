const DEVICE_FP_STORAGE_KEY = 'evote_device_fp';

/** Generate and persist a per-device fingerprint for voter/participant identity. */
export function getDeviceFingerprint(): string {
  try {
    const existing = localStorage.getItem(DEVICE_FP_STORAGE_KEY);
    if (existing) return existing;
  } catch {
    // localStorage unavailable
  }

  const components = [
    navigator.userAgent,
    navigator.language,
    screen.width + 'x' + screen.height,
    screen.colorDepth,
    new Date().getTimezoneOffset(),
    navigator.hardwareConcurrency || 'unknown',
  ];

  // Simple hash
  const str = components.join('|');
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  const baseHash = Math.abs(hash).toString(36);
  const randomSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 10);
  const fp = `${baseHash}_${randomSuffix}`;

  try {
    localStorage.setItem(DEVICE_FP_STORAGE_KEY, fp);
  } catch {
    // localStorage full or blocked — return baseHash so calls within the same tab remain consistent
    return baseHash;
  }

  return fp;
}
