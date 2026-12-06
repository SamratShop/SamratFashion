export interface ReverseCourierOption {
  courierId: string;
  courierCode: string;
  courierName: string;
  courierDisplayName?: string;
  courierType?: string;
  tatDays?: number;
  zone?: string;
  totalRateRupees: number;
  totalRatePaise: number;
  isQcSupported?: boolean;
}

export function isQcCourierOption(c: ReverseCourierOption): boolean {
  return (
    Boolean(c.isQcSupported) ||
    /reverse\s*qc|\bqc\b/i.test(`${c.courierName} ${c.courierDisplayName || ""}`)
  );
}

export function selectReverseCouriers<T extends ReverseCourierOption>(
  available: T[],
  qcEnabled: boolean
): { visibleCouriers: T[]; autoSelectedId: string | null; noQcCourierAvailable: boolean } {
  if (qcEnabled) {
    const qcOnly = available.filter(isQcCourierOption);
    return {
      visibleCouriers: qcOnly,
      autoSelectedId: qcOnly[0]?.courierId || null,
      noQcCourierAvailable: qcOnly.length === 0,
    };
  }

  return {
    visibleCouriers: available,
    autoSelectedId: available[0]?.courierId || null,
    noQcCourierAvailable: false,
  };
}
