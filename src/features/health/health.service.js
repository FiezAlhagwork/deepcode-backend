import mongoose from "mongoose";

const DB_CONNECTED = 1;

/** Liveness of this backend itself: the process answers, and MongoDB is connected. */
export const getHealth = () => ({
  status: "ok",
  database: mongoose.connection.readyState === DB_CONNECTED ? "ok" : "down",
});
