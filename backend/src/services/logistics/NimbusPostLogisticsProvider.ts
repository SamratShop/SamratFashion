import {
  ILogisticsProvider,
  ServiceabilityResult,
  RateRequest,
  RateResult,
  CreateShipmentParams,
  ShipmentResponse,
  TrackingEvent
} from './ILogisticsProvider';
import {
  IMultiCourierProvider,
  MultiCourierRateRequest,
  MultiCourierRateResult,
  CourierOption,
  ExcludedCourierOption,
  ReverseRateRequest,
  CreateReverseShipmentParams,
  ReverseShipmentResponse
} from './IMultiCourierProvider';
import { nimbusPostClient, NimbusPostServiceabilityRequest, NimbusPostCreateShipmentRequest, NimbusPostCreateShipmentResponse, NimbusPostOrderSummary } from './NimbusPostClient';
import { Shipment } from '../../models/Shipment';
import { AppError } from '../../utils/AppError';

/**
 * Resolves a product image string into an absolute public HTTP(S) URL.
 * Relative paths are resolved against the configured public site origin if present.
 */
export function resolvePublicAssetUrl(rawUrl?: string): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) {
    const publicOrigin = (
      process.env.SITE_URL ||
      process.env.FRONTEND_URL ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      ''
    )
      .trim()
      .replace(/\/+$/, '');
    if (publicOrigin && /^https?:\/\//i.test(publicOrigin)) {
      return `${publicOrigin}${trimmed}`;
    }
  }
  return undefined;
}

/**
 * Pure builder for NimbusPost reverse shipment payloads (with optional Reverse QC).
 * Ensures forbidden legacy fields (qc_enable, qc_product_image, items[].image) are never emitted.
 */
export function buildReverseShipmentPayload(
  params: CreateReverseShipmentParams,
  opts: { warehouseId?: string } = {}
): NimbusPostCreateShipmentRequest {
  const customerPin = Number(String(params.pickupAddress.postalCode).replace(/\D/g, ''));
  const customerPhone = Number(String(params.pickupAddress.phone).replace(/\D/g, ''));
  const weightGrams = Math.round(Number(params.packageDetails.weightGrams) || 0);
  const lengthCm = Math.round((Number(params.packageDetails.lengthCm) || 0) * 10) / 10;
  const widthCm = Math.round((Number(params.packageDetails.widthCm) || 0) * 10) / 10;
  const heightCm = Math.round((Number(params.packageDetails.heightCm) || 0) * 10) / 10;
  const weightKg = Math.max(0.05, Math.round((weightGrams / 1000) * 1000) / 1000);
  const reverseOrderNumber = `REV-${params.orderNumber}-${params.returnRequestId.slice(-4)}`;

  const resolveItemImages = (item: CreateReverseShipmentParams['items'][number]): string[] => {
    const rawList = [
      ...(Array.isArray(item.productImages) ? item.productImages : []),
      ...(item.productImage ? [item.productImage] : []),
    ];
    const resolved = Array.from(
      new Set(rawList.map((u) => resolvePublicAssetUrl(u)).filter((u): u is string => Boolean(u)))
    );
    return resolved.slice(0, 4);
  };

  const NIMBUSPOST_RETURN_REASONS = new Set([
    'wrong_item',
    'damaged_item',
    'quality_issue',
    'buyer_changed_mind',
    'excess_quantity',
    'counterfeit_item',
    'late_delivery',
    'other',
  ]);
  const RETURN_REASON_MAP: Record<string, string> = {
    WRONG_SIZE: 'wrong_item',
    WRONG_PRODUCT: 'wrong_item',
    DAMAGED: 'damaged_item',
    DEFECTIVE: 'quality_issue',
    NOT_AS_DESCRIBED: 'quality_issue',
    OTHER: 'other',
  };
  const rawReason = String(params.returnReason || 'other').trim();
  const normalizedReason =
    RETURN_REASON_MAP[rawReason.toUpperCase()] ||
    (NIMBUSPOST_RETURN_REASONS.has(rawReason.toLowerCase()) ? rawReason.toLowerCase() : 'other');

  const payload: NimbusPostCreateShipmentRequest = {
    order_number: reverseOrderNumber,
    order_type: 'reverse',
    payment_mode: 'prepaid',
    parent_order_id: params.parentNimbusOrderId || undefined,
    return_reason: normalizedReason,
    return_reason_note: params.returnReasonNote || 'Customer return',
    courier_id: params.courierId || undefined,
    warehouse_id: opts.warehouseId || undefined,
    shipping_address: {
      name: params.pickupAddress.fullName,
      phone: customerPhone,
      address: params.pickupAddress.addressLine1,
      address_opt: params.pickupAddress.addressLine2 || '',
      city: params.pickupAddress.city,
      state: params.pickupAddress.state,
      pincode: customerPin,
      country: params.pickupAddress.country || 'India'
    },
    items: params.items.map(item => {
      const publicImgs = resolveItemImages(item);
      return {
        name: item.productName,
        qty: item.quantity,
        price: item.unitPrice,
        tax_rate: 0,
        sku: item.sku || 'SKU-RETURN',
        ...(publicImgs.length > 0 ? { images: publicImgs } : {})
      };
    }),
    package: {
      weight: weightKg,
      length: lengthCm,
      width: widthCm,
      height: heightCm
    }
  };

  if (params.enableQc) {
    payload.qc_status = true;
    payload.qc_data = params.items.map((item) => {
      const publicImgs = resolveItemImages(item);
      if (publicImgs.length === 0) {
        console.warn(`[NimbusPost Reverse QC] No public image URL for item "${item.productName}" (SKU: ${item.sku || 'N/A'}). Sending qc_data attributes without images.`);
      }
      const line: NonNullable<NimbusPostCreateShipmentRequest['qc_data']>[number] = {
        name: item.productName,
        sku: item.sku || 'SKU-RETURN',
        qty: item.quantity,
        ...(item.brand ? { brand: item.brand } : {}),
        ...(item.color ? { color: item.color } : {}),
        ...(item.size ? { size: item.size } : {}),
        ...(item.serialNo ? { serial_no: item.serialNo } : {}),
        ...(item.imei ? { imei: item.imei } : {}),
      };
      if (publicImgs.length > 0) {
        line.images = publicImgs.map((url, idx) => ({
          url,
          category: idx === 0 ? 'front' : 'product',
        }));
      }
      return line;
    });
  }

  return payload;
}

