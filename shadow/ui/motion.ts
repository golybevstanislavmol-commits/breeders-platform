// Only the changed region fades in. The shared stylesheet controls timing
// and reduced motion. Never wait for animation before accepting input.
export function enter(element: Element | null) {
  if (!element || element.classList.contains('ll-enter') || window.LigaRuntime.reducedMotion.matches) return;
  element.classList.add('ll-enter');
  const clear = (event: Event) => {
    if (event.target !== element || !(event instanceof AnimationEvent) || event.animationName !== 'll-arrive') return;
    element.classList.remove('ll-enter');
    element.removeEventListener('animationend', clear);
    element.removeEventListener('animationcancel', clear);
  };
  element.addEventListener('animationend', clear);
  element.addEventListener('animationcancel', clear);
}
