"use client";

import { useAddressStore, Address } from "@/store/useAddressStore";
import { useAuthStore } from "@/store/useAuthStore";
import { SignInRequiredState } from "@/components/auth/SignInRequiredState";
import { AccountNav } from "@/components/account/AccountNav";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";
import { useEffect, useState, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { m, AnimatePresence } from "motion/react";
import {
  Plus,
  Home,
  Briefcase,
  MapPin,
  X,
  Pencil,
  Trash2,
  CheckCircle2,
  Phone,
  User,
  AlertCircle,
  Loader2,
  Check,
  ShieldAlert,
  Compass,
} from "lucide-react";
import { formatCityStatePin, cleanAddressLine, normalizeIndianPhoneInput } from "@/lib/addressFormat";
import { INDIAN_STATES_AND_UTS, normalizeIndianStateName, lookupIndianPincode } from "@/lib/indianStates";
import { sanitizeLoginRedirect } from "@/lib/authRedirect";

export function AddressBookClient() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading: authLoading } = useAuthStore();
  const {
    addresses,
    fetchAddresses,
    createAddress,
    updateAddress,
    deleteAddress,
    setDefaultAddress,
    isLoading,
  } = useAddressStore();

  // Drawer & Edit Modal State
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [editingAddress, setEditingAddress] = useState<Address | null>(null);

  // Card Action States
  const [addressToDelete, setAddressToDelete] = useState<Address | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [settingDefaultId, setSettingDefaultId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Feedback Toast State
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Form State & Validation
  const [formError, setFormError] = useState("");
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [formData, setFormData] = useState({
    fullName: "",
    phone: "",
    alternatePhone: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    postalCode: "",
    country: "India",
    landmark: "",
    addressType: "HOME" as "HOME" | "WORK" | "OTHER",
    isDefault: false,
  });

  const fullNameInputRef = useRef<HTMLInputElement>(null);
  const hasRestoredDraftRef = useRef(false);
  const hasPrefilledUserRef = useRef(false);

  useEffect(() => {
    if (editingAddress) return;
    const draft = loadFormDraft<typeof formData>("account_new_address");
    if (draft) {
      setFormData((prev) => ({ ...prev, ...draft }));
    }
    hasRestoredDraftRef.current = true;
  }, [editingAddress]);

  useEffect(() => {
    if (editingAddress || !user || hasPrefilledUserRef.current) return;
    hasPrefilledUserRef.current = true;
    const defaultName = user.name?.trim() || "";
    const defaultPhone = normalizeIndianPhoneInput(user.phone);
    if (!defaultName && !defaultPhone) return;
    setFormData((prev) => ({
      ...prev,
      fullName: prev.fullName || defaultName,
      phone: prev.phone || defaultPhone,
    }));
  }, [user, editingAddress]);

  useEffect(() => {
    if (!hasRestoredDraftRef.current || editingAddress) return;
    saveFormDraft("account_new_address", formData);
  }, [formData, editingAddress]);

  // Initial Fetch
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      fetchAddresses();
    }
  }, [authLoading, isAuthenticated, fetchAddresses]);

  // Toast Auto-Dismiss
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 4500);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  const handleCloseDrawer = useCallback(() => {
    setIsDrawerOpen(false);
    setEditingAddress(null);
    setFormError("");
    setValidationErrors({});
  }, []);

  // Lock Body Scroll & Keyboard Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (addressToDelete) {
          setAddressToDelete(null);
        } else if (isDrawerOpen) {
          handleCloseDrawer();
        }
      }
    };

    if (isDrawerOpen || addressToDelete) {
      document.body.style.overflow = "hidden";
      window.addEventListener("keydown", handleKeyDown);
    } else {
      document.body.style.overflow = "";
    }

    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isDrawerOpen, addressToDelete, handleCloseDrawer]);

  // Focus on first input when drawer opens
  useEffect(() => {
    if (isDrawerOpen) {
      const timeout = setTimeout(() => {
        fullNameInputRef.current?.focus();
      }, 100);
      return () => clearTimeout(timeout);
    }
  }, [isDrawerOpen]);

  const showToast = useCallback((type: "success" | "error", message: string) => {
    setToast({ type, message });
  }, []);

  const handleOpenDrawer = (address?: Address) => {
    setFormError("");
    setValidationErrors({});
    if (address) {
      setEditingAddress(address);
      setFormData({
        fullName: address.fullName,
        phone: address.phone,
        alternatePhone: address.alternatePhone || "",
        addressLine1: address.addressLine1,
        addressLine2: address.addressLine2 || "",
        city: address.city,
        state: normalizeIndianStateName(address.state) || address.state,
        postalCode: address.postalCode,
        country: address.country || "India",
        landmark: address.landmark || "",
        addressType: address.addressType,
        isDefault: address.isDefault,
      });
    } else {
      setEditingAddress(null);
      setFormData({
        fullName: user?.name?.trim() || "",
        phone: normalizeIndianPhoneInput(user?.phone),
        alternatePhone: "",
        addressLine1: "",
        addressLine2: "",
        city: "",
        state: "",
        postalCode: "",
        country: "India",
        landmark: "",
        addressType: "HOME",
        isDefault: addresses.length === 0,
      });
    }
    setIsDrawerOpen(true);
  };

  // Validation Check
  const validateForm = () => {
    const errors: Record<string, string> = {};

    if (!formData.fullName.trim()) {
      errors.fullName = "Full name is required";
    } else if (formData.fullName.trim().length < 2) {
      errors.fullName = "Name must be at least 2 characters";
    }

    const cleanPhone = formData.phone.trim().replace(/\D/g, "");
    if (!cleanPhone) {
      errors.phone = "Mobile number is required";
    } else if (cleanPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
      errors.phone = "Enter a valid 10-digit Indian mobile number";
    }

    const cleanAltPhone = formData.alternatePhone ? formData.alternatePhone.trim().replace(/\D/g, "") : "";
    if (cleanAltPhone) {
      if (cleanAltPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanAltPhone)) {
        errors.alternatePhone = "Enter a valid 10-digit Indian mobile number";
      } else if (cleanAltPhone === cleanPhone) {
        errors.alternatePhone = "Alternate number must be different from primary mobile";
      }
    }

    const cleanPin = formData.postalCode.trim().replace(/\D/g, "");
    if (!cleanPin) {
      errors.postalCode = "PIN code is required";
    } else if (cleanPin.length !== 6) {
      errors.postalCode = "PIN code must be exactly 6 digits";
    }

    if (!formData.addressLine1.trim()) {
      errors.addressLine1 = "Building, house number or flat is required";
    }

    if (!formData.city.trim()) {
      errors.city = "City is required";
    }

    if (!formData.state.trim()) {
      errors.state = "State is required";
    }

    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");

    if (!validateForm()) {
      setFormError("Please correct the errors in the form before saving.");
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        fullName: formData.fullName.trim(),
        phone: formData.phone.trim().replace(/\D/g, ""),
        alternatePhone: formData.alternatePhone.trim().replace(/\D/g, "") || undefined,
        addressLine1: formData.addressLine1.trim(),
        addressLine2: formData.addressLine2.trim() || undefined,
        city: formData.city.trim(),
        state: formData.state.trim(),
        postalCode: formData.postalCode.trim().replace(/\D/g, ""),
        country: "India",
        landmark: formData.landmark.trim() || undefined,
        addressType: formData.addressType,
        isDefault: formData.isDefault,
      };

      if (editingAddress) {
        await updateAddress(editingAddress._id, payload);
        showToast("success", "Address details updated successfully.");
      } else {
        await createAddress(payload);
        clearFormDraft("account_new_address");
        showToast("success", "New delivery address added to your account.");
      }
      handleCloseDrawer();
      const redirectUrl =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("redirect")
          : null;
      if (redirectUrl) {
        setTimeout(() => {
          router.push(sanitizeLoginRedirect(redirectUrl));
        }, 400);
      }
    } catch (err: unknown) {
      const e = err as { response?: { data?: { message?: string } } };
      setFormError(
        e.response?.data?.message ||
          "Failed to save address. Please verify required fields and try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!addressToDelete) return;
    const targetId = addressToDelete._id;
    const targetName = addressToDelete.fullName;
    setDeletingId(targetId);
    try {
      await deleteAddress(targetId);
      showToast("success", `Address for ${targetName} deleted.`);
      setAddressToDelete(null);
    } catch (err: unknown) {
      const e = err as { response?: { data?: { message?: string } } };
      showToast(
        "error",
        e.response?.data?.message || "Failed to delete address. Please try again."
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleSetDefault = async (address: Address) => {
    setSettingDefaultId(address._id);
    try {
      await setDefaultAddress(address._id);
      showToast("success", `Set as default delivery address.`);
    } catch (err: unknown) {
      const e = err as { response?: { data?: { message?: string } } };
      showToast(
        "error",
        e.response?.data?.message || "Failed to set default address."
      );
    } finally {
      setSettingDefaultId(null);
    }
  };

  if (authLoading) {
    return (
      <div className="w-full max-w-5xl mx-auto flex flex-col pb-8 sm:pb-12 lg:pb-8 animate-pulse min-h-[629px] sm:min-h-[620px]">
        <AccountNav key="account-nav" currentTab="addresses" />
        <div key="addresses-header" className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-8 pb-6 border-b border-outline-variant/40">
          <div>
            <div className="flex items-center gap-3 mb-1.5 min-h-[36px]">
              <h1 className="font-headline-lg text-2xl sm:text-3xl lg:text-4xl font-bold text-on-surface uppercase tracking-tight">
                SAVED ADDRESSES
              </h1>
              <span className="inline-flex items-center min-h-[22px]">
                <div className="h-5 w-[73px] bg-surface-container rounded-md" />
              </span>
            </div>
            <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl leading-relaxed">
              Manage your delivery destinations and set your default shipping address for faster checkout.
            </p>
          </div>
          <div className="h-[44px] w-full sm:w-[172px] bg-surface-container rounded-lg shrink-0" />
        </div>
        <div key="addresses-grid" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6">
          <div className="rounded-2xl p-5 sm:p-6 flex flex-col justify-between min-h-[330px] sm:min-h-[362px] bg-surface-container-lowest border-2 border-outline-variant/40">
            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <div className="h-5 w-16 bg-surface-container-high rounded-md" />
                <div className="h-4 w-14 bg-surface-container-high rounded" />
              </div>
              <div className="h-6 w-3/4 bg-surface-container-high rounded mt-2" />
              <div className="h-4 w-full bg-surface-container-low rounded" />
              <div className="h-4 w-2/3 bg-surface-container-low rounded" />
              <div className="h-4 w-1/2 bg-surface-container-low rounded" />
              <div className="pt-2 flex gap-2">
                <div className="h-6 w-28 bg-surface-container-low rounded-md" />
              </div>
            </div>
            <div className="pt-4 border-t border-outline-variant/20 flex justify-between items-center">
              <div className="h-8 w-20 bg-surface-container-high rounded-lg" />
              <div className="h-8 w-24 bg-surface-container-low rounded-lg" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <SignInRequiredState context="addresses" redirectPath="/account/addresses" />;
  }

  return (
    <>
      {/* Toast Feedback Notification */}
      <AnimatePresence>
        {toast && (
          <m.div
            initial={{ opacity: 0, y: -16, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.98 }}
            transition={{ duration: 0.2 }}
            className="fixed top-20 right-4 sm:right-8 z-[130] max-w-md w-[calc(100%-2rem)]"
          >
            <div
              className={`p-4 rounded-xl shadow-lg border backdrop-blur-md flex items-start gap-3 ${
                toast.type === "success"
                  ? "bg-on-surface text-white border-on-secondary-fixed-variant"
                  : "bg-red-950 text-red-50 border-red-800"
              }`}
            >
              {toast.type === "success" ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1 min-w-0">
                <p className="font-sans text-xs uppercase tracking-wider font-bold mb-0.5">
                  {toast.type === "success" ? "System Notification" : "Action Error"}
                </p>
                <p className="font-body-md text-xs sm:text-sm leading-snug">
                  {toast.message}
                </p>
              </div>
              <button
                onClick={() => setToast(null)}
                className="text-secondary-fixed-dim hover:text-white p-1 rounded transition-colors"
                aria-label="Dismiss notification"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </m.div>
        )}
      </AnimatePresence>

      <div className="w-full max-w-5xl mx-auto flex flex-col pb-8 sm:pb-12 lg:pb-8 min-h-[629px] sm:min-h-[620px]">
        {/* Account Navigation & Breadcrumbs */}
        <AccountNav key="account-nav" currentTab="addresses" activeCount={addresses.length} />

        {/* Header Section */}
        <div key="addresses-header" className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 mb-8 pb-6 border-b border-outline-variant/40">
        <div>
          <div className="flex items-center gap-3 mb-1.5 min-h-[36px]">
            <h1 className="font-headline-lg text-2xl sm:text-3xl lg:text-4xl font-bold text-on-surface uppercase tracking-tight">
              SAVED ADDRESSES
            </h1>
            <span className="inline-flex items-center min-h-[22px]">
              {isLoading ? (
                <span className="h-5 w-[73px] bg-surface-container rounded-md inline-block animate-pulse" />
              ) : addresses.length > 0 ? (
                <span className="bg-surface-container-high text-on-surface font-sans text-xs font-bold uppercase px-2.5 py-0.5 rounded-md tabular-nums min-w-[73px] text-center inline-flex items-center justify-center">
                  {addresses.length} {addresses.length === 1 ? "Address" : "Addresses"}
                </span>
              ) : null}
            </span>
          </div>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-xl leading-relaxed">
            Manage your delivery destinations and set your default shipping address for faster checkout.
          </p>
        </div>

        <button
          onClick={() => handleOpenDrawer()}
          className="bg-brand text-white hover:bg-brand-hover font-sans text-xs uppercase tracking-wider font-bold py-3 px-5 rounded-lg transition-colors flex items-center justify-center gap-2 w-full sm:w-[172px] shadow-sm active:scale-[0.99] min-h-[44px] shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Add New Address</span>
        </button>
      </div>

      {/* Main Content: Loading, Empty, or Address Grid */}
      {isLoading && addresses.length === 0 ? (
        /* Skeleton Loading Cards */
        <div key="addresses-grid" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6 animate-pulse">
          <div className="rounded-2xl p-5 sm:p-6 flex flex-col justify-between min-h-[330px] sm:min-h-[362px] bg-surface-container-lowest border-2 border-outline-variant/40">
            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <div className="h-5 w-16 bg-surface-container-high rounded-md" />
                <div className="h-4 w-14 bg-surface-container-high rounded" />
              </div>
              <div className="h-6 w-3/4 bg-surface-container-high rounded mt-2" />
              <div className="h-4 w-full bg-surface-container-low rounded" />
              <div className="h-4 w-2/3 bg-surface-container-low rounded" />
              <div className="h-4 w-1/2 bg-surface-container-low rounded" />
              <div className="pt-2 flex gap-2">
                <div className="h-6 w-28 bg-surface-container-low rounded-md" />
              </div>
            </div>
            <div className="pt-4 border-t border-outline-variant/20 flex justify-between items-center">
              <div className="h-8 w-20 bg-surface-container-high rounded-lg" />
              <div className="h-8 w-24 bg-surface-container-low rounded-lg" />
            </div>
          </div>
        </div>
      ) : addresses.length === 0 ? (
        /* Empty State */
        <div className="text-center py-16 px-6 bg-surface-container-lowest border border-outline-variant/40 rounded-2xl max-w-xl mx-auto shadow-sm min-h-[260px] flex flex-col items-center justify-center">
          <div className="w-16 h-16 rounded-2xl bg-surface-container-low text-on-surface flex items-center justify-center mx-auto mb-5 border border-outline-variant/40">
            <Compass className="w-8 h-8 text-on-surface-variant stroke-[1.5]" />
          </div>
          <h2 className="font-headline-sm text-xl font-bold text-on-surface uppercase tracking-tight mb-2">
            No Addresses Saved Yet
          </h2>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant mb-6 max-w-sm mx-auto leading-relaxed">
            Add your delivery address for fast 1-click express checkout on Virasat Club.
          </p>
          <button
            onClick={() => handleOpenDrawer()}
            className="inline-flex items-center gap-2 px-6 py-3 bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold rounded-lg hover:bg-brand-hover transition-all shadow-sm active:scale-98 min-h-[44px]"
          >
            <Plus className="w-4 h-4" />
            <span>Add Your First Address</span>
          </button>
        </div>
      ) : (
        /* Address Cards Grid */
        <div key="addresses-grid" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6">
          {addresses.map((address) => {
            const isDefault = address.isDefault;
            const isDeleting = deletingId === address._id;
            const isSettingDefault = settingDefaultId === address._id;

            return (
              <div
                key={address._id}
                className={`rounded-2xl p-5 sm:p-6 relative flex flex-col justify-between transition-all duration-200 streetwear-card min-h-[330px] sm:min-h-[362px] ${
                  isDefault
                    ? "bg-surface-container-lowest border-2 border-on-surface shadow-sm"
                    : "bg-surface-container-lowest border border-outline-variant/60 hover:border-tertiary hover:shadow-sm"
                }`}
              >
                <div>
                  {/* Card Header: Type Badge & Default Badge */}
                  <div className="flex justify-between items-center gap-2 mb-4">
                    <span className="bg-surface-container-high text-on-surface font-sans text-xs font-bold uppercase px-2.5 py-1 rounded-md flex items-center gap-1.5 tracking-wider">
                      {address.addressType === "HOME" ? (
                        <Home className="w-3.5 h-3.5" />
                      ) : address.addressType === "WORK" ? (
                        <Briefcase className="w-3.5 h-3.5" />
                      ) : (
                        <MapPin className="w-3.5 h-3.5" />
                      )}
                      <span>{address.addressType}</span>
                    </span>

                    {isDefault ? (
                      <span className="bg-secondary text-white font-sans text-xs uppercase px-2.5 py-1 rounded-md font-bold tracking-wider flex items-center gap-1 shadow-xs">
                        <Check className="w-3 h-3 text-emerald-400 stroke-[3]" />
                        <span>DEFAULT</span>
                      </span>
                    ) : (
                      <span className="text-xs font-sans text-outline font-medium">
                        SECONDARY
                      </span>
                    )}
                  </div>

                  {/* Recipient Details */}
                  <div className="mb-3">
                    <h2 className="font-headline-sm text-lg font-bold text-on-surface tracking-tight mb-1">
                      {address.fullName}
                    </h2>
                    <div className="font-body-md text-xs sm:text-sm text-on-surface leading-relaxed space-y-1">
                      <p className="font-medium text-on-surface">
                        {cleanAddressLine(address.addressLine1)}
                      </p>
                      {address.addressLine2 && (
                        <p className="text-on-surface-variant">
                          {cleanAddressLine(address.addressLine2)}
                        </p>
                      )}
                      {address.landmark && (
                        <p className="text-xs text-on-surface-variant flex items-center gap-1 pt-0.5">
                          <MapPin className="w-3 h-3 text-outline shrink-0" />
                          <span>
                            {address.landmark.toLowerCase().startsWith("near")
                              ? cleanAddressLine(address.landmark)
                              : `Near ${cleanAddressLine(address.landmark)}`}
                          </span>
                        </p>
                      )}
                      <p className="text-on-surface font-medium pt-1">
                        {formatCityStatePin(address)}
                      </p>
                    </div>
                  </div>

                  {/* Contact Number */}
                  <div className="pt-2 flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-sans text-on-surface-variant bg-surface-container-low px-2.5 py-1 rounded-md border border-outline-variant/30">
                      <Phone className="w-3 h-3 text-outline" />
                      <span>+91 {address.phone}</span>
                    </span>
                    {address.alternatePhone && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-sans text-on-surface-variant bg-surface-container-low px-2.5 py-1 rounded-md border border-outline-variant/30">
                        <span className="text-[10px] uppercase font-bold text-outline">Alt:</span>
                        <span>+91 {address.alternatePhone}</span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Card Actions Footer */}
                <div className="mt-6 pt-4 border-t border-outline-variant/30 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleOpenDrawer(address)}
                      className="px-3 py-1.5 rounded-lg border border-outline-variant/60 hover:bg-on-surface hover:text-white hover:border-on-surface text-xs font-sans font-bold uppercase text-on-surface transition-all flex items-center gap-1.5 min-h-[36px]"
                      aria-label={`Edit address for ${address.fullName}`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>

                    <button
                      onClick={() => setAddressToDelete(address)}
                      disabled={isDeleting}
                      className="px-3 py-1.5 rounded-lg border border-outline-variant/60 hover:bg-red-50 hover:border-red-200 hover:text-red-600 text-xs font-sans font-bold uppercase text-on-surface-variant transition-all flex items-center gap-1.5 min-h-[36px] disabled:opacity-50"
                      aria-label={`Delete address for ${address.fullName}`}
                    >
                      {isDeleting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      <span>Delete</span>
                    </button>
                  </div>

                  {!isDefault ? (
                    <button
                      onClick={() => handleSetDefault(address)}
                      disabled={isSettingDefault}
                      className="text-xs font-sans font-bold text-on-surface-variant hover:text-on-surface uppercase tracking-wider transition-colors py-1 px-2 rounded hover:bg-surface-container-low flex items-center gap-1 min-h-[36px] disabled:opacity-50"
                    >
                      {isSettingDefault ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Setting...</span>
                        </>
                      ) : (
                        <span>Set as Default</span>
                      )}
                    </button>
                  ) : (
                    <span className="text-xs font-sans font-bold text-emerald-700 flex items-center gap-1 py-1">
                      <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>Active Default</span>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Slide-over Drawer Modal (Add / Edit) */}
      <AnimatePresence>
        {isDrawerOpen && (
          <div className="fixed inset-0 z-[120] overflow-hidden flex justify-end">
            {/* Backdrop */}
            <m.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-xs"
              onClick={handleCloseDrawer}
              aria-hidden="true"
            />

            {/* Slide-over Panel */}
            <m.div
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", damping: 28, stiffness: 280 }}
              className="relative w-full sm:max-w-md md:max-w-lg bg-surface-container-lowest shadow-2xl flex flex-col h-[100dvh] max-h-[100dvh] z-10 overflow-hidden"
              role="dialog"
              aria-modal="true"
              aria-labelledby="drawer-title"
            >
              {/* Drawer Header */}
              <div className="px-5 sm:px-6 py-4.5 sm:py-5 border-b border-outline-variant/30 flex justify-between items-center bg-surface-container-lowest shrink-0 pt-safe">
                <div>
                  <h2
                    id="drawer-title"
                    className="font-headline-lg text-lg sm:text-xl font-bold text-on-surface tracking-tight uppercase"
                  >
                    {editingAddress ? "EDIT ADDRESS" : "ADD NEW ADDRESS"}
                  </h2>
                  <p className="font-body-md text-xs text-on-surface-variant">
                    {editingAddress
                      ? "Update shipping destination and contact details."
                      : "Enter delivery destination details for faster checkout."}
                  </p>
                </div>
                <button
                  onClick={handleCloseDrawer}
                  className="text-on-surface-variant hover:text-on-surface p-2 rounded-lg hover:bg-surface-container-low transition-colors touch-target-base flex items-center justify-center min-w-[40px] min-h-[40px]"
                  aria-label="Close address drawer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Drawer Scrollable Form Body */}
              <div className="px-5 sm:px-6 py-5 overflow-y-auto flex-grow bg-surface-container-lowest space-y-5 overscroll-contain">
                <form id="address-form" onSubmit={handleSubmit} className="space-y-5">
                  {/* Top Level Error Alert */}
                  {formError && (
                    <div className="p-3.5 rounded-xl bg-red-50 text-red-700 text-xs font-sans font-bold border border-red-200 flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{formError}</span>
                    </div>
                  )}

                  {/* 1. Address Type Selector */}
                  <div>
                    <label className="block font-sans text-xs text-on-surface-variant uppercase tracking-wider font-bold mb-2">
                      Address Type
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {(["HOME", "WORK", "OTHER"] as const).map((type) => {
                        const isSelected = formData.addressType === type;
                        return (
                          <button
                            key={type}
                            type="button"
                            onClick={() =>
                              setFormData({ ...formData, addressType: type })
                            }
                            className={`py-2.5 px-3 rounded-lg border font-sans text-xs font-bold uppercase transition-all flex items-center justify-center gap-1.5 min-h-[42px] ${
                              isSelected
                                ? "bg-on-surface border-on-surface text-white shadow-xs"
                                : "bg-surface-container-low border-outline-variant/60 text-neutral-700 hover:border-neutral-400"
                            }`}
                          >
                            {type === "HOME" ? (
                              <Home className="w-3.5 h-3.5" />
                            ) : type === "WORK" ? (
                              <Briefcase className="w-3.5 h-3.5" />
                            ) : (
                              <MapPin className="w-3.5 h-3.5" />
                            )}
                            <span>{type}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 2. Recipient Name */}
                  <div>
                    <label
                      htmlFor="addr-fullname"
                      className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                    >
                      Full Name *
                    </label>
                    <div className="relative">
                      <input
                        id="addr-fullname"
                        ref={fullNameInputRef}
                        required
                        value={formData.fullName}
                        onChange={(e) => {
                          setFormData({ ...formData, fullName: e.target.value });
                          if (validationErrors.fullName) {
                            setValidationErrors({ ...validationErrors, fullName: "" });
                          }
                        }}
                        className={`w-full bg-surface-container-low border rounded-lg pl-9.5 pr-3.5 py-2.5 text-base sm:text-sm text-on-surface focus:outline-none transition-colors ${
                          validationErrors.fullName
                            ? "border-red-500 focus:border-red-600 ring-1 ring-red-500/20"
                            : "border-outline-variant/60 focus:border-on-surface focus:bg-surface-container-lowest"
                        }`}
                        placeholder="e.g. Kabir Sharma"
                        type="text"
                      />
                      <User className="w-4 h-4 text-on-surface-variant absolute left-3 top-3 pointer-events-none" />
                    </div>
                    {validationErrors.fullName && (
                      <p className="mt-1 text-xs text-red-600 font-sans">
                        {validationErrors.fullName}
                      </p>
                    )}
                  </div>

                  {/* 3. Mobile Number */}
                  <div>
                    <label
                      htmlFor="addr-phone"
                      className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                    >
                      Mobile Number (10 Digits) *
                    </label>
                    <div className="flex">
                      <span className="inline-flex items-center px-3 rounded-l-lg border border-r-0 border-outline-variant/60 bg-surface-container-high text-neutral-700 font-sans text-xs font-bold select-none">
                        +91
                      </span>
                      <input
                        id="addr-phone"
                        required
                        inputMode="numeric"
                        maxLength={10}
                        value={formData.phone}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, "");
                          setFormData({ ...formData, phone: val });
                          if (validationErrors.phone) {
                            setValidationErrors({ ...validationErrors, phone: "" });
                          }
                        }}
                        className={`w-full bg-surface-container-low border rounded-r-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface font-sans focus:outline-none transition-colors ${
                          validationErrors.phone
                            ? "border-red-500 focus:border-red-600 ring-1 ring-red-500/20"
                            : "border-outline-variant/60 focus:border-on-surface focus:bg-surface-container-lowest"
                        }`}
                        placeholder="9876543210"
                        type="tel"
                      />
                    </div>
                    {validationErrors.phone ? (
                      <p className="mt-1 text-xs text-red-600 font-sans">
                        {validationErrors.phone}
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-on-surface-variant font-body-sm">
                        Used for dispatch alerts and courier delivery OTP verification.
                      </p>
                    )}
                  </div>
                  {/* 3b. Alternate Mobile Number (Optional) */}
                  <div>
                    <label
                      htmlFor="addr-alt-phone"
                      className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                    >
                      Alternate Mobile Number (Optional)
                    </label>
                    <div className="flex">
                      <span className="inline-flex items-center px-3 rounded-l-lg border border-r-0 border-outline-variant/60 bg-surface-container-high text-neutral-700 font-sans text-xs font-bold select-none">
                        +91
                      </span>
                      <input
                        id="addr-alt-phone"
                        inputMode="numeric"
                        maxLength={10}
                        value={formData.alternatePhone}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, "");
                          setFormData({ ...formData, alternatePhone: val });
                          if (validationErrors.alternatePhone) {
                            setValidationErrors({ ...validationErrors, alternatePhone: "" });
                          }
                        }}
                        className={`w-full bg-surface-container-low border rounded-r-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface font-sans focus:outline-none transition-colors ${
                          validationErrors.alternatePhone
                            ? "border-red-500 focus:border-red-600 ring-1 ring-red-500/20"
                            : "border-outline-variant/60 focus:border-on-surface focus:bg-surface-container-lowest"
                        }`}
                        placeholder="Optional second number"
                        type="tel"
                      />
                    </div>
                    {validationErrors.alternatePhone ? (
                      <p className="mt-1 text-xs text-red-600 font-sans">
                        {validationErrors.alternatePhone}
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-on-surface-variant font-body-sm">
                        Used by courier partners if primary mobile is unreachable at delivery.
                      </p>
                    )}
                  </div>


                  {/* 4. PIN Code & City Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    <div>
                      <label
                        htmlFor="addr-pincode"
                        className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                      >
                        PIN Code *
                      </label>
                      <input
                        id="addr-pincode"
                        required
                        inputMode="numeric"
                        maxLength={6}
                        value={formData.postalCode}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, "");
                          setFormData((prev) => ({ ...prev, postalCode: val }));
                          if (validationErrors.postalCode) {
                            setValidationErrors({
                              ...validationErrors,
                              postalCode: "",
                            });
                          }
                          if (val.length === 6) {
                            void lookupIndianPincode(val).then((detected) => {
                              if (!detected) return;
                              setFormData((prev) => {
                                if (prev.postalCode !== val) return prev;
                                return {
                                  ...prev,
                                  state: detected.state || prev.state,
                                  city: prev.city.trim() ? prev.city : detected.city || prev.city,
                                };
                              });
                              if (detected.state && validationErrors.state) {
                                setValidationErrors((prev) => ({ ...prev, state: "" }));
                              }
                            });
                          }
                        }}
                        className={`w-full bg-surface-container-low border rounded-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface font-sans focus:outline-none transition-colors ${
                          validationErrors.postalCode
                            ? "border-red-500 focus:border-red-600 ring-1 ring-red-500/20"
                            : "border-outline-variant/60 focus:border-on-surface focus:bg-surface-container-lowest"
                        }`}
                        placeholder="6-digit PIN"
                        type="text"
                      />
                      {validationErrors.postalCode && (
                        <p className="mt-1 text-xs text-red-600 font-sans">
                          {validationErrors.postalCode}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="addr-city"
                        className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                      >
                        City *
                      </label>
                      <input
                        id="addr-city"
                        required
                        value={formData.city}
                        onChange={(e) => {
                          setFormData({ ...formData, city: e.target.value });
                          if (validationErrors.city) {
                            setValidationErrors({ ...validationErrors, city: "" });
                          }
                        }}
                        className={`w-full bg-surface-container-low border rounded-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface focus:outline-none transition-colors ${
                          validationErrors.city
                            ? "border-red-500 focus:border-red-600 ring-1 ring-red-500/20"
                            : "border-outline-variant/60 focus:border-on-surface focus:bg-surface-container-lowest"
                        }`}
                        placeholder="City / District"
                        type="text"
                      />
                      {validationErrors.city && (
                        <p className="mt-1 text-xs text-red-600 font-sans">
                          {validationErrors.city}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* 5. Address Line 1 */}
                  <div>
                    <label
                      htmlFor="addr-line1"
                      className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                    >
                      Flat / House No. / Building / Floor *
                    </label>
                    <input
                      id="addr-line1"
                      required
                      value={formData.addressLine1}
                      onChange={(e) => {
                        setFormData({ ...formData, addressLine1: e.target.value });
                        if (validationErrors.addressLine1) {
                          setValidationErrors({
                            ...validationErrors,
                            addressLine1: "",
                          });
                        }
                      }}
                      className={`w-full bg-surface-container-low border rounded-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface focus:outline-none transition-colors ${
                        validationErrors.addressLine1
                          ? "border-red-500 focus:border-red-600 ring-1 ring-red-500/20"
                          : "border-outline-variant/60 focus:border-on-surface focus:bg-surface-container-lowest"
                      }`}
                      placeholder="e.g. Flat 402, Royal Residency, Tower B"
                      type="text"
                    />
                    {validationErrors.addressLine1 && (
                      <p className="mt-1 text-xs text-red-600 font-sans">
                        {validationErrors.addressLine1}
                      </p>
                    )}
                  </div>

                  {/* 6. Address Line 2 */}
                  <div>
                    <label
                      htmlFor="addr-line2"
                      className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                    >
                      Street / Locality / Sector (Optional)
                    </label>
                    <input
                      id="addr-line2"
                      value={formData.addressLine2}
                      onChange={(e) =>
                        setFormData({ ...formData, addressLine2: e.target.value })
                      }
                      className="w-full bg-surface-container-low border border-outline-variant/60 rounded-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface focus:outline-none focus:border-on-surface focus:bg-surface-container-lowest transition-colors"
                      placeholder="e.g. Barakhamba Road, Connaught Place"
                      type="text"
                    />
                  </div>

                  {/* 7. Landmark & State */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    <div>
                      <label
                        htmlFor="addr-landmark"
                        className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                      >
                        Landmark (Optional)
                      </label>
                      <input
                        id="addr-landmark"
                        value={formData.landmark}
                        onChange={(e) =>
                          setFormData({ ...formData, landmark: e.target.value })
                        }
                        className="w-full bg-surface-container-low border border-outline-variant/60 rounded-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface focus:outline-none focus:border-on-surface focus:bg-surface-container-lowest transition-colors"
                        placeholder="e.g. Near Metro Gate 3"
                        type="text"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="addr-state"
                        className="block font-sans text-xs text-neutral-600 uppercase tracking-wider font-bold mb-1.5"
                      >
                        State *
                      </label>
                      <select
                        id="addr-state"
                        required
                        value={formData.state}
                        onChange={(e) => {
                          setFormData({ ...formData, state: e.target.value });
                          if (validationErrors.state) {
                            setValidationErrors({
                              ...validationErrors,
                              state: "",
                            });
                          }
                        }}
                        className={`w-full bg-surface-container-low border rounded-lg px-3.5 py-2.5 text-base sm:text-sm text-on-surface focus:outline-none transition-colors ${
                          validationErrors.state
                            ? "border-red-500 focus:border-red-600 ring-1 ring-red-500/20"
                            : "border-outline-variant/60 focus:border-on-surface focus:bg-surface-container-lowest"
                        }`}
                      >
                        <option value="">Select State / UT</option>
                        {INDIAN_STATES_AND_UTS.map((stateName) => (
                          <option key={stateName} value={stateName}>
                            {stateName}
                          </option>
                        ))}
                      </select>
                      {validationErrors.state && (
                        <p className="mt-1 text-xs text-red-600 font-sans">
                          {validationErrors.state}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* 8. Make Default Checkbox Card */}
                  <div className="pt-2">
                    <label className="flex items-start gap-3 p-3.5 rounded-xl border border-outline-variant/50 hover:border-neutral-400 bg-surface-container-low/60 cursor-pointer transition-all">
                      <input
                        type="checkbox"
                        checked={formData.isDefault}
                        onChange={(e) =>
                          setFormData({ ...formData, isDefault: e.target.checked })
                        }
                        className="w-4 h-4 rounded border-outline-variant text-on-surface focus:ring-on-surface mt-0.5 cursor-pointer"
                      />
                      <div className="select-none">
                        <span className="font-sans text-xs font-bold text-on-surface block uppercase tracking-wider">
                          Set as default delivery address
                        </span>
                        <span className="font-body-md text-xs text-on-surface-variant block mt-0.5 leading-snug">
                          Orders and checkout will automatically pre-select this address.
                        </span>
                      </div>
                    </label>
                  </div>
                </form>
              </div>

              {/* Drawer Sticky Footer */}
              <div className="p-4 sm:p-5 border-t border-outline-variant/30 bg-surface-container-lowest shrink-0 flex gap-3 pb-safe">
                <button
                  onClick={handleCloseDrawer}
                  type="button"
                  className="flex-1 py-3 px-4 rounded-lg border border-outline-variant/60 text-on-surface font-sans text-xs uppercase tracking-wider font-bold hover:bg-surface-container-low transition-colors min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  form="address-form"
                  type="submit"
                  disabled={isSubmitting}
                  className="flex-1 py-3 px-4 rounded-lg bg-brand text-white font-sans text-xs uppercase tracking-wider font-bold hover:bg-brand-hover transition-all disabled:opacity-50 min-h-[44px] flex items-center justify-center gap-2 shadow-sm"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>{editingAddress ? "Update Address" : "Save Address"}</span>
                  )}
                </button>
              </div>
            </m.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {addressToDelete && (
          <div className="fixed inset-0 z-[140] overflow-y-auto flex items-center justify-center p-4">
            {/* Modal Backdrop */}
            <m.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-xs"
              onClick={() => setAddressToDelete(null)}
              aria-hidden="true"
            />

            {/* Modal Box */}
            <m.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.15 }}
              className="relative w-full max-w-md bg-surface-container-lowest rounded-2xl border border-outline-variant/40 shadow-2xl p-6 z-10"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="delete-dialog-title"
              aria-describedby="delete-dialog-desc"
            >
              <div className="w-12 h-12 rounded-xl bg-red-100 text-red-600 flex items-center justify-center mb-4">
                <ShieldAlert className="w-6 h-6 stroke-[1.75]" />
              </div>

              <h3
                id="delete-dialog-title"
                className="font-headline-sm text-lg font-bold text-on-surface uppercase tracking-tight mb-2"
              >
                Delete Saved Address?
              </h3>

              <p
                id="delete-dialog-desc"
                className="font-body-md text-xs sm:text-sm text-on-surface-variant leading-relaxed mb-4"
              >
                Are you sure you want to remove the address for{" "}
                <span className="font-bold text-on-surface">
                  {addressToDelete.fullName}
                </span>{" "}
                ({addressToDelete.city}, {addressToDelete.postalCode})? This action
                cannot be undone.
              </p>

              {addressToDelete.isDefault && (
                <div className="mb-5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs font-sans">
                  <strong>Notice:</strong> This is currently your default delivery location.
                  Another address will need to be selected for express checkout.
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setAddressToDelete(null)}
                  disabled={deletingId !== null}
                  className="px-4 py-2.5 rounded-lg border border-outline-variant/60 text-xs font-sans font-bold uppercase text-neutral-700 hover:bg-surface-container-low transition-colors min-h-[40px]"
                >
                  Keep Address
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  disabled={deletingId !== null}
                  className="px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-sans font-bold uppercase transition-all flex items-center gap-2 shadow-sm min-h-[40px] disabled:opacity-50"
                >
                  {deletingId ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Deleting...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Address</span>
                    </>
                  )}
                </button>
              </div>
            </m.div>
          </div>
        )}
      </AnimatePresence>
    </div>
    </>
  );
}