/**
 * Shortens a product name to fit the label without cutting words mid-word,
 * ensuring the core product type (last words, e.g. 'Nehru Jacket', 'Modi Jacket') is preserved.
 * Generic leading words/marketing prefixes are dropped first.
 */
export function shortenProductName(productName: string, maxLen: number): string {
  if (!productName) return '';
  const trimmed = productName.trim();
  if (trimmed.length <= maxLen) return trimmed;

  // Try removing leading marketing/modifier prefixes if present
  const commonPrefixes = [
    /^(Classic\s+Mandarin\s+Collar\s+)/i,
    /^(Mandarin\s+Collar\s+)/i,
    /^(4\s*-?\s*Pocket\s+Safari\s+Style\s+)/i,
    /^(Safari\s+Style\s+)/i,
    /^(4\s*-?\s*Pocket\s+)/i,
    /^(ThreadVibe\s+Heavyweight\s+)/i,
    /^(ThreadVibe\s+)/i,
    /^(Classic\s+Unisex\s+)/i,
    /^(Heavyweight\s+)/i,
    /^(Premium\s+)/i,
    /^(Textured\s+)/i,
    /^(Classic\s+)/i,
    /^(Unisex\s+)/i,
  ];

  let current = trimmed;
  while (true) {
    let matched = false;
    for (const regex of commonPrefixes) {
      if (regex.test(current)) {
        const next = current.replace(regex, '').trim();
        if (next.length > 0) {
          current = next;
          matched = true;
          break;
        }
      }
    }
    if (!matched) break;
  }

  if (current.length <= maxLen) {
    return current;
  }

  // Truncate cleanly at word boundaries from the end, keeping the product type (last words)
  const words = current.split(/\s+/);
  if (words.length > 1) {
    let acc = '';
    for (let i = words.length - 1; i >= 0; i--) {
      const candidate = acc ? `${words[i]} ${acc}` : words[i];
      if (candidate.length <= maxLen) {
        acc = candidate;
      } else {
        break;
      }
    }
    if (acc) return acc;
  }

  // If even the last word exceeds maxLen, or single word, slice to maxLen
  return current.slice(0, maxLen).trim();
}

/**
 * Derives a short label item name containing the variant (Colour / Size).
 * Total length is kept within ~35 characters to avoid mid-word truncation on courier labels.
 * E.g. 'Classic Mandarin Collar Textured Nehru Jacket', 'Navy Blue', 'XL' -> 'Nehru Jacket - Navy Blue / XL'
 */
export function formatLabelItemName(
  productName: string,
  selectedColor?: string,
  selectedSize?: string,
  maxTotalLen: number = 35
): string {
  const parts: string[] = [];
  if (selectedColor && selectedColor.trim()) parts.push(selectedColor.trim());
  if (selectedSize && selectedSize.trim()) parts.push(selectedSize.trim());

  const variantSuffix = parts.length > 0 ? ` - ${parts.join(' / ')}` : '';
  const availableLen = maxTotalLen - variantSuffix.length;
  const effectiveMaxLen = Math.max(availableLen, 10);
  const shortName = shortenProductName(productName, effectiveMaxLen);

  return variantSuffix ? `${shortName}${variantSuffix}` : shortName;
}

