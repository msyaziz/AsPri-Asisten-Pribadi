let lenis = null;

export function initScroll() {
  if (lenis || typeof window === 'undefined') return;
  if (!window.Lenis) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  try {
    lenis = new window.Lenis({ autoRaf: true });
  } catch {
    lenis = null;
  }
}

export function scrollTop() {
  if (lenis) {
    lenis.scrollTo(0, { immediate: true });
  } else {
    window.scrollTo(0, 0);
  }
}

export function lockScroll() {
  lenis?.stop();
}

export function unlockScroll() {
  lenis?.start();
}
