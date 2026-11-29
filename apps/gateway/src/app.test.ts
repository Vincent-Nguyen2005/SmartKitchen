import { afterEach, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { createApp, DEFAULT_CORS_ORIGINS, resolveCorsOrigins } from "./app";

const originalCorsOrigins = process.env.CORS_ORIGINS;

afterEach(() => {
  if (originalCorsOrigins === undefined) delete process.env.CORS_ORIGINS;
  else process.env.CORS_ORIGINS = originalCorsOrigins;
});

describe("gateway", () => {
  it("keeps health endpoints available", async () => {
    const response = await request(createApp()).get("/health");
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("OK");
  });

  it("returns a consistent unknown route error", async () => {
    const response = await request(createApp()).get("/api/no-such-route");
    expect(response.status).toBe(404);
    expect(response.body.error).toBe("ROUTE_NOT_FOUND");
  });

  it.each(["http://localhost:8081", "http://localhost:8082", "http://127.0.0.1:8083"])(
    "allows Expo preflight from %s with the requested headers",
    async (origin) => {
      process.env.CORS_ORIGINS = "http://allowed.example";
      const response = await request(createApp()).options("/api/auth/login")
        .set("Origin", origin)
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "Authorization, Content-Type, ngrok-skip-browser-warning, X-Refresh-Token-Mode");
      expect(response.status).toBe(204);
      expect(response.headers["access-control-allow-origin"]).toBe(origin);
      expect(response.headers["access-control-allow-methods"]).toContain("POST");
      expect(response.headers["access-control-allow-headers"].toLowerCase()).toContain("authorization");
      expect(response.headers["access-control-allow-headers"].toLowerCase()).toContain("content-type");
      expect(response.headers["access-control-allow-headers"].toLowerCase()).toContain("ngrok-skip-browser-warning");
    },
  );

  it("keeps configured origins and rejects unrelated or malformed origins", async () => {
    process.env.CORS_ORIGINS = "https://allowed.example";
    const app = createApp();
    for (const origin of ["https://allowed.example", "http://localhost:8081"]) {
      const response = await request(app).options("/api/auth/login")
        .set("Origin", origin).set("Access-Control-Request-Method", "POST");
      expect(response.headers["access-control-allow-origin"]).toBe(origin);
    }
    for (const origin of ["https://evil.example", "http://localhost:8080", "http://localhost.evil.example:8082"]) {
      const response = await request(app).options("/api/auth/login")
        .set("Origin", origin).set("Access-Control-Request-Method", "POST");
      expect(response.status).toBe(403);
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    }
    const response = await request(app).get("/api/auth/login").set("Origin", "https://evil.example");
    expect(response.status).toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("CORS origins and security headers (QA 2026-11, L1 / L2)", () => {
  it("never honours a wildcard and defaults to the Expo web dev origins", async () => {
    expect(resolveCorsOrigins(undefined)).toEqual(DEFAULT_CORS_ORIGINS);
    expect(resolveCorsOrigins("*")).toEqual(DEFAULT_CORS_ORIGINS);
    expect(resolveCorsOrigins(" https://app.example/ , *, http://localhost:8081")).toEqual(["https://app.example", "http://localhost:8081"]);
    process.env.CORS_ORIGINS = "*";
    const response = await request(createApp()).get("/health").set("Origin", "https://evil.example");
    expect(response.status).toBe(403);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("allows the configured tunnel origin when unset defaults are replaced", async () => {
    process.env.CORS_ORIGINS = "https://demo.ngrok-free.dev";
    const response = await request(createApp()).options("/api/auth/login")
      .set("Origin", "https://demo.ngrok-free.dev").set("Access-Control-Request-Method", "POST");
    expect(response.headers["access-control-allow-origin"]).toBe("https://demo.ngrok-free.dev");
  });

  it("sets JSON-API security headers and no X-Powered-By, also on proxied responses", async () => {
    const upstreamApp = express(); // Express sends X-Powered-By by default
    upstreamApp.use((_req, res) => res.json({ ok: true }));
    const upstream = await new Promise<Server>((resolve) => { const server = upstreamApp.listen(0, () => resolve(server)); });
    const saved = process.env.RECIPE_SERVICE_URL;
    process.env.RECIPE_SERVICE_URL = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    try {
      const app = createApp({ jwtSecret: "test-secret" });
      for (const path of ["/health", "/api/recipes/anything"]) {
        const response = await request(app).get(path);
        expect(response.status).toBe(200);
        expect(response.headers["x-powered-by"]).toBeUndefined();
        expect(response.headers["content-security-policy"]).toBe("default-src 'none';frame-ancestors 'none'");
        expect(response.headers["cross-origin-resource-policy"]).toBe("cross-origin");
        expect(response.headers["x-content-type-options"]).toBe("nosniff");
        expect(response.headers["strict-transport-security"]).toContain("max-age=");
        expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
      }
    } finally {
      if (saved === undefined) delete process.env.RECIPE_SERVICE_URL; else process.env.RECIPE_SERVICE_URL = saved;
      await new Promise((resolve) => upstream.close(resolve));
    }
  });
});
