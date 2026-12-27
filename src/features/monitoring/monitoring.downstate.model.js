import mongoose from "mongoose";

const { Schema, model } = mongoose;

// One document per part or condition that is down right now ("part:ego:web",
// "condition:ego:cpu_high"), so the checker still knows after a restart. Small
// by design: a document is deleted as soon as its outage ends.
const monitorDownStateSchema = new Schema(
  {
    _id: { type: String },
    downSince: { type: Date, default: null },
  },
  { versionKey: false },
);

export const MonitorDownState = model("MonitorDownState", monitorDownStateSchema);
