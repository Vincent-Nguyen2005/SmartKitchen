/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { BRAND_COLORS, HAT_BAND, HAT_CIRCLES, markSvg } from "./brandMark";

const root = [process.cwd(), path.join(process.cwd(), "apps", "mobile")].find((dir) => existsSync(path.join(dir, "app.config.ts"))) as string;

test("the mark is centred in its 1024 box, one colour, no text", () => {
  const top = Math.min(...HAT_CIRCLES.map((circle) => circle.cy - circle.r));
  const bottom = HAT_BAND.y + HAT_BAND.height;
  const left = Math.min(...HAT_CIRCLES.map((circle) => circle.cx - circle.r));
  const right = Math.max(...HAT_CIRCLES.map((circle) => circle.cx + circle.r));
  assert.equal((top + bottom) / 2, 512);
  assert.equal((left + right) / 2, 512);
  const svg = markSvg();
  assert.ok(svg.includes(`fill="${BRAND_COLORS.primary}"`));
  assert.ok(!/<text/i.test(svg), "no text in the logo");
  assert.ok(markSvg({ background: BRAND_COLORS.background }).includes(`fill="${BRAND_COLORS.background}"`));
});

/** Width × height from a PNG's IHDR chunk. */
const pngSize = (file: string): [number, number] => {
  const bytes = readFileSync(file);
  assert.equal(bytes.toString("ascii", 1, 4), "PNG", file);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

test("generated assets exist at the sizes Expo expects, and app.config.ts points at them", () => {
  const branding = path.join(root, "assets", "branding");
  for (const name of ["icon.png", "adaptive-icon.png", "monochrome-icon.png", "splash-icon.png"]) assert.deepEqual(pngSize(path.join(branding, name)), [1024, 1024], name);
  assert.deepEqual(pngSize(path.join(branding, "favicon.png")), [64, 64]);
  for (const name of ["icon-square.png", "icon-round.png", "adaptive-round.png", "splash-phone.png"]) assert.ok(existsSync(path.join(branding, "previews", name)), name);
  const config = readFileSync(path.join(root, "app.config.ts"), "utf8");
  const referenced = [...config.matchAll(/"\.\/(assets\/branding\/[^"]+)"/g)].map((match) => match[1]);
  // monochrome-icon.png is used twice (themed icon, notification icon), so compare the distinct files.
  assert.deepEqual([...new Set(referenced)].sort(), ["assets/branding/adaptive-icon.png", "assets/branding/favicon.png", "assets/branding/icon.png", "assets/branding/monochrome-icon.png", "assets/branding/splash-icon.png"]);
  for (const file of referenced) assert.ok(existsSync(path.join(root, file)), file);
  assert.match(config, /name: "SmartKitchen"/);
});
