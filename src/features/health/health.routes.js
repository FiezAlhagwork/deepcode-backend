import { Router } from "express";
import { getHealth } from "./health.controller.js";

const router = Router();

// Public, no auth: polled by an external uptime service (e.g. UptimeRobot)
// so someone is alerted if THIS backend — which runs the project monitoring
// — goes down itself. Exposes nothing beyond "ok"/"down".
router.get("/", getHealth);

export default router;
