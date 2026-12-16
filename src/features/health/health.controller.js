import { sendSuccess } from "../../utils/apiResponse.js";
import { AppError } from "../../utils/AppError.js";
import { getHealth as readHealth } from "./health.service.js";

export const getHealth = async (req, res, next) => {
  try {
    const health = await readHealth();

    if (health.database !== "ok") {
      return next(new AppError("Database unavailable.", 503, "DATABASE_UNAVAILABLE"));
    }

    return sendSuccess(res, health);
  } catch (error) {
    return next(error);
  }
};
