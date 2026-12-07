"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { ShoppingBag } from "lucide-react";

export type FlyTargetType = "cart-bag" | "wishlist-heart";

export const FLY_LANDED_EVENT = "virasat:fly-landed";

// Consistent easeOutQuint-style curve for all flights
const FLY_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const FLOATING_BAG_SIZE = 64;

export interface FlyLandedDetail {
  target: FlyTargetType;
  reducedMotion?: boolean;
}

export interface FlyFlightData {
  id: string;
  target: FlyTargetType;
  twoStageBag: boolean;
  imageSrc: string;
  borderRadius: string;
  startLeft: number;
  startTop: number;
  startWidth: number;
  startHeight: number;
  // Direct 1-stage flight deltas (used for wishlist)
  dx: number;
  dy: number;
  arcPeakY: number;
  endScale: number;
  // 2-stage floating bag coordinates & deltas (used for bag)
  bagLeft: number;
  bagTop: number;
  toBagDx: number;
  toBagDy: number;
  toBagArcPeakY: number;
  toBagEndScale: number;
  bagToNavDx: number;
  bagToNavDy: number;
  bagToNavArcPeakY: number;
  bagToNavEndScale: number;
  hasNavTarget: boolean;
  isLowEnd: boolean;
}

export interface CreateFlyFlightOptions {
  target: FlyTargetType;
  imageSrc: string;
  sourceImageEl?: HTMLElement | null;
  fallbackButtonEl?: HTMLElement | null;
  borderRadius?: string;
}

function isRectInViewport(rect: DOMRect): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    rect.bottom > 0 &&
    rect.top < window.innerHeight &&
    rect.right > 0 &&
    rect.left < window.innerWidth
  );
}

function isElementVisible(el: HTMLElement): boolean {
  if (el.getClientRects().length === 0) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function findVisibleFlyTarget(target: FlyTargetType): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const candidates = document.querySelectorAll<HTMLElement>(`[data-fly-target="${target}"]`);
  for (const el of candidates) {
    if (isElementVisible(el)) {
      return el;
    }
  }
  return null;
}

export function dispatchFlyLanded(target: FlyTargetType, reducedMotion = false) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<FlyLandedDetail>(FLY_LANDED_EVENT, {
      detail: { target, reducedMotion },
    })
  );
}

/**
 * Measures the bottom clearance needed so the transient floating bag
 * sits above any visible sticky mobile action bar without covering buttons.
 */
function getFloatingBagBottomOffset(): number {
  const isDesktop = window.innerWidth >= 1024;
  if (isDesktop) return 24;

  const stickyBar = document.querySelector<HTMLElement>('[data-pdp-sticky-bar="true"]');
  if (stickyBar && isElementVisible(stickyBar)) {
    const rect = stickyBar.getBoundingClientRect();
    if (rect.top < window.innerHeight) {
      return Math.max(96, Math.round(window.innerHeight - rect.top + 16));
    }
  }

  return 96;
}

function detectLowEndDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return typeof navigator.hardwareConcurrency === "number" && navigator.hardwareConcurrency <= 4;
}

/**
 * Measures source and target rects ONCE before animation starts and returns
 * flight parameters, or null if the fly should be skipped.
 * Always dispatches `virasat:fly-landed` immediately when skipping so badges can still pop.
 */