export class NimbusPostLogisticsProvider implements IMultiCourierProvider, ILogisticsProvider {
  public name = 'nimbuspost';

  async getMultiCourierRates(params: MultiCourierRateRequest): Promise<MultiCourierRateResult> {
    const originPin = (params.originPostalCode || process.env.ORIGIN_POSTAL_CODE || '229402').trim();
    const destPin = (params.destinationPostalCode || '').trim();

    if (!/^[1-9][0-9]{5}$/.test(originPin)) {
      throw new AppError('Invalid origin PIN code configured for warehouse.', 400, 'INVALID_ORIGIN_PIN');
    }
    if (!/^[1-9][0-9]{5}$/.test(destPin)) {
      throw new AppError('Invalid destination postal code on customer order.', 400, 'INVALID_DESTINATION_PIN');
    }

    const weightGrams = Math.round(Number(params.weightGrams) || 0);
    const lengthCm = Math.round((Number(params.lengthCm) || 0) * 10) / 10;
    const widthCm = Math.round((Number(params.widthCm) || 0) * 10) / 10;
    const heightCm = Math.round((Number(params.heightCm) || 0) * 10) / 10;
    const orderValuePaise = Math.round(Number(params.orderValuePaise) || 0);

    if (weightGrams <= 0) {
      throw new AppError('Package weight must be greater than 0 grams.', 400, 'INVALID_PACKAGE_DETAILS');
    }
    if (lengthCm <= 0 || widthCm <= 0 || heightCm <= 0) {
      throw new AppError('Package dimensions (length, width, height) must be greater than 0 cm.', 400, 'INVALID_PACKAGE_DETAILS');
    }

    const payload: NimbusPostServiceabilityRequest = {
      pickupPincode: originPin,
      deliveryPincode: destPin,
      paymentMode: params.paymentMode === 'cod' ? 'cod' : 'prepaid',
      packages: [
        {
          weight: weightGrams,
          length: lengthCm,
          width: widthCm,
          height: heightCm
        }
      ],
      orderValuePaise
    };

    const res = await nimbusPostClient.checkServiceability(payload);
    const data = res.data || {};
    const rawAvailable = Array.isArray(data.available) ? data.available : [];
    const rawExcluded = Array.isArray(data.excluded) ? data.excluded : [];

    const available: CourierOption[] = rawAvailable.map((item) => {
      const resultObj = item.result || {};
      const totalPaise = typeof resultObj.totalPaise === 'number'
        ? resultObj.totalPaise
        : Math.round(((resultObj.shippingChargesPaise || 0) + (resultObj.codChargesPaise || 0) + (resultObj.surchargesPaise || 0)));

      return {
        courierId: String(item.courierId || ''),
        courierCode: String(item.courierCode || ''),
        courierName: String(item.courierName || 'Courier Partner'),
        courierDisplayName: item.courierDisplayName || item.courierName,
        courierType: item.courierType || 'surface',
        tatDays: typeof item.tatDays === 'number' ? item.tatDays : undefined,
        zone: item.zone,
        zoneLabel: item.zoneLabel,
        chargeableWeightGrams: resultObj.chargeableGrams || weightGrams,
        forwardRatePaise: resultObj.shippingChargesPaise || 0,
        codChargesPaise: resultObj.codChargesPaise || 0,
        surchargesPaise: resultObj.surchargesPaise || 0,
        totalRatePaise: totalPaise,
        totalRateRupees: totalPaise / 100,
        autoPickup: Boolean(item.autoPickup)
      };
    });

    const excluded: ExcludedCourierOption[] = rawExcluded.map((item) => ({
      courierId: item.courierId ? String(item.courierId) : undefined,
      courierCode: item.courierCode ? String(item.courierCode) : undefined,
      courierName: String(item.courierName || item.courierDisplayName || 'Courier Partner'),
      courierDisplayName: item.courierDisplayName,
      reason: String(item.reason || 'SERVICE_UNAVAILABLE'),
      detail: item.detail ? String(item.detail) : undefined
    }));

    return {
      provider: this.name,
      originPostalCode: originPin,
      destinationPostalCode: destPin,
      paymentMode: params.paymentMode,
      totalChargeableGrams: data.totalChargeableGrams ?? weightGrams,
      available,
      excluded
    };
  }

