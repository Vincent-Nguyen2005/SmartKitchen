/**
 * App icon, adaptive / monochrome icons, splash image, favicon and preview PNGs from ONE source logo.
 *
 *   node apps/mobile/scripts/branding/generate.mjs
 *
 * Source: apps/mobile/assets/branding/logo.svg, else logo.png (a logo Huy adds replaces the original design: drop it
 * there and run this again). Without either, the original SmartKitchen mark (src/components/brandMark.ts) is written
 * to logo.svg first. The source is the mark alone on a transparent canvas, centred, with margin around it.
 *
 * Writes (apps/mobile/assets/branding/):
 *   icon.png                1024² — the mark on the theme background (iOS / Expo icon; the stores round the corners)
 *   adaptive-icon.png       1024² — Android adaptive foreground, transparent (background colour in app.config.ts)
 *   monochrome-icon.png     1024² — Android 13 themed icon: white mark, transparent (the system tints it)
 *   splash-icon.png         1024² — the mark, transparent (expo-splash-screen: centred on the background colour)
 *   favicon.png             64²   — web
 *   previews/*.png          icon in square / round masks, adaptive and themed looks, a phone-sized splash
 * Needs sharp (already a dependency of admin-service; hoisted to the repo's node_modules). Node 22.18+ (imports TS).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { BRAND_COLORS, markSvg } from "../../src/components/brandMark.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../../assets/branding");
const previews = path.join(out, "previews");
mkdirSync(previews, { recursive: true });

const SIZE = 1024;
const svgSource = path.join(out, "logo.svg");
const pngSource = path.join(out, "logo.png");
if (!existsSync(svgSource) && !existsSync(pngSource)) writeFileSync(svgSource, `${markSvg()}\n`);
const source = existsSync(svgSource) ? readFileSync(svgSource) : readFileSync(pngSource);
const isSvg = existsSync(svgSource);
console.log(`source: ${path.basename(isSvg ? svgSource : pngSource)}`);

const hex = (value) => ({ r: parseInt(value.slice(1, 3), 16), g: parseInt(value.slice(3, 5), 16), b: parseInt(value.slice(5, 7), 16), alpha: 1 });
const transparent = { r: 0, g: 0, b: 0, alpha: 0 };

/** The source mark on a transparent SIZE² canvas, grown (scale > 1) or shrunk around the centre. */
async function mark(scale) {
  const rendered = Math.round(SIZE * scale);
  const image = sharp(source, isSvg ? { density: Math.max(72, Math.round(72 * scale * 2)) } : {}).resize(rendered, rendered, { fit: "contain", background: transparent }).png();
  if (rendered >= SIZE) {
    const offset = Math.floor((rendered - SIZE) / 2);
    return sharp(await image.toBuffer()).extract({ left: offset, top: offset, width: SIZE, height: SIZE }).png().toBuffer();
  }
  return sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: transparent } })
    .composite([{ input: await image.toBuffer(), gravity: "centre" }]).png().toBuffer();
}

const onBackground = async (input, color = BRAND_COLORS.background, size = SIZE) =>
  sharp({ create: { width: size, height: size, channels: 4, background: hex(color) } }).composite([{ input, gravity: "centre" }]).png().toBuffer();

/** A white copy of a transparent image (alpha kept): the Android themed icon. */
async function white(input) {
  const alpha = await sharp(input).ensureAlpha().extractChannel(3).toBuffer();
  return sharp({ create: { width: SIZE, height: SIZE, channels: 3, background: { r: 255, g: 255, b: 255 } } }).joinChannel(alpha).png().toBuffer();
}

