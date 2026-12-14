import mongoose from "mongoose";
import { HISTORY_RETENTION_SECONDS } from "./monitoring.config.js";

const { Schema, model } = mongoose;

// One document per probe result (written once a minute per part by the
// background checker). Used only to compute 24h uptime — expired by MongoDB
// itself via the TTL index below, so the collection stays small.
const monitorCheckSchema = new Schema(
  {
    project: { type: String, required: true },
    part: { type: String, required: true, enum: ["web", "api", "worker", "serverPing"] },
    up: { type: Boolean, required: true },
    ms: { type: Number, default: null },
    checkedAt: { type: Date, required: true },
  },
  { versionKey: false },
);

monitorCheckSchema.index({ checkedAt: 1 }, { expireAfterSeconds: HISTORY_RETENTION_SECONDS });
monitorCheckSchema.index({ project: 1, part: 1, checkedAt: 1 });

export const MonitorCheck = model("MonitorCheck", monitorCheckSchema);
