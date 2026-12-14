// Camera backgrounds (2026-12-12): plain, calm colours that suit every face, outfit and room light.
// Blur is the default (user decision 2026-12-12): a wrong edge guess shows a bit of blurred room instead of a hole, so
// hands, books, pens and glasses stay visible. The colours stay as choices. The pictures are drawn here (no image files, no logo or name).
// The choice is remembered on this device (localStorage "tct_background").

export const DEFAULT_BACKGROUND = "blur";
const KEY = "tct_background";

export const BACKGROUNDS = [
  { id: "bluegrey", label: "Blue-grey", colors: ["#E2E8F0", "#CBD5E1"] }, // soft, low contrast – cleanest edges of the colours
  { id: "grey", label: "Soft grey", colors: ["#E5E7EB", "#E5E7EB"] },
  { id: "blue", label: "Calm blue", colors: ["#DCE8F5", "#DCE8F5"] },
  { id: "beige", label: "Warm beige", colors: ["#F1E9DD", "#F1E9DD"] },
  { id: "blur", label: "Blur" },
  { id: "none", label: "None" },
];

export function findBackground(id) {
  return BACKGROUNDS.find((b) => b.id === id) || null;
}

export function savedBackground() {
  try {
    const id = localStorage.getItem(KEY);
    return findBackground(id) ? id : DEFAULT_BACKGROUND;
  } catch {
    return DEFAULT_BACKGROUND;
  }
}

export function saveBackground(id) {
  try {
    if (findBackground(id)) localStorage.setItem(KEY, id);
  } catch {
    // private mode: not remembered
  }
}

/** Phones and tablets: replacing the background is too heavy for them (and drains the battery). */
export function isPhoneOrTablet() {
  if (typeof window === "undefined") return false;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches;
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  return Boolean(mobileUa || (coarse && !window.matchMedia?.("(pointer: fine)").matches));
}

const imageCache = new Map();

/** The background as a picture (data URL), drawn once: a gentle top-to-bottom fade between the two colours. */
export function backgroundImage(id) {
  const bg = findBackground(id);
  if (!bg?.colors) return null;
  if (imageCache.has(id)) return imageCache.get(id);
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext("2d");
  const fade = ctx.createLinearGradient(0, 0, 0, canvas.height);
  fade.addColorStop(0, bg.colors[0]);
  fade.addColorStop(1, bg.colors[1]);
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL("image/png");
  imageCache.set(id, url);
  return url;
}

/** The options for LiveKit's background processor (switchTo). */
export function processorOptions(id) {
  if (id === "blur") return { mode: "background-blur", blurRadius: 25 };
  const image = backgroundImage(id);
  if (image) return { mode: "virtual-background", imagePath: image };
  return { mode: "disabled" };
}
