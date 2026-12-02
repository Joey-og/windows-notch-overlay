const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

// Chrome dock: while Chrome is in the foreground and one of its tabs grows
// under the notch's home spot (top-center), the overlay shrinks into a mini
// pill docked inside Chrome's address-bar row, left of the install icon.
// Geometry comes from the ChromeDockHelper (UI Automation); this module only
// decides, converts coordinates and tracks state.

const DOCK_GAP_PX = 6;
const DOCK_MIN_OMNIBOX_TEXT_SPACE_PX = 60;
const REPOSITION_DRIFT_PX = 3;

function helperPath() {
  const candidates = [
    path.join(__dirname, '..', 'helpers', 'chrome-dock', 'publish', 'ChromeDockHelper.exe'),
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'src', 'helpers', 'chrome-dock', 'publish', 'ChromeDockHelper.exe'),
    path.join(process.resourcesPath || '', 'src', 'helpers', 'chrome-dock', 'publish', 'ChromeDockHelper.exe')
  ];

  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || '';
}

function runHelper(command, args, timeoutMs = 3500) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || error.message));
        return;
      }

      resolve(stdout.toString());
    });
  });
}

async function queryChromeDock({ hwnd = 0, pid = null } = {}) {
  const dockHelperPath = helperPath();
  if (!dockHelperPath) {
    return { found: false, status: 'missing-helper' };
  }

  const args = [];
  if (hwnd) {
    args.push(`--hwnd=${hwnd}`);
  }
  if (pid) {
    args.push(`--pid=${pid}`);
  }

  try {
    const payload = JSON.parse(await runHelper(dockHelperPath, args));
    return {
      found: payload?.found === true,
      status: payload?.found === true ? 'ok' : 'not-found',
      window: payload?.window || null,
      tabs: Array.isArray(payload?.tabs) ? payload.tabs : [],
      omnibox: payload?.omnibox || null,
      installIcon: payload?.installIcon || null,
      omniboxActions: payload?.omniboxActions || null,
      omniboxButtons: Array.isArray(payload?.omniboxButtons) ? payload.omniboxButtons : []
    };
  } catch {
    return { found: false, status: 'unavailable' };
  }
}

function rectsIntersect(a, b) {
  if (!a || !b) {
    return false;
  }
  return a.x < b.x + b.width
    && a.x + a.width > b.x
    && a.y < b.y + b.height
    && a.y + a.height > b.y;
}

// UI Automation reports physical pixels; Electron bounds are DIPs. The
// display whose scaled (physical) bounds contain the rect's center owns the
// conversion. Exact for a primary display at the origin; secondary displays
// assume their physical origin is bounds * scaleFactor, which matches the
// usual Windows layout.
function convertPhysicalRect(rect, displays) {
  if (!rect || !Array.isArray(displays) || !displays.length) {
    return rect;
  }

  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const display = displays.find((candidate) => {
    const scale = candidate.scaleFactor || 1;
    const physical = {
      x: candidate.bounds.x * scale,
      y: candidate.bounds.y * scale,
      width: candidate.bounds.width * scale,
      height: candidate.bounds.height * scale
    };
    return centerX >= physical.x && centerX < physical.x + physical.width
      && centerY >= physical.y && centerY < physical.y + physical.height;
  }) || displays[0];

  const scale = display.scaleFactor || 1;
  if (scale === 1) {
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    };
  }

  const physicalOriginX = display.bounds.x * scale;
  const physicalOriginY = display.bounds.y * scale;
  return {
    x: Math.round(display.bounds.x + (rect.x - physicalOriginX) / scale),
    y: Math.round(display.bounds.y + (rect.y - physicalOriginY) / scale),
    width: Math.round(rect.width / scale),
    height: Math.round(rect.height / scale)
  };
}

function convertChromePayload(payload, displays) {
  if (!payload?.found) {
    return payload;
  }

  const convert = (rect) => (rect ? convertPhysicalRect(rect, displays) : rect);
  return {
    ...payload,
    window: convert(payload.window),
    tabs: payload.tabs.map(convert),
    omnibox: convert(payload.omnibox),
    installIcon: convert(payload.installIcon),
    omniboxActions: convert(payload.omniboxActions),
    omniboxButtons: payload.omniboxButtons.map((button) => ({ ...button, ...convert(button) }))
  };
}

