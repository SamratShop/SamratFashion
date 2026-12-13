"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { X, CircleAlert, CircleCheck, MessageCircle, RotateCw, Loader2, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { normalizeIndianPhone, extractApiError } from "@/lib/phone";
import { useAuthFeatures } from "@/lib/useAuthFeatures";

interface EditProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: any;
}

export function EditProfileModal({ isOpen, onClose, user }: EditProfileModalProps) {
  const { whatsappOtpEnabled } = useAuthFeatures();
  const hasRealEmail = Boolean(user?.email && !String(user.email).toLowerCase().endsWith(".local"));
  const [editName, setEditName] = useState(user?.name || "");
  const [editPhone, setEditPhone] = useState(user?.phone || "");
  const [editEmail, setEditEmail] = useState(hasRealEmail ? user?.email || "" : "");
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [editError, setEditError] = useState("");
  const [editSuccess, setEditSuccess] = useState("");
  const [requiresRecentAuth, setRequiresRecentAuth] = useState(false);

  // Phone OTP enrollment states
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [isOtpLoading, setIsOtpLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
  const isCustomer = !user?.role || user.role === "CUSTOMER";

  useEffect(() => {
    if (!isOpen) return;
    setEditName(user?.name || "");
    setEditPhone(user?.phone || "");
    setEditEmail(hasRealEmail ? user?.email || "" : "");
    setEditError("");
    setEditSuccess("");
    setRequiresRecentAuth(false);
    setOtpSent(false);
    setOtpCode("");
    // Only reset modal state when opened
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  if (!isOpen) return null;

  const canonicalEditPhone = normalizeIndianPhone(editPhone);
  const canonicalCurrentPhone = normalizeIndianPhone(user?.phone || "");
  const isCurrentPhoneVerified = Boolean(
    user?.phoneVerified && canonicalEditPhone && canonicalEditPhone === canonicalCurrentPhone
  );
  const canEnrollPhone = Boolean(
    whatsappOtpEnabled && isCustomer && canonicalEditPhone && !isCurrentPhoneVerified
  );

  const handleSendEnrollOtp = async () => {
    if (!canonicalEditPhone) {
      setEditError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (resendCooldown > 0) return;
    if (captchaRequired && !captchaToken) {
      setEditError("Please complete the CAPTCHA verification and try again.");
      return;
    }

    try {
      setIsOtpLoading(true);
      setEditError("");
      setEditSuccess("");
      setRequiresRecentAuth(false);
      await api.post("/auth/phone/enroll/send-otp", {
        phone: canonicalEditPhone,
        captchaToken: captchaToken || undefined,
      });
      setOtpSent(true);
      setResendCooldown(60);
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
    } catch (err: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      const code =
        err && typeof err === "object" && "response" in err
          ? (err.response as { data?: { code?: string } })?.data?.code
          : undefined;
      if (code === "RECENT_AUTH_REQUIRED") {
        setRequiresRecentAuth(true);
      }
      setEditError(extractApiError(err, "Failed to send WhatsApp verification OTP."));
    } finally {
      setIsOtpLoading(false);
    }
  };

  const handleVerifyEnrollOtp = async () => {
    if (!canonicalEditPhone) {
      setEditError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (!/^\d{6}$/.test(otpCode.trim())) {
      setEditError("Please enter the 6-digit OTP sent to your WhatsApp.");
      return;
    }
    if (captchaRequired && !captchaToken) {
      setEditError("Please complete the CAPTCHA verification and try again.");
      return;
    }

    try {
      setIsOtpLoading(true);
      setEditError("");
      setEditSuccess("");
      setRequiresRecentAuth(false);
      const res = await api.post("/auth/phone/enroll/verify-otp", {
        phone: canonicalEditPhone,
        otp: otpCode.trim(),
        captchaToken: captchaToken || undefined,
      });
      if (res.data?.success) {
        useAuthStore.getState().setUser({
          ...user,
          phone: canonicalEditPhone,
          phoneVerified: true,
        });
        setOtpSent(false);
        setOtpCode("");
        setEditPhone(canonicalEditPhone);
        setEditSuccess("Mobile number verified and linked to your account!");
      }
    } catch (err: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      const code =
        err && typeof err === "object" && "response" in err
          ? (err.response as { data?: { code?: string } })?.data?.code
          : undefined;
      if (code === "RECENT_AUTH_REQUIRED") {
        setRequiresRecentAuth(true);
      }
      setEditError(extractApiError(err, "Invalid or expired OTP. Please try again."));
    } finally {
      setIsOtpLoading(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editName.trim()) {
      setEditError("Name is required");
      return;
    }

    setIsSavingProfile(true);
    setEditError("");
    setEditSuccess("");

    try {
      const res = await api.patch("/auth/profile", {
        name: editName.trim(),
        phone: editPhone.trim() || undefined,
        ...(!hasRealEmail && editEmail.trim() ? { email: editEmail.trim().toLowerCase() } : {}),
      });

      if (res.data?.success && res.data?.data?.user) {
        useAuthStore.getState().setUser(res.data.data.user);
        setEditSuccess(res.data?.message || "Profile updated successfully!");
        setTimeout(() => {
          onClose();
          setEditSuccess("");
        }, 700);
      }
    } catch (err: any) {
      setEditError(
        err.response?.data?.message || "Failed to update profile. Please try again."
      );
    } finally {
      setIsSavingProfile(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-2xl w-full max-w-md p-6 sm:p-8 shadow-2xl animate-in fade-in zoom-in-95 duration-200">
        <div className="flex justify-between items-start mb-5">
          <div>
            <h2 className="text-xl font-headline-sm font-bold text-on-surface">Edit Profile Details</h2>
            <p className="text-xs text-on-surface-variant mt-1">
              Update your full name and mobile number.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-on-surface-variant hover:text-on-surface hover:bg-surface-container rounded-lg transition-colors cursor-pointer"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {editError && (
          <div role="alert" aria-live="polite" className="mb-4 p-3 rounded-lg bg-error-container/20 border border-error/30 text-error text-xs space-y-1.5">
            <div className="flex items-center gap-2">
              <CircleAlert className="w-4 h-4 shrink-0" />
              <span>{editError}</span>
            </div>
            {requiresRecentAuth && (
              <Link
                href="/login?redirect=/account"
                className="inline-block font-bold underline hover:opacity-80 pl-6"
              >
                Sign in again to continue
              </Link>
            )}
          </div>
        )}

        {editSuccess && (
          <div className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
            <CircleCheck className="w-4 h-4 shrink-0" />
            <span>{editSuccess}</span>
          </div>
        )}

        <form onSubmit={handleSaveProfile} className="space-y-4">
          <div>
            <label className="block text-xs font-sans font-bold text-on-surface-variant uppercase mb-1.5">
              Full Name <span className="text-error">*</span>
            </label>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="e.g. Rahul Sharma"
              className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface font-body-sm text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="edit-profile-phone" className="block text-xs font-sans font-bold text-on-surface-variant uppercase">
                Mobile Number
              </label>
              {whatsappOtpEnabled && isCustomer && canonicalEditPhone ? (
                isCurrentPhoneVerified ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                    <ShieldCheck className="w-3 h-3" />
                    Verified
                  </span>
                ) : (
                  <span className="inline-flex items-center text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                    Unverified
                  </span>
                )
              ) : null}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex items-center flex-1">
                <span className="absolute left-3.5 text-on-surface-variant text-sm font-sans font-medium">
                  +91
                </span>
                <input
                  id="edit-profile-phone"
                  type="tel"
                  inputMode="numeric"
                  value={editPhone.replace(/^\+91/, "").trim()}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, "").slice(0, 10);
                    setEditPhone(val ? `+91${val}` : "");
                    setOtpSent(false);
                    setOtpCode("");
                  }}
                  placeholder="9876543210"
                  maxLength={10}
                  className="w-full pl-12 pr-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface font-body-sm text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
              </div>
              {canEnrollPhone && (
                <button
                  type="button"
                  disabled={isOtpLoading || resendCooldown > 0}
                  onClick={handleSendEnrollOtp}
                  className="px-3.5 py-2.5 rounded-xl border border-primary/40 bg-primary/5 text-primary font-sans text-xs font-bold hover:bg-primary/10 active:scale-[0.97] transition-[background-color,transform] duration-150 flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {isOtpLoading && !otpSent ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <MessageCircle className="w-3.5 h-3.5" />
                  )}
                  <span className="tabular-nums">
                    {resendCooldown > 0 ? `Resend ${resendCooldown}s` : otpSent ? "Resend OTP" : "Verify via WhatsApp"}
                  </span>
                </button>
              )}
            </div>

            {canEnrollPhone && otpSent && (
              <div className="mt-3 p-3 rounded-xl bg-surface-container-low border border-outline-variant/40 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="enroll-phone-otp" className="text-xs font-semibold text-on-surface">
                    Enter 6-Digit WhatsApp OTP
                  </label>
                  <button
                    type="button"
                    disabled={isOtpLoading || resendCooldown > 0}
                    onClick={handleSendEnrollOtp}
                    className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline disabled:opacity-50"
                  >
                    <RotateCw className="w-3 h-3" />
                    <span className="tabular-nums">
                      {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend OTP"}
                    </span>
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    id="enroll-phone-otp"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="123456"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="flex-1 px-3.5 py-2 rounded-xl border border-outline-variant bg-surface text-on-surface font-mono text-sm tracking-[0.25em] tabular-nums focus:outline-none focus:border-primary"
                  />
                  <button
                    type="button"
                    disabled={isOtpLoading}
                    onClick={handleVerifyEnrollOtp}
                    className="px-4 py-2 rounded-xl bg-primary text-on-primary font-sans text-xs font-bold hover:bg-primary-fixed-variant active:scale-[0.97] transition-[background-color,transform] duration-150 cursor-pointer disabled:opacity-50"
                  >
                    {isOtpLoading ? "Verifying..." : "Verify Mobile"}
                  </button>
                </div>
              </div>
            )}

            {canEnrollPhone && (
              <div className="mt-2">
                <TurnstileWidget
                  action={otpSent ? "phone_enroll_verify_otp" : "phone_enroll_send_otp"}
                  resetKey={captchaResetKey}
                  onToken={setCaptchaToken}
                  onExpire={() => setCaptchaToken("")}
                  onError={(message) => setEditError(message)}
                />
              </div>
            )}

            <p className="text-[11px] text-on-surface-variant mt-1">
              Used for order dispatch updates and verified WhatsApp authentication.
            </p>
          </div>

          <div>
            <label className="block text-xs font-sans font-bold text-on-surface-variant uppercase mb-1.5">
              Email Address {!hasRealEmail ? <span className="text-on-surface-variant font-normal">(Optional)</span> : null}
            </label>
            <input
              type="email"
              disabled={hasRealEmail}
              value={hasRealEmail ? (user?.email || "") : editEmail}
              onChange={(e) => setEditEmail(e.target.value)}
              placeholder={hasRealEmail ? "" : "you@example.com"}
              className={
                hasRealEmail
                  ? "w-full px-4 py-2.5 rounded-xl border border-outline-variant/50 bg-surface-container-low text-on-surface-variant font-body-sm text-sm cursor-not-allowed opacity-80"
                  : "w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface font-body-sm text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
              }
            />
            <p className="text-[10px] text-on-surface-variant mt-1">
              {hasRealEmail
                ? "Email cannot be changed directly for security and order verification."
                : "Add an email to receive order invoices and recovery links. A verification code will be sent."}
            </p>
          </div>

          <div className="flex items-center justify-end gap-3 pt-3">
            <button
              type="button"
              onClick={onClose}
              disabled={isSavingProfile}
              className="px-4 py-2 border border-outline-variant text-on-surface font-sans text-xs font-bold rounded-xl hover:bg-surface-container transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSavingProfile}
              className="px-5 py-2 bg-primary text-on-primary font-sans text-xs font-bold rounded-xl hover:bg-primary-fixed-variant transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isSavingProfile ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Saving...
                </>
              ) : (
                "Save Changes"
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
