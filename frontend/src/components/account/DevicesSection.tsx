"use client";

import { useCallback, useEffect, useState } from "react";
import { Laptop, Smartphone, LogOut, ShieldCheck, AlertCircle, RefreshCw, ChevronDown } from "lucide-react";
import { api } from "@/lib/api";
import { appConfirm } from "@/lib/dialog";

export interface ActiveDeviceSession {
  id: string;
  device: string;
  browser: string;
  os: string;
  isMobile: boolean;
  ip: string;
  lastUsedAt: string;
  createdAt: string;
  isCurrent: boolean;
}

function formatRelativeTime(isoDate?: string): string {
  if (!isoDate) return "Active recently";
  const ts = new Date(isoDate).getTime();
  if (!Number.isFinite(ts)) return "Active recently";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Active now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return diffMin === 1 ? "1 minute ago" : `${diffMin} minutes ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return diffHr === 1 ? "1 hour ago" : `${diffHr} hours ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return diffDay === 1 ? "1 day ago" : `${diffDay} days ago`;
  return new Date(ts).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "response" in err) {
    const resp = (err as { response?: { data?: { message?: string } } }).response;
    if (resp?.data?.message && typeof resp.data.message === "string") {
      return resp.data.message;
    }
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export function DevicesSection() {
  const [isExpanded, setIsExpanded] = useState(false);
  const [sessions, setSessions] = useState<ActiveDeviceSession[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [isRevokingOthers, setIsRevokingOthers] = useState(false);

  const fetchSessions = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.get("/auth/sessions");
      const list = Array.isArray(res.data?.data?.sessions) ? res.data.data.sessions : [];
      setSessions(list);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to load logged-in devices."));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSessions();
  }, [fetchSessions]);

  const handleRevokeSession = async (session: ActiveDeviceSession) => {
    setActionError(null);
    const confirmed = await appConfirm({
      title: `Log out ${session.device}?`,
      description: "This device will be signed out immediately and will need to sign in again.",
      confirmLabel: "Log out",
      cancelLabel: "Cancel",
      variant: "danger",
    });
    if (!confirmed) return;

    setRevokingId(session.id);
    try {
      await api.delete(`/auth/sessions/${encodeURIComponent(session.id)}`);
      setSessions((prev) => prev.filter((item) => item.id !== session.id));
    } catch (err) {
      setActionError(getErrorMessage(err, "Failed to log out that device."));
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeOthers = async () => {
    setActionError(null);
    const confirmed = await appConfirm({
      title: "Log out other devices?",
      description: "All other active sessions will be signed out immediately. This device will stay signed in.",
      confirmLabel: "Log out other devices",
      cancelLabel: "Cancel",
      variant: "danger",
    });
    if (!confirmed) return;

    setIsRevokingOthers(true);
    try {
      await api.post("/auth/sessions/revoke-others");
      setSessions((prev) => prev.filter((item) => item.isCurrent));
    } catch (err) {
      setActionError(getErrorMessage(err, "Failed to log out other devices."));
    } finally {
      setIsRevokingOthers(false);
    }
  };

  const otherDevicesCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <section
      aria-labelledby="logged-in-devices-heading"
      className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-4 sm:p-6 shadow-sm"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setIsExpanded((prev) => !prev)}
          aria-expanded={isExpanded}
          className="flex items-center gap-3 text-left cursor-pointer group flex-1 min-w-0"
        >
          <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 id="logged-in-devices-heading" className="font-headline-sm text-lg font-bold text-on-surface group-hover:text-primary transition-colors">
              Logged-in devices
            </h2>
            <p className="text-xs text-on-surface-variant">
              Manage active sessions across your browsers and phones.
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setIsExpanded((prev) => !prev)}
          aria-expanded={isExpanded}
          className="px-3.5 py-2 rounded-xl border border-outline-variant text-xs font-semibold text-on-surface hover:bg-surface-container-low active:scale-[0.97] transition-[background-color,transform] duration-150 ease-out inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto flex-shrink-0 tabular-nums"
        >
          <span>{isLoading ? "View devices" : `View devices (${sessions.length})`}</span>
          <ChevronDown
            className={`w-4 h-4 transition-transform duration-150 ease-out ${isExpanded ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      {isExpanded && (
        <div className="border-t border-outline-variant/20 pt-4 mt-4 space-y-4">
          {!isLoading && !error && otherDevicesCount > 0 && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleRevokeOthers}
                disabled={isRevokingOthers || revokingId !== null}
                className="px-3.5 py-2 rounded-xl border border-outline-variant text-error text-xs font-bold font-label-caps hover:bg-error-container/10 active:scale-[0.97] transition-[background-color,border-color,transform] duration-150 ease-out disabled:opacity-50 cursor-pointer tabular-nums"
              >
                {isRevokingOthers ? "Logging out..." : `Log out other devices (${otherDevicesCount})`}
              </button>
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="rounded-xl border border-error/30 bg-error-container/10 px-3.5 py-2.5 text-xs text-error flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{actionError}</span>
            </div>
          )}

          {isLoading ? (
            <div className="space-y-3 animate-pulse" aria-label="Loading logged-in devices">
              {[1, 2].map((i) => (
                <div
                  key={i}
                  className="flex items-center justify-between gap-4 rounded-xl border border-outline-variant/20 p-3.5"
                >
                  <div className="flex items-center gap-3 flex-1">
                    <div className="w-9 h-9 rounded-lg bg-surface-container flex-shrink-0" />
                    <div className="space-y-2 flex-1">
                      <div className="h-4 w-40 bg-surface-container rounded" />
                      <div className="h-3 w-52 bg-surface-container rounded" />
                    </div>
                  </div>
                  <div className="h-8 w-20 bg-surface-container rounded-lg" />
                </div>
              ))}
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-xl border border-error/30 bg-error-container/10 p-4 text-xs text-error flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={fetchSessions}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-error/40 font-bold hover:bg-error-container/20 active:scale-[0.97] transition-[background-color,transform] duration-150 ease-out cursor-pointer self-start sm:self-auto"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          ) : sessions.length === 0 ? (
            <p className="text-xs text-on-surface-variant py-2">
              No active device sessions found.
            </p>
          ) : (
            <ul className="divide-y divide-outline-variant/15 border border-outline-variant/20 rounded-xl overflow-hidden">
              {sessions.map((session) => {
                const Icon = session.isMobile ? Smartphone : Laptop;
                const isRowBusy = revokingId === session.id || isRevokingOthers;
                return (
                  <li
                    key={session.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 sm:px-4 bg-surface-container-lowest"
                  >
                    <div className="flex items-start sm:items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-surface-container text-on-surface flex items-center justify-center flex-shrink-0">
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-on-surface">
                            {session.device}
                          </span>
                          {session.isCurrent && (
                            <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase">
                              This device
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-on-surface-variant mt-0.5 tabular-nums">
                          {formatRelativeTime(session.lastUsedAt)} · IP {session.ip}
                        </p>
                      </div>
                    </div>

                    {!session.isCurrent && (
                      <button
                        type="button"
                        onClick={() => handleRevokeSession(session)}
                        disabled={isRowBusy}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline-variant/60 text-xs font-bold text-on-surface hover:border-error hover:text-error active:scale-[0.97] transition-[border-color,color,transform] duration-150 ease-out disabled:opacity-50 cursor-pointer self-start sm:self-auto flex-shrink-0"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        {revokingId === session.id ? "Logging out..." : "Log out"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