  async getReverseRates(params: ReverseRateRequest): Promise<MultiCourierRateResult> {
    const customerPin = (params.customerPostalCode || '').trim();
    const warehousePin = (params.warehousePostalCode || process.env.ORIGIN_POSTAL_CODE || '229402').trim();

    if (!/^[1-9][0-9]{5}$/.test(customerPin)) {
      throw new AppError('Invalid customer pickup PIN code for return.', 400, 'INVALID_CUSTOMER_PIN');
    }
    if (!/^[1-9][0-9]{5}$/.test(warehousePin)) {
      throw new AppError('Invalid warehouse return destination PIN code.', 400, 'INVALID_WAREHOUSE_PIN');
    }

    const weightGrams = Math.round(Number(params.weightGrams) || 0);
    const lengthCm = Math.round((Number(params.lengthCm) || 0) * 10) / 10;
    const widthCm = Math.round((Number(params.widthCm) || 0) * 10) / 10;
    const heightCm = Math.round((Number(params.heightCm) || 0) * 10) / 10;
    const orderValuePaise = Math.round(Number(params.orderValuePaise) || 0);

    if (weightGrams <= 0) {
      throw new AppError('Return package weight must be greater than 0 grams.', 400, 'INVALID_PACKAGE_DETAILS');
    }
    if (lengthCm <= 0 || widthCm <= 0 || heightCm <= 0) {
      throw new AppError('Return package dimensions must all be greater than 0 cm.', 400, 'INVALID_PACKAGE_DETAILS');
    }

    const payload: NimbusPostServiceabilityRequest = {
      pickupPincode: customerPin,
      deliveryPincode: warehousePin,
      paymentMode: 'reverse',
      packages: [
        {
          weight: weightGrams,
          length: lengthCm,
          width: widthCm,
          height: heightCm
        }
      ],
      orderValuePaise
    };

    const res = await nimbusPostClient.checkServiceability(payload);
    const data = res.data || {};
    const rawAvailable = Array.isArray(data.available) ? data.available : [];
    const rawExcluded = Array.isArray(data.excluded) ? data.excluded : [];

    const available: CourierOption[] = rawAvailable.map((item) => {
      const resultObj = item.result || {};
      const totalPaise = typeof resultObj.totalPaise === 'number'
        ? resultObj.totalPaise
        : Math.round(((resultObj.shippingChargesPaise || 0) + (resultObj.codChargesPaise || 0) + (resultObj.surchargesPaise || 0)));

      const courierNameStr = String(item.courierName || 'Reverse Courier');
      const courierDisplayStr = String(item.courierDisplayName || item.courierName || '');
      const providerQcFlag = Boolean((item as any).qc_supported ?? (item as any).isQcSupported ?? (item as any).reverse_qc);
      const isQcSupported = providerQcFlag || /reverse\s*qc|\bqc\b/i.test(`${courierNameStr} ${courierDisplayStr}`);

      return {
        courierId: String(item.courierId || ''),
        courierCode: String(item.courierCode || ''),
        courierName: courierNameStr,
        courierDisplayName: item.courierDisplayName || item.courierName,
        courierType: item.courierType || 'surface',
        tatDays: typeof item.tatDays === 'number' ? item.tatDays : undefined,
        zone: item.zone,
        zoneLabel: item.zoneLabel,
        chargeableWeightGrams: resultObj.chargeableGrams || weightGrams,
        forwardRatePaise: resultObj.shippingChargesPaise || 0,
        codChargesPaise: resultObj.codChargesPaise || 0,
        surchargesPaise: resultObj.surchargesPaise || 0,
        totalRatePaise: totalPaise,
        totalRateRupees: totalPaise / 100,
        autoPickup: Boolean(item.autoPickup),
        isQcSupported
      };
    });

    const excluded: ExcludedCourierOption[] = rawExcluded.map((item) => ({
      courierId: item.courierId ? String(item.courierId) : undefined,
      courierCode: item.courierCode ? String(item.courierCode) : undefined,
      courierName: String(item.courierName || item.courierDisplayName || 'Reverse Courier'),
      courierDisplayName: item.courierDisplayName,
      reason: String(item.reason || 'REVERSE_SERVICE_UNAVAILABLE'),
      detail: item.detail ? String(item.detail) : undefined
    }));

    return {
      provider: this.name,
      originPostalCode: customerPin,
      destinationPostalCode: warehousePin,
      paymentMode: 'prepaid',
      totalChargeableGrams: data.totalChargeableGrams ?? weightGrams,
      available,
      excluded
    };
  }