/** Mask a square image with an SVG shape (previews only). */
async function masked(input, shape, size = 512) {
  const resized = await sharp(input).resize(size, size).png().toBuffer();
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${shape(size)}</svg>`);
  return sharp(resized).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
}
const circle = (size) => `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/>`;
const rounded = (size) => `<rect width="${size}" height="${size}" rx="${size * 0.225}" fill="#fff"/>`;

const write = async (file, buffer) => { await sharp(buffer).toFile(file); console.log(`wrote ${path.relative(path.resolve(here, "../.."), file)}`); };

// Icon: the mark large enough to read (≈ 62 % of the width) on the theme background.
const iconMark = await mark(1.35);
const icon = await onBackground(iconMark);
await write(path.join(out, "icon.png"), icon);
// Adaptive foreground: inside the 66 % safe circle (launchers crop up to a circle / squircle).
const adaptive = await mark(1.05);
await write(path.join(out, "adaptive-icon.png"), adaptive);
await write(path.join(out, "monochrome-icon.png"), await white(adaptive));
// Splash image: the mark alone (expo-splash-screen draws it centred at imageWidth on the background colour).
await write(path.join(out, "splash-icon.png"), await mark(1.6));
await write(path.join(out, "favicon.png"), await sharp(icon).resize(64, 64).png().toBuffer());

// Previews for review (not used by the app).
await write(path.join(previews, "icon-square.png"), await masked(icon, rounded));
await write(path.join(previews, "icon-round.png"), await masked(icon, circle));
await write(path.join(previews, "adaptive-round.png"), await masked(await onBackground(adaptive), circle));
await write(path.join(previews, "adaptive-squircle.png"), await masked(await onBackground(adaptive), rounded));
await write(path.join(previews, "themed-monochrome.png"), await masked(await onBackground(await white(adaptive), "#3B4A45"), circle));
// A 1080 × 2340 phone with the splash: the image at 200 dp (× 3 = 600 px) on the background colour.
const splashMark = await sharp(await mark(1.6)).resize(600, 600).png().toBuffer();
await write(path.join(previews, "splash-phone.png"), await sharp({ create: { width: 1080, height: 2340, channels: 4, background: hex(BRAND_COLORS.background) } }).composite([{ input: splashMark, gravity: "centre" }]).png().toBuffer());

// Store listing assets (Google Play): store/icon-512.png, store/feature-1024x500.png (+ .jpg), previews/store-listing.png.
const store = path.join(out, "store");
mkdirSync(store, { recursive: true });
// Hi-res icon: 512², 32-bit with alpha (opaque, like icon.png: Play rounds the corners itself).
await write(path.join(store, "icon-512.png"), await sharp(icon).resize(512, 512, { kernel: "lanczos3" }).ensureAlpha().png().toBuffer());

// Feature graphic: 1024 × 500, no alpha. The mark (300 px tall) on the left, wordmark and tagline on the right, the
// group centred. Text is rendered by librsvg with a system font (Segoe UI on Windows; Arial / sans-serif elsewhere,
// so the exact letter shapes depend on the machine that runs this).
const FEATURE = { width: 1024, height: 500, markHeight: 300, gap: 56, margin: 72 };
const FONT = "Segoe UI, Arial, Helvetica, sans-serif";
const MUTED = "#65746C"; // theme/tokens.ts colors.muted
const trimmed = async (input) => sharp(await sharp(input).trim({ threshold: 1 }).png().toBuffer());
const featureMark = await (await trimmed(await mark(1))).resize({ height: FEATURE.markHeight }).png().toBuffer();
const markWidth = (await sharp(featureMark).metadata()).width;
const textSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="220">`
  + `<text x="4" y="92" font-family="${FONT}" font-weight="700" font-size="88" fill="${BRAND_COLORS.primary}">SmartKitchen</text>`
  + `<text x="6" y="176" font-family="${FONT}" font-size="38" fill="${MUTED}">Quản lý bếp gia đình thông minh</text></svg>`;
let text = await (await trimmed(Buffer.from(textSvg))).png().toBuffer();
const maxText = FEATURE.width - 2 * FEATURE.margin - markWidth - FEATURE.gap;
if ((await sharp(text).metadata()).width > maxText) text = await sharp(text).resize({ width: maxText }).png().toBuffer();
const textSize = await sharp(text).metadata();
const left = Math.round((FEATURE.width - (markWidth + FEATURE.gap + textSize.width)) / 2);
const feature = await sharp({ create: { width: FEATURE.width, height: FEATURE.height, channels: 3, background: hex(BRAND_COLORS.background) } })
  .composite([
    { input: featureMark, left, top: Math.round((FEATURE.height - FEATURE.markHeight) / 2) },
    { input: text, left: left + markWidth + FEATURE.gap, top: Math.round((FEATURE.height - textSize.height) / 2) },
  ])
  .flatten({ background: hex(BRAND_COLORS.background) }).removeAlpha().png().toBuffer();
await write(path.join(store, "feature-1024x500.png"), feature);
// JPEG copy in case the store rejects the PNG.
await write(path.join(store, "feature-1024x500.jpg"), await sharp(feature).jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer());

// Preview: the feature graphic above the hi-res icon (rounded as Play shows it), for review only.
const storeIcon = await masked(icon, rounded, 256);
await write(path.join(previews, "store-listing.png"), await sharp({ create: { width: 1104, height: 860, channels: 4, background: hex("#FFFFFF") } })
  .composite([{ input: feature, left: 40, top: 40 }, { input: storeIcon, left: 40, top: 564 }]).png().toBuffer());

// Check what the store requires: exact sizes, alpha on the icon, none on the feature graphic.
for (const [file, width, height, alpha] of [["icon-512.png", 512, 512, true], ["feature-1024x500.png", 1024, 500, false], ["feature-1024x500.jpg", 1024, 500, false]]) {
  const meta = await sharp(path.join(store, file)).metadata();
  const ok = meta.width === width && meta.height === height && meta.hasAlpha === alpha;
  console.log(`${ok ? "ok" : "FAIL"} store/${file}: ${meta.width}×${meta.height} ${meta.format} channels=${meta.channels} alpha=${meta.hasAlpha}`);
  if (!ok) process.exitCode = 1;
}
