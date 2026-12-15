// The screens are laid out for 1280x720. The whole app is zoomed to fit its window, so a small
// screen shows it smaller with nothing cut off, and a large one shows it bigger, not spread out.
const DESIGN = { width: 1280, height: 720 };

/** Window options for a screen's work area: opens 16:9, at a size that fits it. */
function windowSize(workArea) {
  const fit = Math.min((workArea.width - 16) / DESIGN.width, (workArea.height - 40) / DESIGN.height);
  const open = fit < 1 ? fit : Math.max(1, fit * 0.8);
  return {
    useContentSize: true,
    width: Math.floor(DESIGN.width * open),
    height: Math.floor(DESIGN.height * open),
    minWidth: Math.min(960, workArea.width),
    minHeight: Math.min(560, workArea.height),
  };
}

const zoomFor = (width, height) => Math.min(width / DESIGN.width, height / DESIGN.height);

/** Keeps the app zoomed to whatever size the window is. */
function keepFitted(win) {
  const fitZoom = () => {
    const [width, height] = win.getContentSize();
    if (width && height) win.webContents.setZoomFactor(zoomFor(width, height));
  };
  win.on("resize", fitZoom);
  win.webContents.on("did-finish-load", fitZoom);
}

module.exports = { windowSize, zoomFor, keepFitted };
