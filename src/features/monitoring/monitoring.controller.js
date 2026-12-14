import { sendSuccess } from "../../utils/apiResponse.js";
import * as monitoringService from "./monitoring.service.js";

export const getOverview = async (req, res, next) => {
  try {
    const projects = await monitoringService.getOverview();
    return sendSuccess(res, projects);
  } catch (error) {
    next(error);
  }
};
