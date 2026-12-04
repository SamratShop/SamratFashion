import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { getMyLoyalty, getMyInfluencerDashboard } from "../controllers/loyaltyController";

const router = Router();

router.get("/me", requireAuth, getMyLoyalty);
router.get("/influencer-dashboard", requireAuth, getMyInfluencerDashboard);

export default router;
