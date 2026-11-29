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
