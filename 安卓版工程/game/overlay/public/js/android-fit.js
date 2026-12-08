import { androidRenderProfile, readAndroidDeviceFlag } from './android-render.js';

const EDITOR = 'textarea:not([readonly]):not([disabled]), [contenteditable]:not([contenteditable="false"]), '
  + 'input:not([readonly]):not([disabled]):is(:not([type]), [type="text"], [type="email"], '
  + '[type="number"], [type="password"], [type="search"], [type="tel"], [type="url"])';

function positive(value) { return Number.isFinite(value) && value > 0; }

/** Measure in CSS pixels. Keep the design height while an IME changes the available rectangle. */
export function measureAndroidViewport({ width, height, visual, editing }, previous) {
  if (!positive(width) || !positive(height)) return previous;
  // A zoomed viewport is not a keyboard. Do not move the layout during a pinch/a11y zoom.
  const vv = visual && Math.abs((visual.scale ?? 1) - 1) < .01 ? visual : null;
  const top = vv && Number.isFinite(vv.offsetTop) ? Math.max(0, Math.min(height - 1, vv.offsetTop)) : 0;
  const visible = vv && positive(vv.height) ? Math.min(height - top, vv.height) : height;
  // Ignore subpixel reporting differences. Width changes (rotation/split window) use the new design size.
  const sameWidth = previous && Math.abs(previous.width - width) < 2;
  const lostVisualHeight = height - visible >= 48;
  const lostLayoutHeight = sameWidth && previous.designHeight - height >= 48;
  const keyboard = !!editing && (lostVisualHeight || lostLayoutHeight);
  // If WebView and VisualViewport both shrink, use the smaller available box, not two insets.
  const designHeight = keyboard && sameWidth ? Math.max(height, previous.designHeight) : height;
  return { width, designHeight, top, visible, keyboard };
}

export function installAndroidFit(win) {
  const doc = win.document;
  const root = doc?.documentElement;
  if (!root?.hasAttribute('data-android-offline')) return;
  // Native is the sole owner on a real WebView; env() is the fallback for a browser preview.
  root.toggleAttribute('data-android-native-insets', readAndroidDeviceFlag(win, 'handlesInsets'));
  root.toggleAttribute('data-android-low-render', androidRenderProfile().low);
  const vv = win.visualViewport;
  let last;
  let frame = null;
  const setPixels = (key, value, old) => {
    const rounded = Math.round(value);
    if (old == null || rounded !== Math.round(old)) root.style.setProperty(key, `${rounded}px`);
  };
  const update = () => {
    frame = null;
    const active = doc.activeElement;
    const next = measureAndroidViewport({
      width: root.clientWidth || win.innerWidth,
      height: root.clientHeight || win.innerHeight,
      visual: vv,
      editing: !!active?.matches(EDITOR),
    }, last);
    if (!next) return;
    setPixels('--android-design-height', next.designHeight, last?.designHeight);
    setPixels('--android-viewport', next.visible, last?.visible);
    setPixels('--android-viewport-top', next.top, last?.top);
    if (next.keyboard !== last?.keyboard) root.toggleAttribute('data-android-ime', next.keyboard);
    last = next;
  };
  const schedule = () => { if (frame == null) frame = win.requestAnimationFrame(update); };
  update();
  win.addEventListener('resize', schedule);
  win.addEventListener('pageshow', schedule);
  vv?.addEventListener('resize', schedule);
  vv?.addEventListener('scroll', schedule);
  doc.addEventListener('focusin', schedule);
  doc.addEventListener('focusout', schedule);
}

installAndroidFit(globalThis);
