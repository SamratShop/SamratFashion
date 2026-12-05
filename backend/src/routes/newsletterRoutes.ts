import express, { Request, Response } from "express";
import { NewsletterSubscriber } from "../models/NewsletterSubscriber";
import { trackOrderLimiter } from "../middleware/rateLimiters";
import { requireTurnstile } from "../middleware/turnstile";

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.post("/subscribe", trackOrderLimiter, requireTurnstile("newsletter"), async (req: Request, res: Response) => {
  try {
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const rawSource = typeof req.body?.source === "string" ? req.body.source.trim().slice(0, 64) : "footer";

    if (!rawEmail || rawEmail.length > 254 || !EMAIL_REGEX.test(rawEmail)) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address.",
        code: "INVALID_EMAIL",
      });
    }

    const existing = await NewsletterSubscriber.findOne({ email: rawEmail }).lean();
    if (existing) {
      return res.status(200).json({
        success: true,
        alreadySubscribed: true,
        message: "You are already subscribed for drop notifications.",
      });
    }

    await NewsletterSubscriber.create({
      email: rawEmail,
      source: rawSource || "footer",
      subscribedAt: new Date(),
    });

    return res.status(200).json({
      success: true,
      alreadySubscribed: false,
      message: "Subscribed for exclusive drop alerts.",
    });
  } catch (err: unknown) {
    // Handle concurrent duplicate-key race idempotently
    if ((err as { code?: number })?.code === 11000) {
      return res.status(200).json({
        success: true,
        alreadySubscribed: true,
        message: "You are already subscribed for drop notifications.",
      });
    }
    return res.status(500).json({
      success: false,
      message: "Failed to subscribe to newsletter. Please try again later.",
    });
  }
});

export default router;