  async createReverseShipment(params: CreateReverseShipmentParams): Promise<ReverseShipmentResponse> {
    const customerPin = Number(String(params.pickupAddress.postalCode).replace(/\D/g, ''));
    const customerPhone = Number(String(params.pickupAddress.phone).replace(/\D/g, ''));

    if (!customerPin || !/^[1-9][0-9]{5}$/.test(String(customerPin))) {
      throw new AppError('Valid 6-digit customer pickup PIN code is required for reverse booking.', 400, 'INVALID_CUSTOMER_PIN');
    }
    if (!customerPhone || String(customerPhone).length !== 10) {
      throw new AppError('Valid 10-digit customer pickup phone number is required for reverse booking.', 400, 'INVALID_CUSTOMER_PHONE');
    }
    if (!params.pickupAddress.addressLine1?.trim() || !params.pickupAddress.city?.trim() || !params.pickupAddress.state?.trim()) {
      throw new AppError('Complete customer pickup address (addressLine1, city, state) is required for reverse booking.', 400, 'INVALID_CUSTOMER_ADDRESS');
    }

    const weightGrams = Math.round(Number(params.packageDetails.weightGrams) || 0);
    const lengthCm = Math.round((Number(params.packageDetails.lengthCm) || 0) * 10) / 10;
    const widthCm = Math.round((Number(params.packageDetails.widthCm) || 0) * 10) / 10;
    const heightCm = Math.round((Number(params.packageDetails.heightCm) || 0) * 10) / 10;

    if (weightGrams <= 0) {
      throw new AppError('Return parcel weight must be greater than 0 grams.', 400, 'INVALID_PACKAGE_DETAILS');
    }
    if (lengthCm <= 0 || widthCm <= 0 || heightCm <= 0) {
      throw new AppError('Return parcel dimensions (length, width, height) must be greater than 0 cm.', 400, 'INVALID_PACKAGE_DETAILS');
    }

    const warehouseId = params.warehouseAddress?.warehouseId || await nimbusPostClient.getPrimaryWarehouseId();

    const reverseOrderNumber = `REV-${params.orderNumber}-${params.returnRequestId.slice(-4)}`;

    const payload = buildReverseShipmentPayload(params, { warehouseId });

    let res: NimbusPostCreateShipmentResponse;
    try {
      res = await nimbusPostClient.createShipment(payload);
    } catch (err: any) {
      if (this.isDuplicateOrderNumberError(err)) {
        const existing = await this.findExistingNimbusOrder(reverseOrderNumber);
        if (existing?.shipment?.awb) {
          const existingAwb = existing.shipment.awb;
          const carrierName = existing.shipment.courier_name || 'NimbusPost Reverse Express';
          return {
            providerOrderId: existing.order_id || reverseOrderNumber,
            awbNumber: existingAwb,
            carrier: carrierName,
            courierId: existing.shipment.courier_id,
            trackingUrl: `https://track.nimbuspost.com/${existingAwb}`,
            labelUrl: existing.shipment.label_url,
            status: 'REVERSE_REQUESTED',
          };
        }
      }
      throw err;
    }
    const booking = res.data?.booking;
    const orderData = res.data?.order;
    const awb = booking?.awb;
    const providerOrderId = booking?.order_id || orderData?.order_id || reverseOrderNumber;

    if (!awb) {
      throw new AppError('NimbusPost reverse shipment creation did not return an AWB tracking code.', 502, 'LOGISTICS_PROVIDER_ERROR');
    }

    const carrierName = booking?.courier_name || 'NimbusPost Reverse Express';
    const trackingUrl = `https://track.nimbuspost.com/${awb}`;
    const labelUrl = booking?.label_url;

    return {
      providerOrderId,
      awbNumber: awb,
      carrier: carrierName,
      courierId: booking?.courier_id,
      trackingUrl,
      labelUrl,
      status: 'REVERSE_REQUESTED'
    };
  }

  async checkServiceability(postalCode: string): Promise<ServiceabilityResult> {
    const cleanPin = (postalCode || '').trim();
    if (!/^[1-9][0-9]{5}$/.test(cleanPin)) {
      return { serviceable: false, codAvailable: false, postalCode: cleanPin };
    }

    try {
      const multi = await this.getMultiCourierRates({
        originPostalCode: process.env.ORIGIN_POSTAL_CODE || '229402',
        destinationPostalCode: cleanPin,
        weightGrams: 500,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 10,
        paymentMode: 'prepaid',
        orderValuePaise: 100000
      });

      const serviceable = multi.available.length > 0;
      const minTat = multi.available.reduce<number | undefined>((min, c) => {
        if (typeof c.tatDays === 'number') {
          return min === undefined ? c.tatDays : Math.min(min, c.tatDays);
        }
        return min;
      }, undefined);

      return {
        serviceable,
        codAvailable: serviceable,
        estimatedDays: minTat ?? 3,
        postalCode: cleanPin
      };
    } catch {
      return { serviceable: false, codAvailable: false, postalCode: cleanPin };
    }
  }

