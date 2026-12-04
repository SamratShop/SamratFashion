import { Request, Response } from "express";
import { catchAsync } from "../utils/catchAsync";
import { AppError } from "../utils/AppError";
import {
  getCustomerLoyaltySummary,
  getInfluencerDashboard,
} from "../services/loyalty/loyaltyService";

interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

export const getMyLoyalty = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user?.id) {
    throw new AppError("Not authenticated", 401, "UNAUTHORIZED");
  }
  const data = await getCustomerLoyaltySummary(req.user.id);
  res.status(200).json({ success: true, data });
});

export const getMyInfluencerDashboard = catchAsync(async (req: AuthRequest, res: Response) => {
  if (!req.user?.id) {
    throw new AppError("Not authenticated", 401, "UNAUTHORIZED");
  }
  const data = await getInfluencerDashboard(req.user.id);
  res.status(200).json({ success: true, data });
});
