"use client";

import { useState } from "react";
import Image from "next/image";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { optimizeImageUrl } from "@/lib/imageUtils";
import {
  DEFAULT_CATEGORY_FOCUS,
  DEFAULT_CATEGORY_ZOOM,
  MAX_CATEGORY_ZOOM,
  MIN_CATEGORY_ZOOM,
  clampCategoryZoom,
  clampFocusPercent,
  getCategoryFocalPoint,
  getCategoryImageStyle,
  getCategoryInitials,
  isConfiguredNextImageSrc,
  isValidCategoryImageUrl,
} from "@/lib/categoryCircle";

interface CategoryFocalPointPickerProps {
  src?: string;
  name: string;
  focusX?: number;
  focusY?: number;
  zoom?: number;
  onChange: (nextX: number, nextY: number, nextZoom: number) => void;
}

export function CategoryFocalPointPicker({
  src,
  name,
  focusX,
  focusY,
  zoom,
  onChange,
}: CategoryFocalPointPickerProps) {
  const [draggingTarget, setDraggingTarget] = useState<"full" | "circle" | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const { x, y } = getCategoryFocalPoint(focusX, focusY);
  const currentZoom = clampCategoryZoom(zoom, DEFAULT_CATEGORY_ZOOM);
  const hasValidImage = isValidCategoryImageUrl(src) && failedSrc !== src;
  const optimizedSrc = hasValidImage ? optimizeImageUrl(src, 200) : "";
  const initials = getCategoryInitials(name);
  const imageStyle = getCategoryImageStyle(x, y, currentZoom);
  const isDefault =
    x === DEFAULT_CATEGORY_FOCUS &&
    y === DEFAULT_CATEGORY_FOCUS &&
    currentZoom === DEFAULT_CATEGORY_ZOOM;

  const updateFromPointer = (
    el: HTMLDivElement,
    clientX: number,
    clientY: number
  ) => {
    if (!hasValidImage) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const rawX = ((clientX - rect.left) / rect.width) * 100;
    const rawY = ((clientY - rect.top) / rect.height) * 100;
    const nextX = Math.round(clampFocusPercent(rawX));
    const nextY = Math.round(clampFocusPercent(rawY));
    onChange(nextX, nextY, currentZoom);
  };

  const handlePointerDown = (
    target: "full" | "circle",
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!hasValidImage) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingTarget(target);
    updateFromPointer(e.currentTarget, e.clientX, e.clientY);
  };

  const handlePointerMove = (
    target: "full" | "circle",
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (draggingTarget !== target || !hasValidImage) return;
    updateFromPointer(e.currentTarget, e.clientX, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingTarget) return;
    setDraggingTarget(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleZoomStep = (delta: number) => {
    if (!hasValidImage) return;
    onChange(x, y, clampCategoryZoom(currentZoom + delta));
  };

  return (
    <div className="p-3.5 rounded-xl bg-surface-container-low border border-outline-variant/40 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <span className="font-mono text-[11px] uppercase font-bold text-on-surface block">
            Shop Circle Crop, Focal Point &amp; Zoom
          </span>
          <span className="font-body-sm text-[11px] text-on-surface-variant">
            {hasValidImage
              ? "Click or drag on the full image or circle, and use Zoom / X / Y controls."
              : "Add an image URL or upload an image to adjust crop and zoom."}
          </span>
        </div>
        <button
          type="button"
          disabled={isDefault || !hasValidImage}
          onClick={() =>
            onChange(DEFAULT_CATEGORY_FOCUS, DEFAULT_CATEGORY_FOCUS, DEFAULT_CATEGORY_ZOOM)
          }
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-mono text-[10px] uppercase font-bold border border-outline-variant/50 text-on-surface-variant hover:text-on-surface hover:border-neutral-900 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-colors"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Reset</span>
        </button>
      </div>

      {/* Full Image Picker + Live Shop Circle Preview */}
      <div className="flex items-center gap-3.5">
        <div className="flex-1 min-w-0 rounded-lg bg-surface-container-highest/50 border border-outline-variant/40 p-2 flex items-center justify-center min-h-[124px]">
          {hasValidImage ? (
            <div
              onPointerDown={(e) => handlePointerDown("full", e)}
              onPointerMove={(e) => handlePointerMove("full", e)}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              aria-label="Full category image focal-point selector"
              className="relative inline-block select-none touch-none cursor-crosshair"
            >
              <Image
                key={`full-${optimizedSrc}`}
                src={optimizedSrc}
                alt={name || "Full category image"}
                width={200}
                height={200}
                unoptimized={!isConfiguredNextImageSrc(optimizedSrc)}
                className="block max-h-28 max-w-full w-auto h-auto rounded pointer-events-none"
                onError={() => setFailedSrc(src || null)}
              />
              <span
                aria-hidden="true"
                className="absolute w-3.5 h-3.5 rounded-full bg-white/95 border-2 border-neutral-900 shadow-sm -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                style={{ left: `${x}%`, top: `${y}%` }}
              />
            </div>
          ) : (
            <span className="font-mono text-[10px] uppercase text-on-surface-variant text-center px-2">
              No image selected
            </span>
          )}
        </div>

        {/* Live Shop Circle Tile Preview */}
        <div className="w-24 shrink-0 flex flex-col items-center gap-1.5">
          <div
            onPointerDown={(e) => handlePointerDown("circle", e)}
            onPointerMove={(e) => handlePointerMove("circle", e)}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            aria-label="Category circle preview"
            className={`relative w-24 h-24 rounded-full overflow-hidden flex items-center justify-center ring-2 ring-neutral-900 ring-offset-2 ring-offset-surface-container-low select-none touch-none ${
              hasValidImage ? "bg-white cursor-crosshair" : "bg-surface-container-high cursor-default"
            }`}
          >
            {hasValidImage ? (
              <Image
                key={`circle-${optimizedSrc}`}
                src={optimizedSrc}
                alt={name || "Category circle preview"}
                fill
                sizes="96px"
                unoptimized={!isConfiguredNextImageSrc(optimizedSrc)}
                className="pointer-events-none"
                style={imageStyle}
                onError={() => setFailedSrc(src || null)}
              />
            ) : (
              <span className="font-mono text-lg font-bold uppercase text-on-surface-variant select-none">
                {initials}
              </span>
            )}
          </div>
          <span className="w-full text-center font-mono text-[10px] uppercase tracking-wider font-bold text-on-surface leading-tight line-clamp-2 break-words">
            {name.trim() || "Category"}
          </span>
        </div>
      </div>

      {/* Keyboard-accessible Zoom + X / Y sliders */}
      <div className="space-y-2.5 pt-1">
        <div className="space-y-1">
          <div className="flex items-center justify-between font-mono text-[11px]">
            <label htmlFor="category-image-zoom" className="uppercase font-bold text-on-surface">
              Zoom
            </label>
            <span className="tabular-nums text-on-surface-variant font-bold">
              {currentZoom.toFixed(2)}x
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasValidImage || currentZoom <= MIN_CATEGORY_ZOOM}
              onClick={() => handleZoomStep(-0.1)}
              aria-label="Zoom out category image"
              className="p-1.5 rounded-md border border-outline-variant/50 text-on-surface-variant hover:text-on-surface hover:border-neutral-900 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-transform active:scale-[0.97]"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <input
              id="category-image-zoom"
              type="range"
              min={MIN_CATEGORY_ZOOM}
              max={MAX_CATEGORY_ZOOM}
              step={0.05}
              value={currentZoom}
              disabled={!hasValidImage}
              onChange={(e) => onChange(x, y, clampCategoryZoom(Number(e.target.value)))}
              className="flex-1 accent-neutral-900 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            />
            <button
              type="button"
              disabled={!hasValidImage || currentZoom >= MAX_CATEGORY_ZOOM}
              onClick={() => handleZoomStep(0.1)}
              aria-label="Zoom in category image"
              className="p-1.5 rounded-md border border-outline-variant/50 text-on-surface-variant hover:text-on-surface hover:border-neutral-900 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-transform active:scale-[0.97]"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <label htmlFor="category-focus-x" className="uppercase font-bold text-on-surface">
                Horizontal (X)
              </label>
              <span className="tabular-nums text-on-surface-variant font-bold">{x}%</span>
            </div>
            <input
              id="category-focus-x"
              type="range"
              min={0}
              max={100}
              value={x}
              disabled={!hasValidImage}
              onChange={(e) => onChange(Number(e.target.value), y, currentZoom)}
              className="w-full accent-neutral-900 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <label htmlFor="category-focus-y" className="uppercase font-bold text-on-surface">
                Vertical (Y)
              </label>
              <span className="tabular-nums text-on-surface-variant font-bold">{y}%</span>
            </div>
            <input
              id="category-focus-y"
              type="range"
              min={0}
              max={100}
              value={y}
              disabled={!hasValidImage}
              onChange={(e) => onChange(x, Number(e.target.value), currentZoom)}
              className="w-full accent-neutral-900 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
