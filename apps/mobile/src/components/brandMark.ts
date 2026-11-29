/**
 * The SmartKitchen mark (original design): a minimal chef hat (three puffs, a body and a separate band) with a leaf
 * cut out of it as negative space. One colour, so the same shape works as the app icon, the Android adaptive /
 * monochrome (themed) icon, the splash image, the web favicon and the in-app <AppLogo>. No text, no third-party marks.
 *
 * Pure data + an SVG string builder (no React Native): used by components/AppLogo.tsx and by
 * scripts/branding/generate.mjs, which renders every PNG from these exact paths.
 */
export const BRAND_COLORS = {
  /** Theme primary (theme/tokens.ts colors.primary). */
  primary: "#2F6B5F",
  /** Theme background (theme/tokens.ts colors.background): icon and splash background. */
  background: "#F4F7F2",
} as const;

/** All shapes live in a 1024 × 1024 box; the mark spans x 280–744, y 285–739 (464 × 454), centred on (512, 512). */
export const MARK_VIEWBOX = 1024;

/** The hat: three puffs and the body (the leaf is cut out of this group). */
export const HAT_CIRCLES = [
  { cx: 392, cy: 479, r: 112 },
  { cx: 512, cy: 419, r: 134 },
  { cx: 632, cy: 479, r: 112 },
] as const;
export const HAT_BODY = { x: 330, y: 469, width: 364, height: 150, rx: 40 } as const;
/** The band under the hat, a separate piece. */
export const HAT_BAND = { x: 362, y: 643, width: 300, height: 96, rx: 28 } as const;
/** The leaf (negative space) and its vein. */
export const LEAF_PATH = "M452 587 C452 489 520 431 600 419 C604 509 548 579 452 587 Z";
export const VEIN_PATH = "M474 567 Q530 509 584 441";
export const VEIN_WIDTH = 14;

/**
 * The mark as an SVG document. `scale` grows the mark around the centre (1 = 464 px wide in a 1024 canvas);
 * `background` fills the whole canvas (omit for a transparent PNG, e.g. the adaptive foreground or the splash image).
 */
export function markSvg(options: { color?: string; background?: string | null; scale?: number; size?: number } = {}): string {
  const color = options.color ?? BRAND_COLORS.primary;
  const scale = options.scale ?? 1;
  const size = options.size ?? MARK_VIEWBOX;
  const transform = `translate(512 512) scale(${scale}) translate(-512 -512)`;
  const circles = HAT_CIRCLES.map((c) => `<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}"/>`).join("");
  const body = `<rect x="${HAT_BODY.x}" y="${HAT_BODY.y}" width="${HAT_BODY.width}" height="${HAT_BODY.height}" rx="${HAT_BODY.rx}"/>`;
  const band = `<rect x="${HAT_BAND.x}" y="${HAT_BAND.y}" width="${HAT_BAND.width}" height="${HAT_BAND.height}" rx="${HAT_BAND.rx}"/>`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${MARK_VIEWBOX} ${MARK_VIEWBOX}">`,
    "<defs><mask id=\"leaf-cut\" maskUnits=\"userSpaceOnUse\" x=\"0\" y=\"0\" width=\"1024\" height=\"1024\">",
    "<rect width=\"1024\" height=\"1024\" fill=\"#fff\"/>",
    `<path d="${LEAF_PATH}" fill="#000"/>`,
    `<path d="${VEIN_PATH}" fill="none" stroke="#fff" stroke-width="${VEIN_WIDTH}" stroke-linecap="round"/>`,
    "</mask></defs>",
    options.background ? `<rect width="1024" height="1024" fill="${options.background}"/>` : "",
    `<g transform="${transform}" fill="${color}">`,
    `<g mask="url(#leaf-cut)">${circles}${body}</g>`,
    band,
    "</g>",
    "</svg>",
  ].join("");
}
