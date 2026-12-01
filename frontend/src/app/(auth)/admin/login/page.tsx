"use client";

import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api";
import { resolveAdminLandingRoute } from "@/lib/adminPermissions";
import { useAuthStore } from "@/store/useAuthStore";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { ShieldCheck, AlertCircle, Mail, Lock, Eye, EyeOff, Loader2, LogIn } from "lucide-react";

const adminLoginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
});

type AdminLoginFormValues = z.infer<typeof adminLoginSchema>;

export default function AdminLoginPage() {
  const router = useRouter();
  const { setUser, user, isAuthenticated, isLoading: authLoading } = useAuthStore();
  const [apiError, setApiError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
  const [isRedirecting, setIsRedirecting] = useState(false);

  useEffect(() => {
    if (isRedirecting) return;
    if (!authLoading && isAuthenticated && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN")) {
      let cancelled = false;
      resolveAdminLandingRoute().then((destination) => {
        if (!cancelled) {
          router.replace(destination);
        }
      });
      return () => {
        cancelled = true;
      };
    }
  }, [authLoading, isAuthenticated, user, isRedirecting, router]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<AdminLoginFormValues>({
    resolver: zodResolver(adminLoginSchema),
  });

  const onSubmit = async (data: AdminLoginFormValues) => {
    if (captchaRequired && !captchaToken) {
      setApiError("Please complete the CAPTCHA verification and try again.");
      return;
    }

    try {
      setIsLoading(true);
      setApiError("");

      const response = await api.post("/auth/login", {
        ...data,
        captchaToken: captchaToken || undefined,
      });

      if (response.data.success) {
        const userRole = response.data.data.user.role;
        if (userRole === "ADMIN" || userRole === "SUPER_ADMIN") {
          setIsRedirecting(true);
          const destination = await resolveAdminLandingRoute();
          setUser(response.data.data.user);
          router.replace(destination);
        } else {
          await api.post("/auth/logout");
          setApiError("Access denied. Admin privileges required.");
        }
      }
    } catch (error: any) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      setApiError(
        error.response?.data?.message ||
          "An unexpected error occurred. Please try again."
      );
    } finally {
      setIsLoading(false);
    }
  };

  if (!authLoading && isAuthenticated && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN")) {
    return (
      <div
        className="min-h-screen flex items-center justify-center px-4 py-12"
        style={{ background: "linear-gradient(135deg, #f8f9fa 0%, #eef0ff 50%, #f8f9fa 100%)" }}
      >
        <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl shadow-[0_12px_40px_rgba(15,23,42,0.08)] p-8 flex flex-col items-center gap-3 text-center">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
          <p className="text-sm text-on-surface-variant">
            Redirecting to your admin workspace…
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen flex items-center justify-center px-4 py-12"
      style={{ background: "linear-gradient(135deg, #f8f9fa 0%, #eef0ff 50%, #f8f9fa 100%)" }}
    >
      {/* Background grid accent */}
      <div
        className="absolute inset-0 pointer-events-none opacity-[0.03]"
        style={{
          backgroundImage: `linear-gradient(#004ac6 1px, transparent 1px), linear-gradient(90deg, #004ac6 1px, transparent 1px)`,
          backgroundSize: "40px 40px",
        }}
      />

      <div className="relative w-full max-w-md">
        {/* Logo / Brand */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-xl bg-primary text-on-primary mb-4 shadow-[0_12px_40px_rgba(0,74,198,0.3)]">
            <ShieldCheck className="w-7 h-7" />
          </div>
          <h1 className="font-headline-lg text-headline-lg text-on-surface tracking-[-0.02em]">
            Admin Portal
          </h1>
          <p className="font-body-sm text-body-sm text-on-surface-variant mt-1">
            Virasat Club Operations — Internal Management
          </p>
        </div>

        {/* Card */}
        <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl shadow-[0_12px_40px_rgba(15,23,42,0.08)] overflow-hidden">
          {/* Card Header accent */}
          <div className="h-1 bg-primary w-full" />

          <div className="p-8">
            <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-5">
              {apiError && (
                <div className="p-3 text-sm bg-error-container/20 text-error border border-error/20 rounded-lg flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{apiError}</span>
                </div>
              )}

              {/* Email */}
              <div className="flex flex-col gap-1.5">
                <label
                  className="font-label-caps text-label-caps text-on-surface-variant uppercase tracking-wider"
                  htmlFor="admin-email"
                >
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-outline pointer-events-none" />
                  <input
                    id="admin-email"
                    type="email"
                    autoComplete="username"
                    placeholder="admin@virasatclub.com"
                    className="w-full pl-10 pr-4 py-3 bg-surface-container-low border border-outline-variant/30 rounded-lg focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary font-body-sm text-body-sm text-on-surface transition-colors placeholder:text-outline"
                    {...register("email")}
                  />
                </div>
                {errors.email && (
                  <p className="font-body-sm text-[12px] text-error">{errors.email.message}</p>
                )}
              </div>

              {/* Password */}
              <div className="flex flex-col gap-1.5">
                <div className="flex justify-between items-center">
                  <label
                    className="font-label-caps text-label-caps text-on-surface-variant uppercase tracking-wider"
                    htmlFor="admin-password"
                  >
                    Password
                  </label>
                  <Link
                    href="/forgot-password"
                    className="text-xs font-mono text-neutral-600 hover:text-neutral-950 hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-outline pointer-events-none" />
                  <input
                    id="admin-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    placeholder="••••••••"
                    className="w-full pl-10 pr-11 py-3 bg-surface-container-low border border-outline-variant/30 rounded-lg focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary font-body-sm text-body-sm text-on-surface transition-colors placeholder:text-outline"
                    {...register("password")}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-outline hover:text-on-surface transition-colors cursor-pointer"
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {errors.password && (
                  <p className="font-body-sm text-[12px] text-error">{errors.password.message}</p>
                )}
              </div>

              <TurnstileWidget
                action="login"
                resetKey={captchaResetKey}
                onToken={setCaptchaToken}
                onExpire={() => setCaptchaToken("")}
                onError={(message) => setApiError(message)}
              />

              {/* Submit Button */}
              <button
                type="submit"
                disabled={isLoading}
                className="mt-2 w-full flex items-center justify-center gap-2 py-3 bg-primary text-on-primary font-label-caps text-label-caps rounded-lg hover:opacity-90 transition-[opacity,transform] active:scale-[0.97] disabled:opacity-60 shadow-[0_4px_16px_rgba(0,74,198,0.3)] cursor-pointer"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Authenticating...
                  </>
                ) : (
                  <>
                    <LogIn className="w-4 h-4" />
                    Secure Sign In
                  </>
                )}
              </button>
            </form>
          </div>
        </div>

        {/* Footer */}
        <p className="text-center font-body-sm text-body-sm text-on-surface-variant mt-6">
          Virasat Club Admin &mdash; Restricted Access
        </p>
      </div>
    </div>
  );
}
