/**
 * Calls back when the pixel ratio changes (the desktop app zooms to fit its window; a window can move
 * to a screen with another scale). Canvases must redraw then, or they go soft. Returns a stop function.
 */
export function watchPixelRatio(onChange: () => void): () => void {
  let query: MediaQueryList;
  const changed = () => {
    onChange();
    arm();
  };
  const arm = () => {
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", changed, { once: true });
  };
  arm();
  return () => query.removeEventListener("change", changed);
}
