// Weak internet handling in the class room (2026-12-12).
//
// LiveKit rates each connection: excellent / good / poor / lost. When MY connection stays poor, the room switches to
// "data saver": other people's camera video is paused (avatars shown) so the sound, the shared screen and the whiteboard
// keep working. When the connection is good again for a while, video comes back.
// The person can also choose Data saver On (always) or Off (never) – Auto is the default.

export const NET = {
  WARN_AFTER_MS: 5000, // show "your internet is weak" after 5 s of poor
  SAVER_AFTER_MS: 15000, // pause others' video after 15 s of poor
  RESTORE_AFTER_MS: 30000, // video back after 30 s of good
};

export const SAVER_CHOICES = ["auto", "on", "off"];

export function isBad(quality) {
  return quality === "poor" || quality === "lost";
}

export function isGood(quality) {
  return quality === "excellent" || quality === "good";
}

/**
 * Next state, given the latest connection quality and the time (ms). Pure: easy to test.
 * state: { quality, badSince, goodSince, autoSaver, choice }
 * returns the new state plus derived { saver, warn }.
 */
export function nextNetState(prev, quality, now, cfg = NET) {
  const s = { quality, badSince: prev.badSince, goodSince: prev.goodSince, autoSaver: Boolean(prev.autoSaver), choice: prev.choice || "auto" };
  if (isBad(quality)) {
    if (s.badSince == null) s.badSince = now;
    s.goodSince = null;
  } else if (isGood(quality)) {
    if (s.goodSince == null) s.goodSince = now;
    s.badSince = null;
  } else {
    // unknown: wait
    s.badSince = null;
    s.goodSince = null;
  }

  if (!s.autoSaver && s.badSince != null && now - s.badSince >= cfg.SAVER_AFTER_MS) s.autoSaver = true;
  if (s.autoSaver && s.goodSince != null && now - s.goodSince >= cfg.RESTORE_AFTER_MS) s.autoSaver = false;

  const saver = s.choice === "on" ? true : s.choice === "off" ? false : s.autoSaver;
  const warn = s.badSince != null && now - s.badSince >= cfg.WARN_AFTER_MS;
  return { ...s, saver, warn };
}

export function qualityLabel(quality) {
  switch (quality) {
    case "excellent":
      return "Excellent";
    case "good":
      return "Good";
    case "poor":
      return "Weak";
    case "lost":
      return "Very weak";
    default:
      return "Checking…";
  }
}

export function qualityBars(quality) {
  return { excellent: 3, good: 2, poor: 1, lost: 0 }[quality] ?? 0;
}
