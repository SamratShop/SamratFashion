import { Request, Response } from "express";
import mongoose from "mongoose";
import { ObservableRequest } from "../middleware/observability";
import { isBulkOrderEnabled, isCustomDesignEnabled } from "../config/features";
import { isStrictProductionOrStaging } from "../config/env";

// 1. Liveness Controller (Does not check database/external APIs)
export const getLiveness = (req: Request, res: Response) => {
  res.status(200).json({
    status: "ok",
    service: "samrat-fashion-backend",
    timestamp: new Date().toISOString()
  });
};

// 2. Readiness Controller (Checks database connection readiness)
export const getReadiness = (req: Request, res: Response) => {
  const isDbConnected = mongoose.connection.readyState === 1;

  if (isDbConnected) {
    return res.status(200).json({
      status: "ready",
      database: "connected",
      service: "samrat-fashion-backend"
    });
  }

  return res.status(503).json({
    status: "unavailable",
    database: "disconnected",
    service: "samrat-fashion-backend"
  });
};

// 3. Admin Diagnostics Controller (Requires Admin Role)
export const getAdminDiagnostics = (req: Request, res: Response) => {
  const obsReq = req as ObservableRequest;
  const isDbConnected = mongoose.connection.readyState === 1;

  const hasRazorpayConfig = Boolean(
    process.env.RAZORPAY_KEY_ID &&
    process.env.RAZORPAY_KEY_SECRET &&
    process.env.RAZORPAY_KEY_ID !== 'dummy_key'
  );

  const hasNimbusPostConfig = Boolean(
    process.env.NIMBUSPOST_API_KEY?.trim() &&
    process.env.NIMBUSPOST_API_SECRET?.trim()
  );
  const rawLogisticsProvider = (process.env.LOGISTICS_PROVIDER || 'nimbuspost').trim().toLowerCase();
  const logisticsProviderType =
    rawLogisticsProvider === 'mock'
      ? 'mock'
      : rawLogisticsProvider === 'delhivery'
        ? 'nimbuspost'
        : rawLogisticsProvider;
  const hasLogisticsConfig = logisticsProviderType === 'nimbuspost'
    ? hasNimbusPostConfig
    : logisticsProviderType === 'mock'
      ? Boolean(process.env.ALLOW_LOGISTICS_MOCK === 'true' && !isStrictProductionOrStaging())
      : false;

  const emailProviderType = (process.env.EMAIL_PROVIDER || 'console').toLowerCase();
  const brevoKey = process.env.BREVO_API_KEY || process.env.EMAIL_API_KEY || '';
  const isBrevoSmtpKey = emailProviderType === 'brevo' && brevoKey.startsWith('xsmtpsib-');
  const emailProviderDisplay = isBrevoSmtpKey
    ? 'BREVO SMTP'
    : emailProviderType === 'brevo'
      ? 'BREVO API'
      : emailProviderType.toUpperCase();
  const hasEmailConfig = emailProviderType === 'brevo'
    ? (isBrevoSmtpKey ? Boolean(brevoKey && process.env.SMTP_USER?.trim()) : Boolean(brevoKey))
    : emailProviderType === 'smtp'
      ? Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
      : emailProviderType === 'resend'
        ? Boolean(process.env.RESEND_API_KEY || process.env.EMAIL_API_KEY)
        : emailProviderType === 'console'
          ? true
          : false;

  const overallSystemStatus = isDbConnected && hasRazorpayConfig ? 'HEALTHY' : isDbConnected ? 'DEGRADED' : 'UNAVAILABLE';

  res.status(200).json({
    status: overallSystemStatus,
    database: isDbConnected ? 'CONNECTED' : 'DISCONNECTED',
    paymentProvider: {
      provider: 'RAZORPAY',
      status: hasRazorpayConfig ? 'CONFIGURED' : 'NOT_CONFIGURED',
      verificationType: 'CONFIGURATION_ONLY'
    },
    logisticsProvider: {
      provider: logisticsProviderType.toUpperCase(),
      status: hasLogisticsConfig ? 'CONFIGURED' : 'NOT_CONFIGURED',
      verificationType: 'CONFIGURATION_ONLY'
    },
    emailProvider: {
      provider: emailProviderDisplay,
      status: hasEmailConfig ? 'CONFIGURED' : 'NOT_CONFIGURED',
      verificationType: 'CONFIGURATION_ONLY'
    },
    features: {
      customDesign: isCustomDesignEnabled(),
      bulkOrders: isBulkOrderEnabled()
    },
    requestId: obsReq.requestId || 'unknown'
  });
};
