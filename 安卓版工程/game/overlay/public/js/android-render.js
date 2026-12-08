// Imported only by the packaged game. The marker also keeps unmarked browser pages at their original quality.
const PC_PROFILE = Object.freeze({ android: false, low: false, maxResolution: Infinity });
const ANDROID_PROFILE = Object.freeze({ android: true, low: false, maxResolution: 1.75 });
const LOW_PROFILE = Object.freeze({ android: true, low: true, maxResolution: 1 });

export function readAndroidDeviceFlag(win, name) {
  try { return win.AndroidGameDevice?.[name]?.() === true; }
  catch { return false; } // An absent or incompatible bridge is normal in the browser/devtools.
}

export function detectAndroidRenderProfile(win) {
  if (!win.document?.documentElement?.hasAttribute('data-android-offline')) return PC_PROFILE;
  const memory = win.navigator?.deviceMemory;
  // Chromium's coarse deviceMemory bins are supplementary. Missing signals, core count, touch and DPR
  // do not identify a slow GPU. Native also recognizes Android's low-RAM class when deviceMemory is hidden.
  return readAndroidDeviceFlag(win, 'isLowRamDevice') || (Number.isFinite(memory) && memory > 0 && memory <= 2)
    ? LOW_PROFILE : ANDROID_PROFILE;
}

const profile = detectAndroidRenderProfile(globalThis);
export const androidRenderProfile = () => profile;

/** Input and layout stay in CSS pixels. This only caps the backing buffer's pixel density. */
export function limitAndroidResolution(requested, p = profile) {
  return Math.min(requested, p.maxResolution);
}

/** A render-only ceiling; never writes the preference or the battle state. */
export function effectiveAndroidQuality(requested, p = profile) {
  return p.low ? 'low' : requested;
}
