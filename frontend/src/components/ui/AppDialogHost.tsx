"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AlertTriangle, HelpCircle, X } from "lucide-react";
import {
  DialogRequest,
  cancelAllDialogs,
  resolveCurrentDialog,
  subscribeToDialogs,
} from "@/lib/dialog";

export function AppDialogHost() {
  const pathname = usePathname();
  const prevPathnameRef = useRef(pathname);
  const [active, setActive] = useState<DialogRequest | null>(null);
  const [inputValue, setInputValue] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (prevPathnameRef.current !== pathname) {
      prevPathnameRef.current = pathname;
      cancelAllDialogs();
    }
  }, [pathname]);

  useEffect(() => {
    return subscribeToDialogs((req) => {
      setActive(req);
      setValidationError(null);
      if (req?.kind === "prompt") {
        setInputValue(req.options.defaultValue ?? "");
      } else {
        setInputValue("");
      }
    });
  }, []);

  // Focus management and body scroll lock while dialog is open
  useEffect(() => {
    if (!active) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      if (active.kind === "prompt") {
        inputRef.current?.focus();
        inputRef.current?.select();
      } else {
        confirmBtnRef.current?.focus();
      }
    }, 20);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        resolveCurrentDialog(active.kind === "confirm" ? false : null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [active]);

  if (!active) return null;

  const isDanger = active.options.variant === "danger";

  const handleCancel = () => {
    resolveCurrentDialog(active.kind === "confirm" ? false : null);
  };

  const handleConfirm = () => {
    if (active.kind === "confirm") {
      resolveCurrentDialog(true);
      return;
    }

    const opts = active.options;
    const trimmed = inputValue.trim();

    if (opts.required && !trimmed) {
      setValidationError("This field is required.");
      inputRef.current?.focus();
      return;
    }

    if (opts.inputType === "number" && trimmed !== "") {
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        setValidationError("Please enter a valid number.");
        inputRef.current?.focus();
        return;
      }
      if (opts.min !== undefined && num < opts.min) {
        setValidationError(`Value must be at least ${opts.min}.`);
        inputRef.current?.focus();
        return;
      }
      if (opts.max !== undefined && num > opts.max) {
        setValidationError(`Value cannot exceed ${opts.max}.`);
        inputRef.current?.focus();
        return;
      }
    }

    if (opts.validate) {
      const customError = opts.validate(inputValue);
      if (customError) {
        setValidationError(customError);
        inputRef.current?.focus();
        return;
      }
    }

    resolveCurrentDialog(inputValue);
  };

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs"
      onClick={handleCancel}
    >
      <div
        role={active.kind === "confirm" && isDanger ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby="app-dialog-title"
        aria-describedby={active.options.description ? "app-dialog-desc" : undefined}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-2xl shadow-2xl p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                isDanger
                  ? "bg-red-500/10 text-red-600"
                  : "bg-surface-container-high text-on-surface"
              }`}
            >
              {isDanger ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <HelpCircle className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2
                id="app-dialog-title"
                className="font-headline-sm text-base sm:text-lg font-bold text-on-surface leading-snug"
              >
                {active.options.title}
              </h2>
              {active.options.description && (
                <p
                  id="app-dialog-desc"
                  className="mt-1.5 text-xs sm:text-sm text-on-surface-variant leading-relaxed"
                >
                  {active.options.description}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleCancel}
            aria-label="Close dialog"
            className="w-8 h-8 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container flex items-center justify-center shrink-0 active:scale-95 transition-transform cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {active.kind === "prompt" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleConfirm();
            }}
            className="space-y-2"
          >
            <input
              ref={inputRef}
              type={active.options.inputType ?? "text"}
              value={inputValue}
              min={active.options.min}
              max={active.options.max}
              step={active.options.step}
              placeholder={active.options.placeholder}
              onChange={(e) => {
                setInputValue(e.target.value);
                if (validationError) setValidationError(null);
              }}
              className="w-full bg-surface-container-low border border-outline-variant/60 rounded-xl px-3.5 py-2.5 text-sm text-on-surface placeholder:text-on-surface-variant focus:outline-none focus:border-primary"
            />
            {validationError && (
              <p className="text-xs font-medium text-red-600">{validationError}</p>
            )}
          </form>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={handleCancel}
            className="w-full sm:w-auto px-4 py-2.5 min-h-[44px] rounded-xl border border-outline-variant/60 bg-surface text-on-surface font-mono text-xs font-bold uppercase tracking-wider hover:bg-surface-container active:scale-[0.97] transition-[transform,background-color] duration-150 cursor-pointer"
          >
            {active.options.cancelLabel ?? "Cancel"}
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            onClick={handleConfirm}
            className={`w-full sm:w-auto px-5 py-2.5 min-h-[44px] rounded-xl font-mono text-xs font-bold uppercase tracking-wider active:scale-[0.97] transition-[transform,background-color] duration-150 cursor-pointer shadow-xs ${
              isDanger
                ? "bg-red-600 hover:bg-red-700 text-white"
                : "bg-neutral-900 hover:bg-neutral-800 text-white"
            }`}
          >
            {active.options.confirmLabel ?? (active.kind === "prompt" ? "Submit" : "Confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
