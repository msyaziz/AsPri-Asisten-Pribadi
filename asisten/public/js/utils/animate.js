/**
 * Lazy AutoAnimate wrapper (rules.md §3.3).
 * Dimuat hanya di halaman yang memerlukannya, menghormati prefers-reduced-motion,
 * dan hanya dipasang pada wadah dengan <= 50 anak langsung.
 */

let autoAnimateFn = null;
let loadFailed = false;

export async function animateList(el, opts = {}) {
  if (!el || loadFailed) return null;
  if (el.children.length > 50) return null;
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return null;
  }

  try {
    if (!autoAnimateFn) {
      const mod = await import('https://cdn.jsdelivr.net/npm/@formkit/auto-animate@0.9.0/+esm');
      autoAnimateFn = mod.default || mod.autoAnimate || null;
    }
    if (typeof autoAnimateFn !== 'function') return null;
    return autoAnimateFn(el, { duration: 200, easing: 'ease-in-out', ...opts });
  } catch {
    loadFailed = true;
    return null;
  }
}
