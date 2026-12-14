import { Router } from "express";
import { requireAuth, requireRole } from "../auth/clerk.middleware.js";
import { getOverview } from "./monitoring.controller.js";

const router = Router();

// Dashboard only — read-only view of server + uptime state. The checks
// themselves run in the background (monitoring.checker.js), not per request.
router.get("/overview", requireAuth, requireRole("admin", "super_admin"), getOverview);

export default router;