export function createFlyFlight({
  target,
  imageSrc,
  sourceImageEl,
  fallbackButtonEl,
  borderRadius = "8px",
}: CreateFlyFlightOptions): FlyFlightData | null {
  if (typeof window === "undefined" || !imageSrc) return null;

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReducedMotion) {
    dispatchFlyLanded(target, true);
    return null;
  }

  const targetEl = findVisibleFlyTarget(target);
  if (!targetEl && target === "wishlist-heart") {
    // Mobile PDP wishlist fallback: no visible wishlist target (<640px), skip fly & pop badge only
    dispatchFlyLanded(target, false);
    return null;
  }

  let sourceRect: DOMRect | null = null;
  let resolvedBorderRadius = borderRadius;

  if (sourceImageEl && isElementVisible(sourceImageEl)) {
    const imgRect = sourceImageEl.getBoundingClientRect();
    if (isRectInViewport(imgRect)) {
      sourceRect = imgRect;
      const computedRadius = window.getComputedStyle(sourceImageEl).borderRadius;
      if (computedRadius && computedRadius !== "0px") {
        resolvedBorderRadius = computedRadius;
      }
    }
  }

  if (!sourceRect && fallbackButtonEl && isElementVisible(fallbackButtonEl)) {
    const btnRect = fallbackButtonEl.getBoundingClientRect();
    if (isRectInViewport(btnRect)) {
      sourceRect = btnRect;
      const computedRadius = window.getComputedStyle(fallbackButtonEl).borderRadius;
      if (computedRadius && computedRadius !== "0px") {
        resolvedBorderRadius = computedRadius;
      }
    }
  }

  if (!sourceRect) {
    dispatchFlyLanded(target, false);
    return null;
  }

  const srcCenterX = sourceRect.left + sourceRect.width / 2;
  const srcCenterY = sourceRect.top + sourceRect.height / 2;
  const maxDim = Math.max(sourceRect.width, sourceRect.height, 28);
  const endScale = Math.min(1, 28 / maxDim);

  // Target rect (for navbar bag or wishlist heart)
  const targetRect = targetEl ? targetEl.getBoundingClientRect() : null;
  const targetCenterX = targetRect ? targetRect.left + targetRect.width / 2 : window.innerWidth - 36;
  const targetCenterY = targetRect
    ? Math.max(20, targetRect.top + targetRect.height / 2)
    : 28;

  const dx = targetCenterX - srcCenterX;
  const dy = targetCenterY - srcCenterY;
  const arcLift = Math.min(72, Math.max(28, Math.abs(dx) * 0.14));
  const arcPeakY = Math.min(0, dy * 0.35) - arcLift;

  // 2-stage floating bag geometry (bottom-centre)
  const bottomOffset = getFloatingBagBottomOffset();
  const bagLeft = Math.round((window.innerWidth - FLOATING_BAG_SIZE) / 2);
  const bagTop = Math.round(window.innerHeight - bottomOffset - FLOATING_BAG_SIZE);
  const bagCenterX = bagLeft + FLOATING_BAG_SIZE / 2;
  const bagCenterY = bagTop + FLOATING_BAG_SIZE / 2;

  const toBagDx = bagCenterX - srcCenterX;
  const toBagDy = bagCenterY - srcCenterY;
  const toBagArcLift = Math.min(68, Math.max(28, Math.abs(toBagDx) * 0.14));
  const toBagArcPeakY = Math.min(0, toBagDy * 0.35) - toBagArcLift;

  const bagToNavDx = targetCenterX - bagCenterX;
  const bagToNavDy = targetCenterY - bagCenterY;
  const bagToNavArcLift = Math.min(56, Math.max(20, Math.abs(bagToNavDx) * 0.1));
  const bagToNavArcPeakY = Math.min(0, bagToNavDy * 0.35) - bagToNavArcLift;

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    target,
    twoStageBag: target === "cart-bag",
    imageSrc,
    borderRadius: resolvedBorderRadius,
    startLeft: sourceRect.left,
    startTop: sourceRect.top,
    startWidth: sourceRect.width,
    startHeight: sourceRect.height,
    dx,
    dy,
    arcPeakY,
    endScale,
    bagLeft,
    bagTop,
    toBagDx,
    toBagDy,
    toBagArcPeakY,
    toBagEndScale: endScale,
    bagToNavDx,
    bagToNavDy,
    bagToNavArcPeakY,
    bagToNavEndScale: 0.38,
    hasNavTarget: Boolean(targetEl),
    isLowEnd: detectLowEndDevice(),
  };
}

type BagPhase = "pop-in" | "catching" | "fly-to-nav";

interface FlyToTargetProps {
  flight: FlyFlightData | null;
  onComplete: (flightId: string) => void;
  onBagClick?: () => void;
}

