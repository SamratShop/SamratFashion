"use client";

import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";

interface MobileBackButtonProps {
  fallbackHref?: string;
  label?: string;
  className?: string;
}

export function MobileBackButton({
  fallbackHref = "/shop",
  label = "Back",
  className = "",
}: MobileBackButtonProps) {
  const router = useRouter();

  const handleBack = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      router.push(fallbackHref);
    }
  };

  return (
    <button
      type="button"
      onClick={handleBack}
      aria-label={label}
      className={`lg:hidden inline-flex items-center gap-1.5 min-h-[44px] px-2.5 -ml-2.5 py-1.5 rounded-lg font-mono text-[11px] uppercase tracking-wider font-bold text-on-surface-variant hover:text-on-surface hover:bg-surface-container/60 active:scale-[0.97] transition-[color,background-color,transform] duration-150 ease-out cursor-pointer ${className}`}
    >
      <ArrowLeft className="w-4 h-4 shrink-0" />
      <span>{label}</span>
    </button>
  );
}