  async getRates(params: RateRequest): Promise<RateResult> {
    const multi = await this.getMultiCourierRates({
      originPostalCode: params.originPostalCode || process.env.ORIGIN_POSTAL_CODE || '229402',
      destinationPostalCode: params.destinationPostalCode,
      weightGrams: params.weightGrams || 500,
      lengthCm: 15,
      widthCm: 10,
      heightCm: 5,
      paymentMode: params.cod ? 'cod' : 'prepaid',
      orderValuePaise: 100000
    });

    if (multi.available.length === 0) {
      throw new AppError('No NimbusPost couriers available for destination PIN code.', 404, 'LOGISTICS_RATE_UNAVAILABLE');
    }

    // Pick lowest rate option
    const sorted = [...multi.available].sort((a, b) => a.totalRatePaise - b.totalRatePaise);
    const chosen = sorted[0];

    return {
      rate: chosen.totalRateRupees,
      carrier: chosen.courierName,
      estimatedDays: chosen.tatDays || 3
    };
  }

  async createShipment(params: CreateShipmentParams): Promise<ShipmentResponse> {
    const weightGrams = params.packageDetails?.weightGrams || 500;
    const lengthCm = params.packageDetails?.lengthCm || 30;
    const widthCm = params.packageDetails?.widthCm || 25;
    const heightCm = params.packageDetails?.heightCm || 5;

    // NimbusPost V2 POST /v2/shipments dead weight must be in kilograms (e.g. 0.5 for 500g)
    const weightKg = Math.max(0.05, Math.round((weightGrams / 1000) * 1000) / 1000);

    // Normalize 10-digit Indian phone (stripping +91, 91, or leading 0 if present)
    const rawDigits = String(params.recipient.phone || '').replace(/\D/g, '');
    const cleanPhone = rawDigits.length === 10
      ? Number(rawDigits)
      : rawDigits.length === 12 && rawDigits.startsWith('91')
        ? Number(rawDigits.slice(2))
        : rawDigits.length === 11 && rawDigits.startsWith('0')
          ? Number(rawDigits.slice(1))
          : rawDigits.length >= 10
            ? Number(rawDigits.slice(-10))
            : 9999999999;
    const cleanPincode = Number(String(params.recipient.postalCode).replace(/\D/g, '')) || 110001;

    const warehouseId = await nimbusPostClient.getPrimaryWarehouseId();

    const basePayload: Omit<NimbusPostCreateShipmentRequest, 'order_number'> = {
      order_type: 'b2c',
      payment_mode: 'prepaid',
      courier_id: params.courierId || undefined,
      warehouse_id: warehouseId || undefined,
      shipping_address: {
        name: params.recipient.fullName,
        phone: cleanPhone,
        address: params.recipient.addressLine1,
        address_opt: params.recipient.addressLine2 || '',
        city: params.recipient.city,
        state: params.recipient.state,
        pincode: cleanPincode,
        country: params.recipient.country || 'India'
      },
      items: params.items.map(item => {
        const itemPayload: NimbusPostCreateShipmentRequest['items'][number] = {
          name: formatLabelItemName(item.productName, item.selectedColor, item.selectedSize),
          qty: item.quantity,
          price: item.unitPrice,
          tax_rate: 0
        };
        if (item.sku && item.sku.trim()) {
          itemPayload.sku = item.sku.trim();
        }
        return itemPayload;
      }),
      package: {
        weight: weightKg,
        length: lengthCm,
        width: widthCm,
        height: heightCm
      }
    };

    // NimbusPost creates the order before assigning a courier/AWB. If the
    // courier booking then fails (e.g. low wallet balance), the order is left
    // behind and re-using the same order_number is rejected with
    // "Order ID '...' already exists on channel '...'".
    //
    // Recover automatically: adopt an existing order that already has an AWB,
    // otherwise cancel the orphan and retry with a unique order_number suffix.
    let orderNumber = params.orderNumber;
    let payload: NimbusPostCreateShipmentRequest = { ...basePayload, order_number: orderNumber };
    let recoveryAttempts = 0;
    const maxRecoveryAttempts = 5;

    while (true) {
      try {
        const res = await nimbusPostClient.createShipment(payload);
        return this.buildShipmentResponse(params, res, orderNumber);
      } catch (err: unknown) {
        if (!this.isDuplicateOrderNumberError(err)) {
          throw err;
        }

        if (recoveryAttempts >= maxRecoveryAttempts) {
          throw new AppError(
            `NimbusPost still reports order number "${orderNumber}" as existing after ${maxRecoveryAttempts} automatic recovery attempts. ` +
            'Check the NimbusPost dashboard for orphan orders without an AWB.',
            409,
            'LOGISTICS_ORDER_NUMBER_CONFLICT'
          );
        }

        recoveryAttempts += 1;

        const existing = await this.findExistingNimbusOrder(orderNumber);

        if (existing?.shipment?.awb) {
          // A previous attempt actually succeeded in booking the shipment but
          // the response never reached us. Adopt it instead of double-booking.
          console.warn(`[NimbusPost] Adopting existing shipment for order ${orderNumber} with AWB ${existing.shipment.awb}`);
          return this.buildShipmentResponseFromExisting(params, existing);
        }

        if (existing && !this.isCancelledNimbusOrder(existing)) {
          await this.cancelOrphanNimbusOrder(existing);
        }

        orderNumber = `${params.orderNumber}-R${recoveryAttempts}`;
        payload = { ...basePayload, order_number: orderNumber };
        console.warn(`[NimbusPost] Recovered from duplicate order number. Retrying with "${orderNumber}".`);
      }
    }
  }

