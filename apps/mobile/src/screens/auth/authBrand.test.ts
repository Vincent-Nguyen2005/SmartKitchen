/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { authBrandSizes, BRAND_NAME, LOGIN_FORM_GAP } from "./authBrand";

const root = [path.join(process.cwd(), "src"), path.join(process.cwd(), "apps", "mobile", "src")].find((dir) => existsSync(dir)) as string;
const source = (file: string) => readFileSync(path.join(root, "screens", "auth", file), "utf8");

test("brand block sizes: 88 / 24 on Đăng nhập, 64 / 20 on the longer forms; 12 px and 28 px gaps", () => {
  assert.deepEqual(authBrandSizes("large"), { logo: 88, wordmark: 24, logoGap: 12, titleGap: 28 });
  assert.deepEqual(authBrandSizes("compact"), { logo: 64, wordmark: 20, logoGap: 12, titleGap: 28 });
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

test("Đăng nhập: large brand block without a title, 32 px to the form, centred above the pinned footer; old texts gone", () => {
  const login = source("LoginScreen.tsx");
  assert.equal(LOGIN_FORM_GAP, 32);
  assert.match(login, /<AuthBrandHeader variant="large" bottomGap=\{LOGIN_FORM_GAP\} screenLabel="Đăng nhập" \/>/);
  assert.doesNotMatch(login, /Chào mừng trở lại|styles\.title/);
  assert.match(login, /main: \{ flexGrow: 1, justifyContent: "center"/);
  assert.doesNotMatch(login, /justifyContent: "space-between"/);
  assert.doesNotMatch(login, /SMARTKITCHEN|kicker|Đăng nhập để quản lý căn bếp/);
  // The footer stays outside the centred group, at the bottom.
  assert.ok(login.indexOf("Chưa có tài khoản?") > login.indexOf("<View style={styles.main}>"));
  assert.match(login, /KeyboardAvoidingView/);
});

test("Đăng ký and Quên mật khẩu: compact brand block and centred titles", () => {
  for (const file of ["RegisterScreen.tsx", "ForgotPasswordScreen.tsx"]) {
    const screen = source(file);
    assert.match(screen, /<AuthBrandHeader variant="compact" \/>/, file);
    assert.match(screen, /title: \{ \.\.\.typography\.pageTitle, color: colors\.text, marginBottom: \d+, textAlign: "center" \}/, file);
  }
});

test("a screen without a visible title is still named for screen readers (brand block as its header)", () => {
  const header = source("AuthBrandHeader.tsx");
  assert.match(header, /accessible=\{screenLabel !== undefined\}/);
  assert.match(header, /accessibilityRole=\{screenLabel !== undefined \? "header" : undefined\}/);
  assert.match(header, /accessibilityLabel=\{screenLabel\}/);
  assert.match(header, /marginBottom: bottomGap \?\? sizes\.titleGap/);
});
