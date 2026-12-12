"use client";

import { useEffect, useState } from "react";
import { X, CircleAlert, CircleCheck } from "lucide-react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/useAuthStore";

interface EditProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: any;
}

export function EditProfileModal({ isOpen, onClose, user }: EditProfileModalProps) {
  const hasRealEmail = Boolean(user?.email && !String(user.email).toLowerCase().endsWith(".local"));
  const [editName, setEditName] = useState(user?.name || "");
  const [editPhone, setEditPhone] = useState(user?.phone || "");
  const [editEmail, setEditEmail] = useState(hasRealEmail ? user?.email || "" : "");
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [editError, setEditError] = useState("");
  const [editSuccess, setEditSuccess] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    setEditName(user?.name || "");
    setEditPhone(user?.phone || "");
    setEditEmail(hasRealEmail ? user?.email || "" : "");
    setEditError("");
    setEditSuccess("");
  }, [isOpen, user?.name, user?.phone, user?.email, hasRealEmail]);

  if (!isOpen) return null;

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
          <div className="mb-4 p-3 rounded-lg bg-error-container/20 border border-error/30 text-error text-xs flex items-center gap-2">
            <CircleAlert className="w-4 h-4 shrink-0" />
            <span>{editError}</span>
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
            <label className="block text-xs font-sans font-bold text-on-surface-variant uppercase mb-1.5">
              Mobile Number
            </label>
            <div className="relative flex items-center">
              <span className="absolute left-3.5 text-on-surface-variant text-sm font-sans font-medium">
                +91
              </span>
              <input
                type="tel"
                value={editPhone.replace(/^\+91/, "").trim()}
                onChange={(e) => {
                  const val = e.target.value.replace(/\D/g, "").slice(0, 10);
                  setEditPhone(val ? `+91${val}` : "");
                }}
                placeholder="9876543210"
                maxLength={10}
                className="w-full pl-12 pr-4 py-2.5 rounded-xl border border-outline-variant bg-surface text-on-surface font-body-sm text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
              />
            </div>
            <p className="text-[11px] text-on-surface-variant mt-1">
              Used for order dispatch SMS and courier delivery updates.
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