export function FlyToTarget({ flight, onComplete, onBagClick }: FlyToTargetProps) {
  const [mounted, setMounted] = useState(false);
  const [bagPhase, setBagPhase] = useState<BagPhase>("pop-in");
  const [showClone, setShowClone] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!flight) {
      setShowClone(false);
      return;
    }

    if (!flight.twoStageBag) {
      setShowClone(true);
      const fallbackMs = flight.isLowEnd ? 550 : 800;
      const safetyTimer = window.setTimeout(() => {
        onComplete(flight.id);
      }, fallbackMs);
      return () => window.clearTimeout(safetyTimer);
    }

    // 2-stage bag sequence:
    // 1. Bag pops in (~200ms)
    // 2. Product clone flies to bag (560ms, or 400ms on low-end) -> bag catch bounce (150ms)
    // 3. Bag flies to navbar cart (460ms, or 360ms on low-end) -> unmounts + navbar bounce
    setBagPhase("pop-in");
    setShowClone(false);

    const productDurationMs = flight.isLowEnd ? 400 : 560;
    const bagFlyDurationMs = flight.isLowEnd ? 360 : 460;
    const cloneStartDelay = 160;
    const catchDelay = cloneStartDelay + productDurationMs;
    const bagFlyDelay = catchDelay + 140;
    const endDelay = bagFlyDelay + bagFlyDurationMs;

    const t1 = window.setTimeout(() => {
      setShowClone(true);
    }, cloneStartDelay);

    const t2 = window.setTimeout(() => {
      setShowClone(false);
      setBagPhase("catching");
    }, catchDelay);

    const t3 = window.setTimeout(() => {
      setBagPhase("fly-to-nav");
    }, bagFlyDelay);

    const t4 = window.setTimeout(() => {
      if (flight.hasNavTarget) {
        dispatchFlyLanded("cart-bag", false);
      } else {
        dispatchFlyLanded("cart-bag", false);
      }
      onComplete(flight.id);
    }, endDelay);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.clearTimeout(t4);
    };
  }, [flight, onComplete]);

  if (!mounted || !flight) return null;

  const productFlyDuration = flight.twoStageBag
    ? flight.isLowEnd
      ? 0.4
      : 0.56
    : flight.isLowEnd
      ? 0.4
      : 0.62;

  const bagFlyDuration = flight.isLowEnd ? 0.36 : 0.46;

  return createPortal(
    <>
      {/* 2-stage transient floating bag (Virasat Club styling, cart-bag only) */}
      {flight.twoStageBag && (
        <motion.button
          key={`bag-${flight.id}`}
          type="button"
          aria-label="View shopping bag"
          onClick={() => {
            onComplete(flight.id);
            onBagClick?.();
          }}
          initial={{
            x: 0,
            y: 0,
            scale: 0.8,
            opacity: 0,
          }}
          animate={
            bagPhase === "pop-in"
              ? {
                  x: 0,
                  y: 0,
                  scale: 1,
                  opacity: 1,
                }
              : bagPhase === "catching"
                ? {
                    x: 0,
                    y: 0,
                    scale: [1, 1.15, 1],
                    opacity: 1,
                  }
                : {
                    x: flight.bagToNavDx,
                    y: [0, flight.bagToNavArcPeakY, flight.bagToNavDy],
                    scale: flight.bagToNavEndScale,
                    opacity: [1, 0.85, 0],
                  }
          }
          transition={
            bagPhase === "pop-in"
              ? { duration: 0.22, ease: FLY_EASE }
              : bagPhase === "catching"
                ? { duration: 0.18, times: [0, 0.45, 1], ease: FLY_EASE }
                : {
                    duration: bagFlyDuration,
                    x: { duration: bagFlyDuration, ease: FLY_EASE },
                    scale: { duration: bagFlyDuration, ease: FLY_EASE },
                    y: { duration: bagFlyDuration, times: [0, 0.35, 1], ease: ["easeOut", FLY_EASE] },
                    opacity: { duration: bagFlyDuration, times: [0, 0.65, 1], ease: "easeOut" },
                  }
          }
          style={{
            position: "fixed",
            left: flight.bagLeft,
            top: flight.bagTop,
            width: FLOATING_BAG_SIZE,
            height: FLOATING_BAG_SIZE,
            zIndex: 60,
            transformOrigin: "center center",
            willChange: "transform, opacity",
            boxShadow: "0 12px 28px rgba(28, 25, 23, 0.16)",
          }}
          className="flex items-center justify-center rounded-2xl bg-surface-container-lowest border border-outline-variant text-brand cursor-pointer focus:outline-none"
        >
          <ShoppingBag className="w-6 h-6 stroke-[1.75]" />
        </motion.button>
      )}

      {/* Cloned product image */}
      {showClone && (
        <motion.img
          key={`clone-${flight.id}`}
          src={flight.imageSrc}
          alt=""
          aria-hidden="true"
          initial={{
            x: 0,
            y: 0,
            scale: 1,
            opacity: 0.96,
          }}
          animate={{
            x: flight.twoStageBag ? flight.toBagDx : flight.dx,
            y: [
              0,
              flight.twoStageBag ? flight.toBagArcPeakY : flight.arcPeakY,
              flight.twoStageBag ? flight.toBagDy : flight.dy,
            ],
            scale: flight.twoStageBag ? flight.toBagEndScale : flight.endScale,
            opacity: [0.96, 0.9, 0.2],
          }}
          transition={{
            duration: productFlyDuration,
            x: { duration: productFlyDuration, ease: FLY_EASE },
            scale: { duration: productFlyDuration, ease: FLY_EASE },
            y: {
              duration: productFlyDuration,
              times: [0, 0.38, 1],
              ease: ["easeOut", FLY_EASE],
            },
            opacity: {
              duration: productFlyDuration,
              times: [0, 0.65, 1],
              ease: "easeOut",
            },
          }}
          onAnimationComplete={() => {
            if (!flight.twoStageBag) {
              dispatchFlyLanded(flight.target, false);
              onComplete(flight.id);
            }
          }}
          style={{
            position: "fixed",
            left: flight.startLeft,
            top: flight.startTop,
            width: flight.startWidth,
            height: flight.startHeight,
            borderRadius: flight.borderRadius,
            objectFit: "cover",
            pointerEvents: "none",
            zIndex: 61,
            transformOrigin: "center center",
            willChange: "transform, opacity",
            boxShadow: "0 8px 20px rgba(28, 25, 23, 0.14)",
          }}
        />
      )}
    </>,
    document.body
  );
}
