/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { authBrandSizes, authTopOffset, BRAND_NAME, LOGIN_FORM_GAP } from "./authBrand";

const root = [path.join(process.cwd(), "src"), path.join(process.cwd(), "apps", "mobile", "src")].find((dir) => existsSync(dir)) as string;
const source = (file: string) => readFileSync(path.join(root, "screens", "auth", file), "utf8");

test("brand block: 88 px logo, 24 px 'SmartKitchen' wordmark, 12 px between them", () => {
  const sizes = authBrandSizes();
  assert.equal(sizes.logo, 88);
  assert.equal(sizes.wordmark, 24);
  assert.equal(sizes.logoGap, 12);
  assert.equal(BRAND_NAME, "SmartKitchen");
});

test("the brand block renders the logo and the 'SmartKitchen' wordmark, centred, no tagline", () => {
  const header = source("AuthBrandHeader.tsx");
  assert.match(header, /<AppLogo size=\{sizes\.logo\}/);
  assert.match(header, /\{BRAND_NAME\}/);
  assert.match(header, /alignItems: "center"/);
  assert.match(header, /textAlign: "center"/);
  // Only the logo and the wordmark: one Text element.
  assert.equal(header.match(/<Text\b/g)?.length, 1);
});

test("a screen without a visible title is still named for screen readers (brand block as its header)", () => {
  const header = source("AuthBrandHeader.tsx");
  assert.match(header, /accessible=\{screenLabel !== undefined\}/);
  assert.match(header, /accessibilityRole=\{screenLabel !== undefined \? "header" : undefined\}/);
  assert.match(header, /accessibilityLabel=\{screenLabel\}/);
});

test("top offset: 15 % of the height inside the safe area, clamped to 40–120 px", () => {
  assert.equal(authTopOffset(600), 90);   // 360 × 640 phone minus status / navigation bars
  assert.equal(authTopOffset(760), 114);  // a normal phone: around the upper fifth
  assert.equal(authTopOffset(200), 40);   // tiny: never under 40 (notch)
  assert.equal(authTopOffset(1200), 120); // tablet / tall web window: never over 120
});

test("Đăng nhập: brand block at the top offset; the form centred between the wordmark and the footer (≥ 32 px gaps)", () => {
  const login = source("LoginScreen.tsx");
  assert.equal(LOGIN_FORM_GAP, 32);
  assert.match(login, /contentContainerStyle=\{\[styles\.content, \{ paddingTop: topOffset \}\]\}/);
  assert.match(login, /<AuthBrandHeader variant="large" bottomGap=\{0\} screenLabel="Đăng nhập" \/>/);
  assert.match(login, /formArea: \{ flexGrow: 1, justifyContent: "center", paddingVertical: LOGIN_FORM_GAP \}/);
  // Order: brand block, then the form area (inputs, Quên mật khẩu?, button), then the pinned footer.
  const brand = login.indexOf("<AuthBrandHeader");
  const form = login.indexOf("<View style={styles.formArea}>");
  assert.ok(brand < form && form < login.indexOf("Tên email") && login.indexOf("Quên mật khẩu?") < login.indexOf("Chưa có tài khoản?"));
  assert.doesNotMatch(login, /Chào mừng trở lại|SMARTKITCHEN|kicker|Đăng nhập để quản lý căn bếp/);
  assert.match(login, /KeyboardAvoidingView/);
});

test("Đăng ký and Quên mật khẩu have no brand block (original layout)", () => {
  for (const file of ["RegisterScreen.tsx", "ForgotPasswordScreen.tsx"]) {
    const screen = source(file);
    assert.doesNotMatch(screen, /AuthBrandHeader|AppLogo|useAuthTopOffset/, file);
  }
});