  private buildShipmentResponse(
    params: CreateShipmentParams,
    res: NimbusPostCreateShipmentResponse,
    orderNumber: string
  ): ShipmentResponse {
    const booking = res.data?.booking;
    const orderData = res.data?.order;
    const awb = booking?.awb;
    const nimbusOrderId = booking?.order_id || orderData?.order_id || `NIMBUS-${orderNumber}`;

    if (!awb) {
      throw new AppError('NimbusPost shipment creation did not return an AWB tracking code.', 502, 'LOGISTICS_PROVIDER_ERROR');
    }

    const carrierName = booking?.courier_name || 'NimbusPost Express';
    const trackingUrl = `https://track.nimbuspost.com/${awb}`;
    const labelUrl = booking?.label_url || `/api/admin/orders/${params.orderId}/shipment/label`;

    return {
      providerShipmentId: nimbusOrderId,
      awbNumber: awb,
      carrier: carrierName,
      trackingUrl,
      labelUrl,
      status: 'LABEL_CREATED'
    };
  }

  private buildShipmentResponseFromExisting(
    params: CreateShipmentParams,
    existing: NimbusPostOrderSummary
  ): ShipmentResponse {
    const awb = (existing.shipment?.awb || '').trim();
    if (!awb) {
      throw new AppError('NimbusPost existing order has no AWB tracking code.', 502, 'LOGISTICS_PROVIDER_ERROR');
    }

    return {
      providerShipmentId: existing.order_id,
      awbNumber: awb,
      carrier: existing.shipment?.courier_name || 'NimbusPost Express',
      trackingUrl: existing.trackingUrl || `https://track.nimbuspost.com/${awb}`,
      labelUrl: existing.shipment?.label_url || `/api/admin/orders/${params.orderId}/shipment/label`,
      status: 'LABEL_CREATED'
    };
  }

  private isDuplicateOrderNumberError(err: unknown): boolean {
    if (!(err instanceof AppError)) return false;
    const message = err.message.toLowerCase();
    return (
      message.includes('already exist') &&
      (message.includes('order') || message.includes('channel'))
    );
  }

  private isCancelledNimbusOrder(order: NimbusPostOrderSummary): boolean {
    const status = `${order.order_status || ''} ${order.order_status_label || ''} ${order.status_tab || ''}`.toLowerCase();
    return status.includes('cancel');
  }

  private async findExistingNimbusOrder(orderNumber: string): Promise<NimbusPostOrderSummary | undefined> {
    try {
      const orders = await nimbusPostClient.getOrdersByOrderNumber(orderNumber);
      if (orders.length === 0) return undefined;

      const exactMatches = orders.filter(order => order.order_number === orderNumber);
      const candidates = exactMatches.length > 0 ? exactMatches : orders;

      // Prefer an order that already has an AWB so we can adopt it.
      const withAwb = candidates.find(order => (order.shipment?.awb || '').trim().length > 0);
      return withAwb || candidates.find(order => !this.isCancelledNimbusOrder(order)) || candidates[0];
    } catch (err: unknown) {
      console.warn(`[NimbusPost] Could not look up existing order ${orderNumber}:`, err);
      return undefined;
    }
  }

  private async cancelOrphanNimbusOrder(order: NimbusPostOrderSummary): Promise<void> {
    try {
      await nimbusPostClient.cancelOrder(order.order_id);
      console.warn(`[NimbusPost] Cancelled orphan order ${order.order_number} (${order.order_id}) with no AWB.`);
    } catch (err: unknown) {
      // Non-fatal: the retry uses a different order_number, so it can still succeed.
      console.warn(`[NimbusPost] Failed to cancel orphan order ${order.order_number} (${order.order_id}):`, err);
    }
  }