function computeDockRect(payload, dockSettings, savedPosition) {
  const omnibox = payload?.omnibox;
  if (!omnibox) {
    return null;
  }

  const width = Math.round(dockSettings?.width) || 0;
  const height = Math.round(dockSettings?.height) || 0;
  if (width <= 0 || height <= 0) {
    return null;
  }

  // Anchor: immediately left of the install icon; without it, left of the
  // in-omnibox action cluster; as a last resort, the omnibox's right edge.
  let anchorRight = omnibox.x + omnibox.width - DOCK_GAP_PX;
  if (payload.omniboxActions) {
    anchorRight = payload.omniboxActions.x - DOCK_GAP_PX;
  }
  if (payload.installIcon) {
    anchorRight = payload.installIcon.x - DOCK_GAP_PX;
  }

  const minX = omnibox.x + DOCK_MIN_OMNIBOX_TEXT_SPACE_PX;
  let x = anchorRight - width;
  if (x < minX) {
    return null;
  }

  const y = Math.round(omnibox.y + (omnibox.height - height) / 2);

  // Spec: the saved position wins whenever it is still valid for the current
  // omnibox (same size, same row, inside the free segment).
  if (savedPosition?.positioned
    && savedPosition.width === width
    && savedPosition.height === height) {
    const savedCenterY = savedPosition.y + savedPosition.height / 2;
    const omniboxCenterY = omnibox.y + omnibox.height / 2;
    if (Math.abs(savedCenterY - omniboxCenterY) <= 6
      && savedPosition.x >= minX
      && savedPosition.x <= anchorRight - width + DOCK_GAP_PX) {
      x = savedPosition.x;
    }
  }

  return { x, y, width, height };
}

function createChromeDockMonitor(deps) {
  const {
    getForegroundInfo,
    getWindowHandle,
    queryChrome,
    getDisplays,
    getHomeRect,
    getDockSettings,
    getSavedPosition,
    onSavePosition,
    onDock,
    onUndock,
    onReposition
  } = deps;

  let inFlight = false;
  let docked = false;
  let suppressed = false;
  let lastPayload = null;
  let lastRect = null;
  let disposed = false;

  function undock(reason) {
    if (!docked) {
      return;
    }
    docked = false;
    lastRect = null;
    onUndock?.(reason);
  }

  function reposition(rect, save) {
    lastRect = rect;
    if (save) {
      onSavePosition?.(rect);
    }
    onReposition?.(rect);
  }

  async function poll() {
    if (disposed || inFlight) {
      return;
    }

    let foreground;
    try {
      foreground = getForegroundInfo();
    } catch {
      return;
    }

    const processName = String(foreground?.processName || '').toLowerCase().replace(/\.exe$/, '');
    if (processName !== 'chrome') {
      suppressed = false;
      undock('foreground-changed');
      return;
    }

    inFlight = true;
    try {
      const rawPayload = await queryChrome({
        hwnd: getWindowHandle ? getWindowHandle() : 0,
        pid: foreground?.pid || null
      });
      if (disposed) {
        return;
      }

      const payload = convertChromePayload(rawPayload, getDisplays ? getDisplays() : []);
      if (!payload?.found) {
        undock('chrome-not-found');
        return;
      }
      lastPayload = payload;

      const homeRect = getHomeRect();
      const covered = Boolean(homeRect) && payload.tabs.some((tab) => rectsIntersect(tab, homeRect));
      if (!covered) {
        suppressed = false;
        undock('tab-cleared');
        return;
      }

      if (suppressed) {
        return;
      }

      const rect = computeDockRect(payload, getDockSettings(), getSavedPosition());
      if (!rect) {
        undock('no-space');
        return;
      }

      if (!docked) {
        docked = true;
        lastRect = rect;
        onSavePosition?.(rect);
        onDock?.(rect);
        return;
      }

      if (lastRect
        && (Math.abs(rect.x - lastRect.x) > REPOSITION_DRIFT_PX
          || Math.abs(rect.y - lastRect.y) > REPOSITION_DRIFT_PX
          || rect.width !== lastRect.width
          || rect.height !== lastRect.height)) {
        reposition(rect, true);
      }
    } catch {
      // A failed probe must never yank the overlay around; try again next poll.
    } finally {
      inFlight = false;
    }
  }

  // Called when something else (renderer request, game mode, ...) takes the
  // overlay out of the docked mode: stay home until the tab condition has
  // been false at least once, so the panel is not instantly re-docked.
  function notifyExternalModeChange() {
    if (docked) {
      suppressed = true;
    }
    docked = false;
    lastRect = null;
  }

  // Display changes can invalidate every coordinate; re-apply the saved
  // position against the last known omnibox, then refresh on the next poll.
  function handleDisplayChange() {
    if (disposed || !docked || !lastPayload) {
      return;
    }
    const rect = computeDockRect(lastPayload, getDockSettings(), getSavedPosition());
    if (rect) {
      reposition(rect, false);
    }
    poll();
  }

  function dispose() {
    disposed = true;
    docked = false;
    lastRect = null;
  }

  return {
    poll,
    notifyExternalModeChange,
    handleDisplayChange,
    dispose,
    isDocked: () => docked
  };
}

module.exports = {
  computeDockRect,
  convertChromePayload,
  convertPhysicalRect,
  createChromeDockMonitor,
  helperPath,
  queryChromeDock,
  rectsIntersect
};
