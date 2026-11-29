const hues = [0, 215, 116, 326, 51, 270, 166, 30, 190, 82];
const firstLightness = [66, 82, 50];

function mascotColor(slot: number) {
  const pass = Math.floor(slot / hues.length);
  const hue = hues[slot % hues.length];
  let lightness = firstLightness[pass];
  if (lightness === undefined) {
    // Bisect each unused interval so later passes fill the spaces between earlier shades.
    const index = pass - 1;
    const depth = Math.floor(Math.log2(index));
    const divisions = 2 ** depth;
    const midpoint = (2 * (index - divisions) + 1) / (2 * divisions);
    lightness = 50 + midpoint * 32;
  }
  return `hsl(${hue} 72% ${lightness}%)`;
}

export function ChatMascot({ slot, size = 28 }: { slot?: number | null; size?: number }) {
  const coat = slot == null ? "#adb4be" : mascotColor(slot);
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 32 32">
    <path fill={coat} d="M6 13V7c0-3 2-4 4-2l4 4h4l4-4c2-2 4-1 4 2v6c2 2 3 4 3 7 0 6-5 9-13 9S3 26 3 20c0-3 1-5 3-7Z" />
    <ellipse fill="#fff" cx="16" cy="23" rx="8" ry="5" />
    <path fill="#1c2430" d="M10 16a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm12 0a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm-8 6c0-1 4-1 4 0 0 1-1 2-2 2s-2-1-2-2Z" />
  </svg>;
}
