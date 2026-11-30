import { api } from "./api";

export type AdminUnreadSection = "orders" | "returns" | "cancellations" | "all";

export interface AdminUnreadCounts {
  unreadOrders: number;
  unreadReturns: number;
  unreadCancellations: number;
}

export const ADMIN_UNREAD_EVENT = "admin-unread-updated";

export function emitAdminUnreadUpdate(counts: AdminUnreadCounts): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<AdminUnreadCounts>(ADMIN_UNREAD_EVENT, { detail: counts }));
}

export async function markAdminSectionSeen(
  section: AdminUnreadSection
): Promise<{ previousSeenAt: string | null; unread: AdminUnreadCounts } | null> {
  try {
    const res = await api.post("/admin/seen", { section });
    const data = res.data?.data;
    if (!data) return null;

    const unread: AdminUnreadCounts = {
      unreadOrders: typeof data.unreadOrders === "number" ? data.unreadOrders : 0,
      unreadReturns: typeof data.unreadReturns === "number" ? data.unreadReturns : 0,
      unreadCancellations:
        typeof data.unreadCancellations === "number" ? data.unreadCancellations : 0,
    };

    emitAdminUnreadUpdate(unread);

    return {
      previousSeenAt: typeof data.previousSeenAt === "string" ? data.previousSeenAt : null,
      unread,
    };
  } catch {
    return null;
  }
}
