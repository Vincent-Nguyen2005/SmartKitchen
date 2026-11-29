/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { authBrandSizes, BRAND_NAME, LOGIN_FORM_GAP } from "./authBrand";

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

test("Đăng nhập: logo + wordmark + form are one group at about 45 % of the space above the pinned footer", () => {
  const login = source("LoginScreen.tsx");
  // The group sits between two spacers sharing the free height 9 : 11; nothing else is centred or offset.
  assert.match(login, /spacerAbove: \{ flexGrow: 9 \}/);
  assert.match(login, /spacerBelow: \{ flexGrow: 11 \}/);
  assert.doesNotMatch(login, /paddingTop: topOffset|useAuthTopOffset|formArea/);
  const above = login.indexOf("<View style={styles.spacerAbove} />");
  const brand = login.indexOf("<AuthBrandHeader");
  const button = login.indexOf("styles.primaryButton,");
  const below = login.indexOf("<View style={styles.spacerBelow} />");
  const footer = login.indexOf("Chưa có tài khoản?");
  assert.ok(above < brand && brand < login.indexOf("Tên email") && login.indexOf("Quên mật khẩu?") < button && button < below && below < footer);
  // Short screens: the group starts at the content padding (24 px); the footer comes after the group.
  assert.match(login, /content: \{ flexGrow: 1, maxWidth: 560, padding: 24,/);
  assert.match(login, /KeyboardAvoidingView/);
  assert.doesNotMatch(login, /Chào mừng trở lại|SMARTKITCHEN|kicker|Đăng nhập để quản lý căn bếp/);
});

test("Đăng nhập spacing: wordmark → email 40, email → mật khẩu 14, mật khẩu → Quên mật khẩu? 10, Quên mật khẩu? → button 20", () => {
  const login = source("LoginScreen.tsx");
  assert.equal(LOGIN_FORM_GAP, 40);
  assert.match(login, /<AuthBrandHeader variant="large" bottomGap=\{LOGIN_FORM_GAP\} screenLabel="Đăng nhập" \/>/);
  const style = (name: string) => login.slice(login.indexOf(`  ${name}:`), login.indexOf("},", login.indexOf(`  ${name}:`)) + 2);
  assert.match(style("emailRow"), /marginBottom: 14/);
  assert.match(style("passwordRow"), /marginBottom: 0/);
  assert.match(style("forgotPassword"), /paddingBottom: 10, paddingTop: 10/);
  assert.match(style("primaryButton"), /marginTop: 10/);
});

test("Quên mật khẩu: the send button says 'Gửi mã'; resend stays 'Gửi lại mã'", () => {
  const forgot = source("ForgotPasswordScreen.tsx");
  assert.match(forgot, /"Gửi mã"/);
  assert.doesNotMatch(forgot, /Gửi mã đặt lại/);
  assert.match(forgot, />Gửi lại mã</);
  assert.match(source("OtpVerificationScreen.tsx"), /"Gửi lại mã"/);
});

test("Đăng ký and Quên mật khẩu have no brand block (original layout)", () => {
  for (const file of ["RegisterScreen.tsx", "ForgotPasswordScreen.tsx"]) {
    const screen = source(file);
    assert.doesNotMatch(screen, /AuthBrandHeader|AppLogo|useAuthTopOffset/, file);
  }
});
