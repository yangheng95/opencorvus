export function allowsMotion() {
  return window.matchMedia("(prefers-reduced-motion: no-preference)").matches
}
