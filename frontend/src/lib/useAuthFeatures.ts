"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export interface AuthFeatures {
  whatsappOtpEnabled: boolean;
}

let cachedFeatures: AuthFeatures | null = null;
let inFlightPromise: Promise<AuthFeatures> | null = null;

async function fetchAuthFeatures(): Promise<AuthFeatures> {
  if (cachedFeatures) return cachedFeatures;
  if (inFlightPromise) return inFlightPromise;

  inFlightPromise = api
    .get("/auth/features")
    .then((res) => {
      const enabled = Boolean(res.data?.data?.whatsappOtpEnabled);
      cachedFeatures = { whatsappOtpEnabled: enabled };
      return cachedFeatures;
    })
    .catch(() => {
      return { whatsappOtpEnabled: false };
    })
    .finally(() => {
      inFlightPromise = null;
    });

  return inFlightPromise;
}

export function resetAuthFeaturesCacheForTesting() {
  cachedFeatures = null;
  inFlightPromise = null;
}

export function useAuthFeatures(): AuthFeatures & { isLoaded: boolean } {
  const [features, setFeatures] = useState<AuthFeatures>(
    cachedFeatures ?? { whatsappOtpEnabled: false }
  );
  const [isLoaded, setIsLoaded] = useState<boolean>(Boolean(cachedFeatures));

  useEffect(() => {
    let active = true;
    fetchAuthFeatures().then((res) => {
      if (!active) return;
      setFeatures(res);
      setIsLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  return { ...features, isLoaded };
}
