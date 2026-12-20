"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { invalidateStoreSettingsCache } from "@/lib/useStoreSettings";
import { IndianRupee, Truck, RotateCcw, Info, Bell, BellOff, Mail, Plus, X, Award } from "lucide-react";
import { toast } from "sonner";
import {
  subscribeToPush,
  unsubscribeFromPush,
  isSubscribedToPush,
  isPushSupported,
} from "@/lib/pushNotifications";
import { fetchAdminPermissions, can, canManage, type AdminPermissionsData } from "@/lib/adminPermissions";

interface StoreSettings {
  freeShippingThreshold: number;
  standardShippingFee: number;
  customerLoyaltyEarnPercent: number;
  defaultInfluencerRewardType: "PERCENTAGE" | "FIXED";
  defaultInfluencerRewardValue: number;
  orderNotificationEmails?: string[];
  currency?: string;
}

const DEFAULT_SETTINGS: StoreSettings = {
  freeShippingThreshold: 999,
  standardShippingFee: 100,
  customerLoyaltyEarnPercent: 3,
  defaultInfluencerRewardType: "PERCENTAGE",
  defaultInfluencerRewardValue: 5,
  orderNotificationEmails: [],
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_ALERT_EMAILS = 10;

function formatRupees(value: number): string {
  return `₹${Number(value || 0).toLocaleString("en-IN")}`;
}

export default function AdminStoreSettingsPage() {
  const [savedSettings, setSavedSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [threshold, setThreshold] = useState(String(DEFAULT_SETTINGS.freeShippingThreshold));
  const [fee, setFee] = useState(String(DEFAULT_SETTINGS.standardShippingFee));
  const [loyaltyEarnPercent, setLoyaltyEarnPercent] = useState(
    String(DEFAULT_SETTINGS.customerLoyaltyEarnPercent)
  );
  const [infRewardType, setInfRewardType] = useState<"PERCENTAGE" | "FIXED">(
    DEFAULT_SETTINGS.defaultInfluencerRewardType
  );
  const [infRewardValue, setInfRewardValue] = useState(
    String(DEFAULT_SETTINGS.defaultInfluencerRewardValue)
  );
  const [savingLoyalty, setSavingLoyalty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [isPushSubscribed, setIsPushSubscribed] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushSupported, setPushSupported] = useState(false);

  // Order alert email recipients state
  const [savedEmails, setSavedEmails] = useState<string[]>([]);
  const [alertEmails, setAlertEmails] = useState<string[]>([]);
  const [emailInput, setEmailInput] = useState("");
  const [emailInputError, setEmailInputError] = useState("");
  const [savingEmails, setSavingEmails] = useState(false);
  const [perms, setPerms] = useState<AdminPermissionsData | null>(null);

  useEffect(() => {
    setPushSupported(isPushSupported());
    isSubscribedToPush().then((sub) => setIsPushSubscribed(sub)).catch(() => {});
    fetchAdminPermissions().then(setPerms).catch(() => {});
  }, []);

  const canManageSettings = canManage(perms, "settings") && can(perms, "canManageSettings");

  const handleTogglePush = async () => {
    setPushLoading(true);
    try {
      if (isPushSubscribed) {
        await unsubscribeFromPush();
        setIsPushSubscribed(false);
      } else {
        const res = await subscribeToPush();
        if (res.success) {
          setIsPushSubscribed(true);
        } else {
          toast.error(res.error || "Failed to enable browser notifications");
        }
      }
    } catch (err: any) {
      toast.error(err.message || "Notification error");
    } finally {
      setPushLoading(false);
    }
  };

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    setError("");
    try {
      const res = await api.get("/admin/settings");
      const data = res.data?.data;
      if (data && typeof data.freeShippingThreshold === "number") {
        const next: StoreSettings = {
          freeShippingThreshold: data.freeShippingThreshold,
          standardShippingFee: data.standardShippingFee,
          customerLoyaltyEarnPercent:
            typeof data.customerLoyaltyEarnPercent === "number"
              ? data.customerLoyaltyEarnPercent
              : DEFAULT_SETTINGS.customerLoyaltyEarnPercent,
          defaultInfluencerRewardType:
            data.defaultInfluencerRewardType === "FIXED" ? "FIXED" : "PERCENTAGE",
          defaultInfluencerRewardValue:
            typeof data.defaultInfluencerRewardValue === "number"
              ? data.defaultInfluencerRewardValue
              : DEFAULT_SETTINGS.defaultInfluencerRewardValue,
        };
        setSavedSettings(next);
        setThreshold(String(next.freeShippingThreshold));
        setFee(String(next.standardShippingFee));
        setLoyaltyEarnPercent(String(next.customerLoyaltyEarnPercent));
        setInfRewardType(next.defaultInfluencerRewardType);
        setInfRewardValue(String(next.defaultInfluencerRewardValue));
      }
      if (Array.isArray(data?.orderNotificationEmails)) {
        const normalized = data.orderNotificationEmails
          .filter((e: unknown): e is string => typeof e === "string" && e.trim().length > 0)
          .map((e: string) => e.trim().toLowerCase());
        setSavedEmails(normalized);
        setAlertEmails(normalized);
      }
      setLoadFailed(false);
    } catch (err: any) {
      setLoadFailed(true);
      setError(err.response?.data?.message || "Failed to load store settings.");
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const parsedThreshold = threshold.trim() === "" ? Number.NaN : Number(threshold);
  const parsedFee = fee.trim() === "" ? Number.NaN : Number(fee);
  const thresholdValid = Number.isFinite(parsedThreshold) && parsedThreshold >= 0;
  const feeValid = Number.isFinite(parsedFee) && parsedFee >= 0;
  const formValid = thresholdValid && feeValid;
  const isDirty =
    parsedThreshold !== savedSettings.freeShippingThreshold ||
    parsedFee !== savedSettings.standardShippingFee;

  const previewThreshold = thresholdValid ? parsedThreshold : savedSettings.freeShippingThreshold;
  const previewFee = feeValid ? parsedFee : savedSettings.standardShippingFee;

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setSuccess("");

    if (!thresholdValid || !feeValid) {
      setError("Both amounts must be valid non-negative numbers.");
      return;
    }

    setSaving(true);
    try {
      const res = await api.put("/admin/settings", {
        freeShippingThreshold: parsedThreshold,
        standardShippingFee: parsedFee,
      });
      const data = res.data?.data;
      const next: StoreSettings = {
        ...savedSettings,
        freeShippingThreshold:
          typeof data?.freeShippingThreshold === "number"
            ? data.freeShippingThreshold
            : parsedThreshold,
        standardShippingFee:
          typeof data?.standardShippingFee === "number" ? data.standardShippingFee : parsedFee,
      };
      setSavedSettings(next);
      setThreshold(String(next.freeShippingThreshold));
      setFee(String(next.standardShippingFee));
      invalidateStoreSettingsCache();
      setSuccess("Delivery settings saved. New carts and checkouts use these values immediately.");
    } catch (err: any) {
      setError(err.response?.data?.message || "Failed to save store settings.");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveLoyaltySettings = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsedEarn = Number(loyaltyEarnPercent);
    const parsedInfVal = Number(infRewardValue);

    if (!Number.isFinite(parsedEarn) || parsedEarn < 0 || parsedEarn > 100) {
      toast.error("Customer loyalty earn rate must be between 0% and 100%.");
      return;
    }
    if (!Number.isFinite(parsedInfVal) || parsedInfVal < 0) {
      toast.error("Influencer reward value cannot be negative.");
      return;
    }
    if (infRewardType === "PERCENTAGE" && parsedInfVal > 100) {
      toast.error("Influencer percentage reward cannot exceed 100%.");
      return;
    }

    setSavingLoyalty(true);
    try {
      const res = await api.put("/admin/settings", {
        customerLoyaltyEarnPercent: parsedEarn,
        defaultInfluencerRewardType: infRewardType,
        defaultInfluencerRewardValue: parsedInfVal,
      });
      const data = res.data?.data;
      setSavedSettings((prev) => ({
        ...prev,
        customerLoyaltyEarnPercent:
          typeof data?.customerLoyaltyEarnPercent === "number"
            ? data.customerLoyaltyEarnPercent
            : parsedEarn,
        defaultInfluencerRewardType:
          data?.defaultInfluencerRewardType === "FIXED" ? "FIXED" : "PERCENTAGE",
        defaultInfluencerRewardValue:
          typeof data?.defaultInfluencerRewardValue === "number"
            ? data.defaultInfluencerRewardValue
            : parsedInfVal,
      }));
      invalidateStoreSettingsCache();
      toast.success("Loyalty & influencer reward settings saved.");
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to save loyalty settings.");
    } finally {
      setSavingLoyalty(false);
    }
  };

  const handleReset = () => {
    setThreshold(String(savedSettings.freeShippingThreshold));
    setFee(String(savedSettings.standardShippingFee));
    setError("");
    setSuccess("");
  };

  const emailsDirty =
    alertEmails.length !== savedEmails.length ||
    alertEmails.some((email, idx) => email !== savedEmails[idx]) ||
    emailInput.trim().length > 0;

  const handleAddEmail = () => {
    setEmailInputError("");
    const candidate = emailInput.trim().toLowerCase();
    if (!candidate) {
      setEmailInputError("Please enter an email address.");
      return;
    }
    if (!EMAIL_REGEX.test(candidate)) {
      setEmailInputError("Please enter a valid email address.");
      return;
    }
    if (alertEmails.includes(candidate)) {
      setEmailInputError("This email address is already added.");
      return;
    }
    if (alertEmails.length >= MAX_ALERT_EMAILS) {
      setEmailInputError(`Maximum ${MAX_ALERT_EMAILS} emails allowed.`);
      return;
    }
    setAlertEmails((prev) => [...prev, candidate]);
    setEmailInput("");
  };

  const handleRemoveEmail = (emailToRemove: string) => {
    setEmailInputError("");
    setAlertEmails((prev) => prev.filter((e) => e !== emailToRemove));
  };

  const handleSaveOrderEmails = async (event: React.FormEvent) => {
    event.preventDefault();
    setEmailInputError("");
    setError("");
    setSuccess("");

    const listToSave = [...alertEmails];
    const pendingEmail = emailInput.trim().toLowerCase();
    if (pendingEmail) {
      if (!EMAIL_REGEX.test(pendingEmail)) {
        setEmailInputError("Please enter a valid email address before saving.");
        return;
      }
      if (!listToSave.includes(pendingEmail)) {
        if (listToSave.length >= MAX_ALERT_EMAILS) {
          setEmailInputError(`Maximum ${MAX_ALERT_EMAILS} emails allowed.`);
          return;
        }
        listToSave.push(pendingEmail);
      }
    }

    setSavingEmails(true);
    try {
      const res = await api.put("/admin/settings", {
        orderNotificationEmails: listToSave,
      });
      const returned = Array.isArray(res.data?.data?.orderNotificationEmails)
        ? res.data.data.orderNotificationEmails
        : listToSave;
      setSavedEmails(returned);
      setAlertEmails(returned);
      setEmailInput("");
      toast.success(
        returned.length > 0
          ? `New order email alerts enabled for ${returned.length} recipient${returned.length === 1 ? "" : "s"}.`
          : "New order email alerts cleared."
      );
    } catch (err: any) {
      const msg = err.response?.data?.message || "Failed to save order alert emails.";
      setEmailInputError(msg);
      toast.error(msg);
    } finally {
      setSavingEmails(false);
    }
  };

  const handleResetOrderEmails = () => {
    setAlertEmails(savedEmails);
    setEmailInput("");
    setEmailInputError("");
  };

  if (loading && !hasLoaded) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading store settings">
        <div className="border-b border-outline-variant/20 pb-5 space-y-2">
          <div className="h-8 w-56 bg-surface-container rounded" />
          <div className="h-4 w-96 max-w-full bg-surface-container-low rounded" />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
          <div className="lg:col-span-2 bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-6 space-y-4">
            <div className="h-6 w-44 bg-surface-container rounded" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="h-16 bg-surface-container-low rounded-lg" />
              <div className="h-16 bg-surface-container-low rounded-lg" />
            </div>
            <div className="h-10 w-36 bg-surface-container rounded-lg" />
          </div>
          <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-6 space-y-3">
            <div className="h-5 w-32 bg-surface-container rounded" />
            <div className="h-12 bg-surface-container-low rounded-lg" />
            <div className="h-12 bg-surface-container-low rounded-lg" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-outline-variant/20 pb-5">
        <div>
          <h1 className="font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface uppercase tracking-tight">
            Store Settings
          </h1>
          <p className="font-body-sm text-xs text-on-surface-variant mt-1">
            Manage delivery charges and the free-delivery threshold applied across the storefront.
          </p>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 text-red-600 border border-red-200 rounded-lg text-xs font-mono flex items-center justify-between gap-3">
          <div className="flex items-start gap-2">
            <span className="material-symbols-outlined text-[18px] shrink-0">error</span>
            <span>{error}</span>
          </div>
          {loadFailed && (
            <button
              type="button"
              onClick={loadSettings}
              className="px-3 py-1.5 rounded bg-red-600 text-white font-bold uppercase text-[11px] shrink-0 hover:bg-red-700 transition-colors cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {success && (
        <div className="p-4 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-mono flex items-start gap-2">
          <span className="material-symbols-outlined text-[18px] shrink-0">check_circle</span>
          <span>{success}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
        {/* Settings form */}
        <form
          onSubmit={handleSave}
          className="lg:col-span-2 bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-6 shadow-xs space-y-6"
        >
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Truck className="w-4 h-4" />
            </span>
            <div>
              <h2 className="font-headline-sm text-[16px] font-bold text-on-surface">
                Delivery &amp; Shipping
              </h2>
              <p className="font-body-sm text-[11px] text-on-surface-variant">
                Applied to every cart summary and checkout total.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="free-shipping-threshold"
                className="block font-label-caps text-[10px] font-bold uppercase tracking-wider text-on-surface-variant mb-1.5"
              >
                Free delivery minimum order value
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant text-sm">
                  <IndianRupee className="w-3.5 h-3.5" />
                </span>
                <input
                  id="free-shipping-threshold"
                  type="number"
                  min={0}
                  step="1"
                  inputMode="numeric"
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                  disabled={loading || loadFailed || saving}
                  className="w-full min-h-[42px] pl-9 pr-3 py-2 bg-surface-bright border border-outline-variant/40 rounded-lg font-mono text-sm text-on-surface focus:outline-none focus:border-primary disabled:opacity-50"
                />
              </div>
              <p className="font-body-sm text-[11px] text-on-surface-variant mt-1.5 leading-relaxed">
                Orders at or above this value get free delivery. Set to{" "}
                <span className="font-mono font-bold">0</span> to make every order free.
              </p>
            </div>

            <div>
              <label
                htmlFor="standard-shipping-fee"
                className="block font-label-caps text-[10px] font-bold uppercase tracking-wider text-on-surface-variant mb-1.5"
              >
                Standard delivery fee
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant text-sm">
                  <IndianRupee className="w-3.5 h-3.5" />
                </span>
                <input
                  id="standard-shipping-fee"
                  type="number"
                  min={0}
                  step="1"
                  inputMode="numeric"
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                  disabled={loading || loadFailed || saving}
                  className="w-full min-h-[42px] pl-9 pr-3 py-2 bg-surface-bright border border-outline-variant/40 rounded-lg font-mono text-sm text-on-surface focus:outline-none focus:border-primary disabled:opacity-50"
                />
              </div>
              <p className="font-body-sm text-[11px] text-on-surface-variant mt-1.5 leading-relaxed">
                Charged when the order value is below the free-delivery threshold. Set to{" "}
                <span className="font-mono font-bold">0</span> to never charge delivery.
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-outline-variant/30 bg-surface-container-low/50 p-3.5 sm:p-4">
            <p className="font-label-caps text-[10px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">
              Live preview
            </p>
            <p className="font-body-sm text-[13px] text-on-surface leading-relaxed">
              Orders of <span className="font-bold">{formatRupees(previewThreshold)}</span> or more
              ship <span className="text-emerald-700 font-bold">free</span>. Orders below that are
              charged <span className="font-bold">{formatRupees(previewFee)}</span> delivery.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
            <button
              type="submit"
              disabled={loading || loadFailed || saving || !formValid || !isDirty || !canManageSettings}
              className="min-h-[42px] px-5 py-2.5 bg-neutral-950 text-white rounded-lg font-mono text-[11px] uppercase font-bold tracking-wider hover:bg-neutral-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              <span
                className={`material-symbols-outlined text-[16px] ${saving ? "animate-spin" : ""}`}
              >
                {saving ? "sync" : "save"}
              </span>
              {saving ? "Saving..." : "Save Settings"}
            </button>

            <button
              type="button"
              onClick={handleReset}
              disabled={loading || saving || !isDirty}
              className="min-h-[42px] px-4 py-2.5 bg-surface-container-high border border-outline-variant/30 text-on-surface rounded-lg font-mono text-[11px] uppercase font-bold tracking-wider hover:bg-surface-container transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>

            {isDirty && formValid && (
              <span className="font-mono text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 text-center sm:ml-auto">
                Unsaved changes
              </span>
            )}
          </div>
        </form>

        {/* How it works */}
        <aside className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-6 shadow-xs h-fit space-y-4">
          <div className="flex items-center gap-2 text-on-surface">
            <Info className="w-4 h-4 text-primary" />
            <h2 className="font-headline-sm text-[15px] font-bold">How it is applied</h2>
          </div>

          <ul className="space-y-3 font-body-sm text-[12px] text-on-surface-variant leading-relaxed">
            <li className="flex gap-2">
              <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                check
              </span>
              <span>
                The cart page and checkout read the same server-side rule, so the displayed total is
                always the amount charged.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                check
              </span>
              <span>
                Coupon discounts reduce the order value before the free-delivery threshold is
                checked.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                check
              </span>
              <span>
                Existing orders keep the shipping amount they were placed with; changes only affect
                new checkouts.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                check
              </span>
              <span>
                Products marked <span className="font-mono font-bold">Free Delivery</span> ship
                free when the cart contains only free-delivery pieces. Mixed carts use the
                order-value rule above.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="material-symbols-outlined text-[16px] text-primary shrink-0">
                check
              </span>
              <span>
                Storefront copy (product pages and offer cards) updates automatically from this
                setting.
              </span>
            </li>
          </ul>

          {loading && (
            <p className="font-mono text-[10px] text-on-surface-variant animate-pulse">
              Loading current settings...
            </p>
          )}
        </aside>
      </div>

      {/* New Order Email Alerts */}
      <form
        onSubmit={handleSaveOrderEmails}
        className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-6 shadow-xs space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
              <Mail className="w-4 h-4" />
            </span>
            <div>
              <h2 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface">
                New Order Email Alerts
              </h2>
              <p className="font-body-sm text-xs text-on-surface-variant max-w-2xl leading-relaxed mt-0.5">
                Whenever a new order is confirmed, an email with complete order details (items, customer contact, shipping address, and total) will be sent to these addresses.
              </p>
            </div>
          </div>
          <span className="font-mono text-[11px] font-bold text-on-surface-variant bg-surface-container-low border border-outline-variant/30 px-2.5 py-1 rounded-full self-start tabular-nums shrink-0">
            {alertEmails.length} / {MAX_ALERT_EMAILS} emails
          </span>
        </div>

        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Mail className="w-4 h-4 text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="email"
                value={emailInput}
                onChange={(e) => {
                  setEmailInput(e.target.value);
                  if (emailInputError) setEmailInputError("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddEmail();
                  }
                }}
                placeholder="orders@virasatclub.com"
                aria-label="Add order notification email address"
                disabled={loading || loadFailed || savingEmails}
                className="w-full min-h-[42px] pl-9 pr-3 py-2 bg-surface-bright border border-outline-variant/40 rounded-lg font-mono text-xs sm:text-sm text-on-surface placeholder:text-on-surface-variant/60 focus:outline-none focus:border-primary disabled:opacity-50"
              />
            </div>
            <button
              type="button"
              onClick={handleAddEmail}
              disabled={loading || savingEmails || alertEmails.length >= MAX_ALERT_EMAILS || !canManageSettings}
              className="min-h-[42px] px-4 py-2 bg-surface-container-high border border-outline-variant/40 text-on-surface rounded-lg font-mono text-[11px] uppercase font-bold tracking-wider hover:bg-surface-container active:scale-[0.97] transition-[transform,background-color] duration-150 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Email</span>
            </button>
          </div>

          {emailInputError && (
            <p className="font-mono text-xs text-red-600">{emailInputError}</p>
          )}

          {alertEmails.length > 0 ? (
            <div className="flex flex-wrap gap-2 pt-1">
              {alertEmails.map((email) => (
                <span
                  key={email}
                  className="inline-flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant/40 font-mono text-xs text-on-surface"
                >
                  <span>{email}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveEmail(email)}
                    aria-label={`Remove ${email}`}
                    disabled={savingEmails}
                    className="w-6 h-6 rounded-md text-on-surface-variant hover:text-red-600 hover:bg-red-50 flex items-center justify-center active:scale-90 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="font-mono text-[11px] text-on-surface-variant bg-surface-container-low/60 border border-dashed border-outline-variant/40 rounded-lg px-3.5 py-2.5">
              No alert emails configured yet. Add an email address above and save to start receiving new order emails.
            </p>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1 border-t border-outline-variant/20">
          <button
            type="submit"
            disabled={loading || loadFailed || savingEmails || !emailsDirty || !canManageSettings}
            className="min-h-[42px] px-5 py-2.5 bg-neutral-950 text-white rounded-lg font-mono text-[11px] uppercase font-bold tracking-wider hover:bg-neutral-800 active:scale-[0.97] transition-[transform,background-color] duration-150 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            <span
              className={`material-symbols-outlined text-[16px] ${savingEmails ? "animate-spin" : ""}`}
            >
              {savingEmails ? "sync" : "save"}
            </span>
            <span>{savingEmails ? "Saving..." : "Save Email Alerts"}</span>
          </button>

          <button
            type="button"
            onClick={handleResetOrderEmails}
            disabled={loading || savingEmails || !emailsDirty}
            className="min-h-[42px] px-4 py-2.5 bg-surface-container-high border border-outline-variant/30 text-on-surface rounded-lg font-mono text-[11px] uppercase font-bold tracking-wider hover:bg-surface-container active:scale-[0.97] transition-[transform,background-color] duration-150 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          {emailsDirty && (
            <span className="font-mono text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 text-center sm:ml-auto">
              Unsaved email changes
            </span>
          )}
        </div>
      </form>

      {/* Push Notifications (Immediate Admin Pushes) */}
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-9 h-9 rounded-lg bg-blue-500/10 text-blue-600 flex items-center justify-center shrink-0">
                <Bell className="w-4 h-4" />
              </span>
              <h2 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface">
                Desktop Push Notifications (Immediate)
              </h2>
            </div>
            <p className="font-body-sm text-xs text-on-surface-variant max-w-2xl leading-relaxed pt-1">
              You get an instant push for every new order and status change. Once enabled, alerts reach this device even when the admin dashboard tab is closed (browser running in background). A scheduled digest endpoint exists as a dormant fallback if high-volume batching is ever needed.
            </p>
          </div>
          <button
            type="button"
            onClick={handleTogglePush}
            disabled={pushLoading || !pushSupported}
            className={`min-h-[42px] px-5 py-2.5 rounded-lg font-mono text-xs uppercase font-bold tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer shrink-0 ${
              isPushSubscribed
                ? "bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
                : "bg-surface border border-outline-variant hover:border-primary text-on-surface"
            }`}
          >
            {isPushSubscribed ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4 text-neutral-400" />}
            <span>{pushLoading ? "Updating..." : isPushSubscribed ? "Push Active (Subscribed)" : "Enable Push Notifications"}</span>
          </button>
        </div>
        <div className="text-[11px] font-mono text-on-surface-variant flex items-center gap-2 pt-2 border-t border-outline-variant/20">
          <span className={`w-2 h-2 rounded-full ${isPushSubscribed ? "bg-emerald-500" : "bg-neutral-400"} inline-block`} />
          <span>
            {isPushSubscribed
              ? "This device is registered for immediate order pushes via self-hosted VAPID push infrastructure (₹0 cost)."
              : "Click above to register this browser for immediate order pushes."}
          </span>
        </div>
      </div>

      {/* Loyalty & Influencer Rewards Settings */}
      <form
        onSubmit={handleSaveLoyaltySettings}
        className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-6 shadow-xs space-y-5"
      >
        <div className="flex items-start gap-3">
          <span className="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Award className="w-4 h-4" />
          </span>
          <div>
            <h2 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface">
              Loyalty &amp; Influencer Rewards
            </h2>
            <p className="font-body-sm text-xs text-on-surface-variant mt-0.5 leading-relaxed">
              Configure the customer loyalty earn rate (%) and default influencer coupon reward (% or fixed points).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label
              htmlFor="customer-loyalty-earn-percent"
              className="block font-label-caps text-[10px] font-bold uppercase tracking-wider text-on-surface-variant mb-1.5"
            >
              Customer Earn Rate (%)
            </label>
            <input
              id="customer-loyalty-earn-percent"
              type="number"
              min={0}
              max={100}
              step="0.5"
              value={loyaltyEarnPercent}
              onChange={(e) => setLoyaltyEarnPercent(e.target.value)}
              disabled={loading || loadFailed || savingLoyalty}
              className="w-full min-h-[42px] px-3 py-2 bg-surface-bright border border-outline-variant/40 rounded-lg font-mono text-sm text-on-surface focus:outline-none focus:border-primary disabled:opacity-50"
            />
            <p className="font-body-sm text-[11px] text-on-surface-variant mt-1">
              Customers earn this % of final paid amount as points (1 pt = ₹1).
            </p>
          </div>

          <div>
            <label
              htmlFor="default-influencer-reward-type"
              className="block font-label-caps text-[10px] font-bold uppercase tracking-wider text-on-surface-variant mb-1.5"
            >
              Default Influencer Reward Type
            </label>
            <select
              id="default-influencer-reward-type"
              value={infRewardType}
              onChange={(e) => setInfRewardType(e.target.value === "FIXED" ? "FIXED" : "PERCENTAGE")}
              disabled={loading || loadFailed || savingLoyalty}
              className="w-full min-h-[42px] px-3 py-2 bg-surface-bright border border-outline-variant/40 rounded-lg text-sm text-on-surface focus:outline-none focus:border-primary disabled:opacity-50"
            >
              <option value="PERCENTAGE">Percentage (%)</option>
              <option value="FIXED">Fixed Points (pts)</option>
            </select>
            <p className="font-body-sm text-[11px] text-on-surface-variant mt-1">
              Pre-selected when creating new influencer coupons.
            </p>
          </div>

          <div>
            <label
              htmlFor="default-influencer-reward-value"
              className="block font-label-caps text-[10px] font-bold uppercase tracking-wider text-on-surface-variant mb-1.5"
            >
              Default Influencer Value
            </label>
            <input
              id="default-influencer-reward-value"
              type="number"
              min={0}
              max={infRewardType === "PERCENTAGE" ? 100 : undefined}
              step="any"
              value={infRewardValue}
              onChange={(e) => setInfRewardValue(e.target.value)}
              disabled={loading || loadFailed || savingLoyalty}
              className="w-full min-h-[42px] px-3 py-2 bg-surface-bright border border-outline-variant/40 rounded-lg font-mono text-sm text-on-surface focus:outline-none focus:border-primary disabled:opacity-50"
            />
            <p className="font-body-sm text-[11px] text-on-surface-variant mt-1">
              {infRewardType === "PERCENTAGE" ? "% of final paid order amount" : "Fixed points per successful sale"}
            </p>
          </div>
        </div>

        <div className="pt-1">
          <button
            type="submit"
            disabled={loading || loadFailed || savingLoyalty || !canManageSettings}
            className="min-h-[42px] px-5 py-2.5 bg-neutral-950 text-white rounded-lg font-mono text-[11px] uppercase font-bold tracking-wider hover:bg-neutral-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            <span className={`material-symbols-outlined text-[16px] ${savingLoyalty ? "animate-spin" : ""}`}>
              {savingLoyalty ? "sync" : "save"}
            </span>
            {savingLoyalty ? "Saving..." : "Save Reward Settings"}
          </button>
        </div>
      </form>
    </div>
  );
}
