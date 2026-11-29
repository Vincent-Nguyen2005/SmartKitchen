import assert from "node:assert/strict";
import { test } from "node:test";
import express, { type Request, type Response } from "express";
import type { PrismaClient } from ".prisma/client-auth";
import type { AuthController } from "../controllers/auth.controller";
import { createAccountLimiter } from "./account-limit";
import { createAuthRouter } from "./auth.routes";

/** The real auth router with a stub controller: login answers 200 for the right password, 401 otherwise. */
const serve = async (max: number) => {
  let clock = 1_000_000;
  const limiter = createAccountLimiter({ max, windowMs: 60_000, now: () => clock });
  const ok = (_request: Request, response: Response) => { response.status(200).json({ ok: true }); };
  const controller = new Proxy({}, {
    get: (_target, name) => (name === "login"
      ? (request: Request, response: Response) => { response.status(request.body?.password === "right" ? 200 : 401).json({}); }
      : ok),
  }) as unknown as AuthController;
  const app = express();
  app.use(express.json());
  app.use("/", createAuthRouter({} as PrismaClient, controller, limiter));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const post = async (path: string, body: unknown, method = "POST") => {
    const response = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, retryAfter: response.headers.get("retry-after"), body: await response.json().catch(() => null) };
  };
  return { post, close: () => new Promise<void>((resolve) => server.close(() => resolve())), advance: (ms: number) => { clock += ms; } };
};

test("credential routes are limited per account (e-mail, case-insensitive), separately per group; other accounts pass", async () => {
  const app = await serve(3);
  try {
    for (let index = 0; index < 3; index += 1) assert.equal((await app.post("/verify-otp", { email: "a@example.test", otpCode: "000000" })).status, 200);
    const limited = await app.post("/resend-otp", { email: " A@Example.TEST " });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error, "RATE_LIMITED");
    assert.equal(limited.retryAfter, "60");
    assert.equal((await app.post("/verify-otp", { email: "b@example.test" })).status, 200);
    assert.equal((await app.post("/password-reset/request", { email: "a@example.test" })).status, 200); // own group
    // refresh / logout / PATCH /me are never counted here.
    for (let index = 0; index < 5; index += 1) {
      assert.equal((await app.post("/refresh", { email: "a@example.test" })).status, 200);
      assert.equal((await app.post("/logout", { email: "a@example.test" })).status, 200);
      assert.equal((await app.post("/me", { email: "a@example.test" }, "PATCH")).status, 200);
    }
    app.advance(60_000);
    assert.equal((await app.post("/verify-otp", { email: "a@example.test" })).status, 200);
  } finally {
    await app.close();
  }
});

test("login: wrong passwords count per account; a successful sign-in clears the window", async () => {
  const app = await serve(3);
  try {
    assert.equal((await app.post("/login", { email: "c@example.test", password: "wrong" })).status, 401);
    assert.equal((await app.post("/login", { email: "c@example.test", password: "wrong" })).status, 401);
    assert.equal((await app.post("/login", { email: "c@example.test", password: "right" })).status, 200);
    for (let index = 0; index < 3; index += 1) assert.equal((await app.post("/login", { email: "c@example.test", password: "wrong" })).status, 401);
    assert.equal((await app.post("/login", { email: "c@example.test", password: "right" })).status, 429);
  } finally {
    await app.close();
  }
});
