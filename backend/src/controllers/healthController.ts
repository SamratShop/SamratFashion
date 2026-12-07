import { Request, Response } from "express";
import mongoose from "mongoose";
import axios from "axios";
import { v2 as cloudinary } from "cloudinary";
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { ObservableRequest } from "../middleware/observability";
import { isBulkOrderEnabled, isCustomDesignEnabled } from "../config/features";
import { isStrictProductionOrStaging } from "../config/env";
import { Payment } from "../models/Payment";
import { razorpayProvider } from "../services/payment/RazorpayProvider";
import { nimbusPostClient } from "../services/logistics/NimbusPostClient";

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
export const getAdminDiagnostics = async (req: Request, res: Response) => {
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

  const activeImageProvider = (process.env.IMAGE_PROVIDER || 'local').trim().toLowerCase();
  const isR2Active = activeImageProvider === 'r2';

  const hasR2Config = Boolean(
    process.env.R2_ACCOUNT_ID?.trim() &&
    process.env.R2_ACCESS_KEY_ID?.trim() &&
    process.env.R2_SECRET_ACCESS_KEY?.trim() &&
    process.env.R2_BUCKET_NAME?.trim() &&
    process.env.R2_PUBLIC_URL?.trim()?.startsWith('https://')
  );

  const hasCloudinaryConfig = Boolean(
    process.env.CLOUDINARY_CLOUD_NAME?.trim() &&
    process.env.CLOUDINARY_API_KEY?.trim() &&
    process.env.CLOUDINARY_API_SECRET?.trim()
  );

  // Fetch live non-blocking metrics in parallel
  const [dbStatsRes, rzpSettlementsRes, paymentAggRes, nimbusWalletRes, brevoAccountRes, mediaUsageRes] =
    await Promise.allSettled([
      isDbConnected && mongoose.connection.db
        ? mongoose.connection.db.stats()
        : Promise.resolve(null),
      hasRazorpayConfig
        ? razorpayProvider.fetchRecentSettlements()
        : Promise.resolve({ latestAmountRupees: null, latestSettledAt: null, settledCount: 0 }),
      isDbConnected
        ? Payment.aggregate([
            { $match: { status: 'CAPTURED' } },
            { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
          ])
        : Promise.resolve([]),
      hasLogisticsConfig && logisticsProviderType === 'nimbuspost'
        ? nimbusPostClient.getWalletBalance()
        : Promise.resolve(null),
      emailProviderType === 'brevo' && brevoKey && !isBrevoSmtpKey
        ? axios.get('https://api.brevo.com/v3/account', {
            headers: { 'api-key': brevoKey, Accept: 'application/json' },
            timeout: 4000,
          })
        : Promise.resolve(null),
      isR2Active
        ? (hasR2Config
            ? (async () => {
                const client = new S3Client({
                  endpoint: `https://${process.env.R2_ACCOUNT_ID!.trim()}.r2.cloudflarestorage.com`,
                  region: 'auto',
                  credentials: {
                    accessKeyId: process.env.R2_ACCESS_KEY_ID!.trim(),
                    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!.trim(),
                  },
                  forcePathStyle: false,
                });
                const bucket = process.env.R2_BUCKET_NAME!.trim();
                let totalBytes = 0;
                let totalObjects = 0;
                let continuationToken: string | undefined;
                let page = 0;
                do {
                  const res = await client.send(
                    new ListObjectsV2Command({
                      Bucket: bucket,
                      ContinuationToken: continuationToken,
                    }),
                    { abortSignal: AbortSignal.timeout(4000) }
                  );
                  for (const obj of res.Contents || []) {
                    totalObjects += 1;
                    totalBytes += Number(obj.Size) || 0;
                  }
                  continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
                  page += 1;
                } while (continuationToken && page < 20);
                return {
                  storageUsedMb: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
                  resources: totalObjects,
                };
              })()
            : Promise.resolve(null))
        : (hasCloudinaryConfig
            ? (() => {
                cloudinary.config({
                  cloud_name: process.env.CLOUDINARY_CLOUD_NAME!.trim(),
                  api_key: process.env.CLOUDINARY_API_KEY!.trim(),
                  api_secret: process.env.CLOUDINARY_API_SECRET!.trim(),
                });
                return cloudinary.api.usage();
              })()
            : Promise.resolve(null)),
    ]);

  // 1. MongoDB storage stats
  const dbRaw = dbStatsRes.status === 'fulfilled' ? (dbStatsRes.value as any) : null;
  const dbLimitMb = Math.max(1, Number(process.env.MONGODB_STORAGE_LIMIT_MB || 512));
  const dbDataSizeMb = dbRaw ? Math.round(((Number(dbRaw.dataSize) || 0) / (1024 * 1024)) * 100) / 100 : null;
  const dbStorageSizeMb = dbRaw ? Math.round(((Number(dbRaw.storageSize) || 0) / (1024 * 1024)) * 100) / 100 : null;

  // 2. Razorpay settlement + captured summary
  const rzpSettled = rzpSettlementsRes.status === 'fulfilled' ? rzpSettlementsRes.value : { latestAmountRupees: null, latestSettledAt: null, settledCount: 0 };
  const payAgg = paymentAggRes.status === 'fulfilled' && Array.isArray(paymentAggRes.value) ? paymentAggRes.value[0] : null;

  // 3. NimbusPost wallet balance
  const nimbusWalletBalance = nimbusWalletRes.status === 'fulfilled' ? nimbusWalletRes.value : null;

  // 4. Brevo plan & remaining credits
  const brevoData = brevoAccountRes.status === 'fulfilled' && brevoAccountRes.value ? (brevoAccountRes.value as any).data : null;
  const brevoPlan = Array.isArray(brevoData?.plan)
    ? brevoData.plan.find((p: any) => p.type === 'free' || p.creditsType === 'sendLimit') || brevoData.plan[0]
    : null;

  // 5. Media provider usage (R2 or Cloudinary)
  const mediaData = mediaUsageRes.status === 'fulfilled' ? (mediaUsageRes.value as any) : null;

  const overallSystemStatus = isDbConnected && hasRazorpayConfig ? 'HEALTHY' : isDbConnected ? 'DEGRADED' : 'UNAVAILABLE';

  res.status(200).json({
    status: overallSystemStatus,
    database: isDbConnected ? 'CONNECTED' : 'DISCONNECTED',
    databaseDetails: {
      dataSizeMb: dbDataSizeMb,
      storageSizeMb: dbStorageSizeMb,
      limitMb: dbLimitMb,
      objects: dbRaw ? Number(dbRaw.objects) || 0 : null,
      collections: dbRaw ? Number(dbRaw.collections) || 0 : null,
    },
    paymentProvider: {
      provider: 'RAZORPAY',
      status: hasRazorpayConfig ? 'CONFIGURED' : 'NOT_CONFIGURED',
      verificationType: 'LIVE_READ',
      capturedTotalRupees: payAgg ? Math.round(Number(payAgg.total) || 0) : 0,
      capturedCount: payAgg ? Number(payAgg.count) || 0 : 0,
      latestSettlementRupees: rzpSettled.latestAmountRupees,
      latestSettledAt: rzpSettled.latestSettledAt,
    },
    logisticsProvider: {
      provider: logisticsProviderType.toUpperCase(),
      status: hasLogisticsConfig ? 'CONFIGURED' : 'NOT_CONFIGURED',
      verificationType: nimbusWalletBalance !== null ? 'LIVE_READ' : 'CONFIGURATION_ONLY',
      walletBalanceRupees: nimbusWalletBalance,
    },
    emailProvider: {
      provider: emailProviderDisplay,
      status: hasEmailConfig ? 'CONFIGURED' : 'NOT_CONFIGURED',
      verificationType: brevoPlan ? 'LIVE_READ' : 'CONFIGURATION_ONLY',
      remainingCredits: typeof brevoPlan?.credits === 'number' ? brevoPlan.credits : null,
      planType: brevoPlan?.type ? String(brevoPlan.type).toUpperCase() : null,
      isSmtpOnly: isBrevoSmtpKey,
    },
    mediaProvider: isR2Active
      ? {
          provider: 'R2',
          status: hasR2Config ? 'CONFIGURED' : 'NOT_CONFIGURED',
          verificationType: mediaData ? 'LIVE_READ' : 'CONFIGURATION_ONLY',
          plan: null,
          storageUsedMb: mediaData?.storageUsedMb != null ? Number(mediaData.storageUsedMb) : null,
          storageLimitMb: null,
          creditsUsed: null,
          creditsLimit: null,
          resources: mediaData?.resources != null ? Number(mediaData.resources) : null,
        }
      : {
          provider: 'CLOUDINARY',
          status: hasCloudinaryConfig ? 'CONFIGURED' : 'NOT_CONFIGURED',
          verificationType: mediaData ? 'LIVE_READ' : 'CONFIGURATION_ONLY',
          plan: mediaData?.plan || null,
          storageUsedMb: mediaData?.storage?.usage != null ? Math.round((Number(mediaData.storage.usage) / (1024 * 1024)) * 100) / 100 : null,
          storageLimitMb: mediaData?.storage?.limit != null ? Math.round((Number(mediaData.storage.limit) / (1024 * 1024)) * 100) / 100 : null,
          creditsUsed: mediaData?.credits?.usage != null ? Number(mediaData.credits.usage) : null,
          creditsLimit: mediaData?.credits?.limit != null ? Number(mediaData.credits.limit) : null,
          resources: mediaData?.resources != null ? Number(mediaData.resources) : null,
        },
    features: {
      customDesign: isCustomDesignEnabled(),
      bulkOrders: isBulkOrderEnabled()
    },
    requestId: obsReq.requestId || 'unknown'
  });
};