  async generateLabel(awbNumber: string): Promise<{ labelUrl: string }> {
    const shipment = await Shipment.findOne({ awbNumber });
    const nimbusOrderId = shipment?.providerShipmentId;

    if (nimbusOrderId) {
      try {
        const labelRes = await nimbusPostClient.getShippingLabels([nimbusOrderId]);
        if (labelRes.data?.url) {
          return { labelUrl: labelRes.data.url };
        }
      } catch (err: unknown) {
        console.warn(`[NimbusPost] Failed to fetch remote label PDF for AWB ${awbNumber}:`, err);
      }
    }

    const baseUrl = process.env.BACKEND_URL || 'http://localhost:5000';
    return {
      labelUrl: `${baseUrl}/api/admin/orders/${shipment?.orderId || awbNumber}/shipment/label`
    };
  }

  async requestPickup(awbNumber: string, pickupDate?: Date): Promise<{ pickupId: string; status: string }> {
    const shipment = await Shipment.findOne({ awbNumber });
    const nimbusOrderId = shipment?.providerShipmentId;

    if (!nimbusOrderId) {
      throw new AppError(`Cannot schedule pickup: no NimbusPost order found for AWB ${awbNumber}`, 404, 'SHIPMENT_NOT_FOUND');
    }

    const dateStr = pickupDate ? pickupDate.toISOString().split('T')[0] : undefined;
    const res = await nimbusPostClient.schedulePickup([nimbusOrderId], dateStr);

    return {
      pickupId: res.data?.pickup_id || `PKP-${Date.now()}`,
      status: 'PICKUP_REQUESTED'
    };
  }

  async getTracking(awbNumber: string): Promise<{ status: string; history: TrackingEvent[] }> {
    const res = await nimbusPostClient.getTracking(awbNumber);
    const trackData = res.data;
    const scans = trackData?.scans || [];
    const rawStatus = (trackData?.latest?.shipStatus || trackData?.orderStatus || 'in transit').toLowerCase();

    const mappedStatus = mapNimbusTrackingStatus(rawStatus);

    const history: TrackingEvent[] = scans.map((s) => {
      const scanStatus = (s.status || mappedStatus).toUpperCase();
      const scanLocation = (s.location || '').trim();
      const scanDesc = (s.remark || s.status || 'Tracking scan recorded').trim();
      const scanDate = s.timestamp ? new Date(s.timestamp) : new Date();
      const tsKey = Number.isNaN(scanDate.getTime()) ? String(s.timestamp || '') : scanDate.toISOString();
      return {
        status: scanStatus,
        location: scanLocation,
        description: scanDesc,
        timestamp: scanDate,
        providerEventId: `nimbus_${awbNumber}_${tsKey}_${scanStatus}_${scanLocation}`.slice(0, 128)
      };
    });

    return {
      status: mappedStatus,
      history
    };
  }

  async cancelShipment(_providerShipmentId: string, awbNumber: string): Promise<{ success: boolean }> {
    const res = await nimbusPostClient.cancelShipment(awbNumber, 'Cancelled by admin');
    return { success: Boolean(res.data?.cancelled ?? true) };
  }
}

/**
 * Maps a raw NimbusPost tracking status string to an internal Shipment status.
 * Checks RTO/cancelled/NDR/failed/undelivered before DELIVERED and uses word boundaries
 * so "undelivered", "not delivered", "delivery failed", and "rto delivered" never map to DELIVERED.
 */
export function mapNimbusTrackingStatus(rawStatusInput: string): string {
  const rawStatus = (rawStatusInput || '').trim().toLowerCase();
  if (!rawStatus) return 'LABEL_CREATED';

  if (/\brto\b/.test(rawStatus) || rawStatus.includes('return to origin')) return 'RTO';
  if (rawStatus.includes('cancel')) return 'CANCELLED';
  if (
    /\bndr\b/.test(rawStatus) ||
    rawStatus.includes('failed') ||
    rawStatus.includes('undelivered') ||
    /\bnot\s+delivered\b/.test(rawStatus)
  ) {
    return 'NDR';
  }
  if (rawStatus.includes('out for delivery')) return 'OUT_FOR_DELIVERY';
  if (/\bdelivered\b/.test(rawStatus)) return 'DELIVERED';
  if (
    rawStatus.includes('in transit') ||
    rawStatus.includes('reached') ||
    rawStatus.includes('dispatched')
  ) {
    return 'IN_TRANSIT';
  }
  if (rawStatus.includes('pickup requested') || rawStatus.includes('pickup scheduled')) {
    return 'PICKUP_REQUESTED';
  }
  if (rawStatus.includes('pickup') || rawStatus.includes('picked')) return 'PICKED_UP';
  if (/\bshipped\b/.test(rawStatus)) return 'SHIPPED';

  return 'LABEL_CREATED';
}

export const nimbusPostLogisticsProvider = new NimbusPostLogisticsProvider();
