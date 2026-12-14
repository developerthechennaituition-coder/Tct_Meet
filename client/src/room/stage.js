// What the main area of the class shows (2026-12-13): rectangle gallery, pinning, several screen shares at once.
// Pure rules only (no React), so they can be tested on their own.
//
// Pin keys:  "cam:<identity>"  a person's camera tile
//            "screen:<identity>"  a person's shared screen
//            "board"  the shared whiteboard
// Pins: "for me" (this screen only) and "for everyone" (host only, sent to the whole class on PIN_TOPIC).
// My own pin wins over the host's pin; a new pin for everyone from the host clears my own pin.

export const PIN_TOPIC = "tct-pin";

export const camKey = (identity) => `cam:${identity}`;
export const screenKey = (identity) => `screen:${identity}`;
export const BOARD_KEY = "board";

/** Is this pin still something on screen (person still here, still sharing, board still open)? */
export function pinIsValid(key, { cameras = [], screens = [], boardOpen = false }) {
  if (!key) return false;
  if (key === BOARD_KEY) return Boolean(boardOpen);
  if (key.startsWith("cam:")) return cameras.includes(key.slice(4));
  if (key.startsWith("screen:")) return screens.includes(key.slice(7));
  return false;
}

/** "Unpin for me" on the host's pin: my screen shows no pin until the host pins something new. */
export const NO_PIN = "none";

/** The pin that counts on this screen: mine first, else the host's, and only if it is still valid. */
export function effectivePin({ mine, all }, present) {
  if (mine === NO_PIN) return { key: null, byHost: false };
  if (pinIsValid(mine, present)) return { key: mine, byHost: false };
  if (pinIsValid(all, present)) return { key: all, byHost: true };
  return { key: null, byHost: false };
}

/**
 * Layout of the main area.
 *   mode "gallery": everybody's camera tiles, no stage.
 *   mode "stage":   big stage (stage = keys shown big) + a side strip with the rest (sideScreens + camera tiles
 *                   except hiddenCamera).
 * Without a pin: every shared screen is on the stage together (simultaneous screen sharing); when the whiteboard
 * is open as well, stageView "board" / "screen" chooses which one is shown.
 */
export function stageLayout({ cameras = [], screens = [], boardOpen = false, pin = null, stageView = "screen" }) {
  const present = { cameras, screens, boardOpen };
  if (pin && pinIsValid(pin, present)) {
    const pinnedScreen = pin.startsWith("screen:") ? pin.slice(7) : null;
    return {
      mode: "stage",
      stage: [pin],
      sideScreens: screens.filter((s) => s !== pinnedScreen),
      sideBoard: boardOpen && pin !== BOARD_KEY,
      hiddenCamera: pin.startsWith("cam:") ? pin.slice(4) : null,
      pinned: true,
    };
  }
  if (screens.length || boardOpen) {
    const showBoard = boardOpen && (!screens.length || stageView === "board");
    return {
      mode: "stage",
      stage: showBoard ? [BOARD_KEY] : screens.map(screenKey),
      sideScreens: showBoard ? screens : [],
      sideBoard: false,
      hiddenCamera: null,
      pinned: false,
    };
  }
  return { mode: "gallery", stage: [], sideScreens: [], sideBoard: false, hiddenCamera: null, pinned: false };
}

/**
 * Rectangle gallery: the biggest equal tiles that fit count tiles in width x height.
 * Landscape areas (computers, phones held sideways) use 16:9 tiles. Portrait areas (phones held upright) use the
 * shape – 16:9, 4:3 or square – that gives the biggest tiles there. One person fills the whole area.
 * Returns { cols, rows, width, height } in px (whole numbers).
 */
export function galleryLayout(count, width, height, gap = 8) {
  const n = Math.max(1, count | 0);
  const W = Math.max(0, width);
  const H = Math.max(0, height);
  if (!W || !H) return { cols: 1, rows: n, width: 0, height: 0 };
  if (n === 1) return { cols: 1, rows: 1, width: Math.floor(W), height: Math.floor(H) };
  const shapes = W >= H ? [16 / 9] : [16 / 9, 4 / 3, 1];
  let best = { cols: 1, rows: n, width: 0, height: 0 };
  for (const aspect of shapes) {
    for (let cols = 1; cols <= n; cols += 1) {
      const rows = Math.ceil(n / cols);
      // 2026-12-14: 2 px slack per tile and row (tile border + browser rounding) – without it a full row was 1–2 px
      // too wide, the last tile wrapped to a new row and the tiles came out half size and cut off.
      const maxW = (W - gap * (cols - 1)) / cols - 2;
      const maxH = (H - gap * (rows - 1)) / rows - 2;
      if (maxW <= 0 || maxH <= 0) continue;
      const w = Math.min(maxW, maxH * aspect);
      const h = w / aspect;
      if (w * h > best.width * best.height + 0.5) best = { cols, rows, width: w, height: h };
    }
  }
  return { ...best, width: Math.floor(best.width), height: Math.floor(best.height) };
}

/** Message the host sends for "pin for everyone" (key null = unpin). */
export function pinMessage(key) {
  return { type: "pin", key: key || null };
}

/** Read a pin message; only the host's messages count. Returns { key } or null when it is not one. */
export function readPinMessage(data, senderIdentity, hostId) {
  if (!data || data.type !== "pin") return null;
  if (!hostId || senderIdentity !== hostId) return null;
  const key = data.key == null ? null : String(data.key);
  if (key && !/^(cam:|screen:).+|^board$/.test(key)) return null;
  return { key };
}
