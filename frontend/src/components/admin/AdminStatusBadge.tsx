"use client";

import type { ComponentType } from "react";
import {
  AlertTriangle,
  Archive,
  Ban,
  CheckCircle2,
  Clock,
  Eye,
  FileCheck2,
  HelpCircle,
  Package,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Truck,
  XCircle,
} from "lucide-react";

export interface AdminStatusMeta {
  badgeClass: string;
  icon: ComponentType<{ className?: string }>;
}

const EMERALD =
  "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800";
const TEAL =
  "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800";
const SKY =
  "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800";
const BLUE =
  "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800";
const VIOLET =
  "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:border-violet-800";
const INDIGO =
  "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800";
const CYAN =
  "bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-950/40 dark:text-cyan-300 dark:border-cyan-800";
const AMBER =
  "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800";
const ORANGE =
  "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800";
const ROSE =
  "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800";
const SLATE =
  "bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700";

export function getAdminStatusMeta(status?: string | null): AdminStatusMeta {
  const key = (status || "").trim().toUpperCase();
  switch (key) {
    case "DELIVERED":
    case "COMPLETED":
    case "ACTIVE":
    case "PAID":
    case "CAPTURED":
    case "PROCESSED":
    case "APPROVED":
    case "RESOLVED":
    case "CONNECTED":
    case "ORDER_CREATED":
      return { badgeClass: EMERALD, icon: CheckCircle2 };
    case "ISSUED":
      return { badgeClass: EMERALD, icon: FileCheck2 };
    case "SENT":
      return { badgeClass: EMERALD, icon: Send };
    case "ACCEPTED":
    case "DESIGN_APPROVED":
      return { badgeClass: TEAL, icon: CheckCircle2 };
    case "CONFIRMED":
    case "QUOTED":
    case "MOCKUP_SHARED":
    case "WAITING_FOR_CUSTOMER":
      return { badgeClass: SKY, icon: Sparkles };
    case "SHIPPED":
      return { badgeClass: BLUE, icon: Truck };
    case "RECEIVED":
    case "AUTHORIZED":
      return { badgeClass: BLUE, icon: Package };
    case "PROCESSING":
      return { badgeClass: VIOLET, icon: Package };
    case "INSPECTING":
      return { badgeClass: VIOLET, icon: Search };
    case "REFUNDED":
      return { badgeClass: INDIGO, icon: RotateCcw };
    case "RETURNED":
      return { badgeClass: CYAN, icon: RotateCcw };
    case "RETURN_REQUESTED":
    case "REVISION_REQUESTED":
      return { badgeClass: ORANGE, icon: RotateCcw };
    case "PENDING":
    case "REQUESTED":
    case "SCHEDULED":
    case "UNDER_REVIEW":
    case "OPEN":
    case "DRAFT":
      return { badgeClass: AMBER, icon: Clock };
    case "NOT_CONFIGURED":
      return { badgeClass: AMBER, icon: AlertTriangle };
    case "ARCHIVED":
      return { badgeClass: ROSE, icon: Archive };
    case "SUSPENDED":
      return { badgeClass: ROSE, icon: ShieldAlert };
    case "CANCELLED":
    case "FAILED":
    case "REJECTED":
    case "VOID":
    case "EXPIRED":
    case "EXHAUSTED":
      return { badgeClass: ROSE, icon: XCircle };
    case "INACTIVE":
    case "DISABLED":
    case "IGNORED":
    case "CLOSED":
      return { badgeClass: SLATE, icon: Ban };
    case "IN_REVIEW":
      return { badgeClass: SKY, icon: Eye };
    default:
      return { badgeClass: SLATE, icon: HelpCircle };
  }
}

export function AdminStatusBadge({
  status,
  label,
  className = "",
  hideIcon = false,
}: {
  status?: string | null;
  label?: string;
  className?: string;
  hideIcon?: boolean;
}) {
  const { badgeClass, icon: Icon } = getAdminStatusMeta(status);
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px] font-semibold uppercase tracking-wide shrink-0 ${badgeClass} ${className}`}
    >
      {!hideIcon && <Icon className="w-3 h-3 shrink-0" />}
      <span>{label ?? (status || "UNKNOWN")}</span>
    </span>
  );
}
