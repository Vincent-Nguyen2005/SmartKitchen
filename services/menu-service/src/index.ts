import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import healthRouter from "./routes/health.route";
import menuRouter from "./routes/menu.route";
import { PrismaClient } from "../node_modules/.prisma/client-menu";
import { lookupMemberships } from "./services/family-client";
import { runFamilyBackfillAtStartup } from "./services/family-backfill";
import { createInternalRouter } from "./routes/internal.route";
import { menuSync } from "./services/menu-sync";

dotenv.config();

const app = express();
app.disable("x-powered-by"); // no framework fingerprint (QA 2026-11, L2)
app.use(cors());
app.use(express.json());

app.use("/health", healthRouter);
// Service-to-service (recipe-service delete check); before the menu routes so "/internal" is never read as a menu id.
const menuClient = new PrismaClient();
const sync = menuSync(menuClient);
app.use("/internal", createInternalRouter(menuClient, {
  // Membership / profile changes (family-service, nutrition-service) and the morning push's breakfast.
  onFamilyChanged: (owner) => sync.changed(owner),
  ensureDay: (owner, day) => sync.ensure(owner, { days: [day] }),
}));
app.use("/api/menu", menuRouter);
app.use("/api/menus", menuRouter);
app.use("/", menuRouter);

const PORT = process.env.PORT || 4007;
app.listen(PORT, () => {
  console.log(`[menu-service] dang chay tai http://localhost:${PORT}`);
  // Menus belong to families: map older menus, dislike history and settings to families (idempotent, counts only).
  void runFamilyBackfillAtStartup(new PrismaClient(), lookupMemberships);
});
