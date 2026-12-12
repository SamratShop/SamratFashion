"use client";

import { useState, useEffect, useRef, Suspense } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { GoogleAuthButton } from "@/components/auth/GoogleAuthButton";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { api } from "@/lib/api";
import { resolveAdminLandingRoute } from "@/lib/adminPermissions";
import { useAuthStore } from "@/store/useAuthStore";
import { useCartStore } from "@/store/useCartStore";
import { useWishlistStore } from "@/store/useWishlistStore";
import { sanitizeLoginRedirect } from "@/lib/authRedirect";
import { loadFormDraft, saveFormDraft, clearFormDraft } from "@/lib/formDraft";

const loginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

type LoginFormValues = z.infer<typeof loginSchema>;

function getSignInContextMessage(reason: string | null, redirect: string | null): string {
  if (reason === "wishlist" || redirect?.startsWith("/account/wishlist")) {
    return "Sign in is required to save items and view your wishlist.";
  }
  if (reason === "cart" || redirect?.startsWith("/cart") || reason === "checkout" || redirect?.startsWith("/checkout")) {
    return "Sign in is required to shop — add items to your bag and check out.";
  }
  if (reason === "orders" || redirect?.startsWith("/account/orders")) {
    return "Sign in to view your order history, shipments, and invoices.";
  }
  if (reason === "product" || redirect?.startsWith("/shop/")) {
    return "Sign in is required to shop — you'll return right to this product after signing in.";
  }
  return "Sign in is required to shop, save wishlists, and view your orders.";
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawRedirect = searchParams.get("redirect");
  const reason = searchParams.get("reason");
  const isExpired = searchParams.get("expired") === "true";
  const redirectTarget = sanitizeLoginRedirect(rawRedirect);
  const { setUser, user, isAuthenticated, isLoading: authLoading } = useAuthStore();
  const [showPassword, setShowPassword] = useState(false);
  const [apiError, setApiError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
  const [isRedirecting, setIsRedirecting] = useState(false);

  useEffect(() => {
    if (isRedirecting) return;
    if (!authLoading && isAuthenticated) {
      if (!rawRedirect && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN")) {
        let cancelled = false;
        resolveAdminLandingRoute().then((destination) => {
          if (!cancelled) {
            router.replace(destination);
          }
        });
        return () => {
          cancelled = true;
        };
      } else {
        router.replace(rawRedirect ? redirectTarget : "/account");
      }
    }
  }, [authLoading, isAuthenticated, user, rawRedirect, redirectTarget, isRedirecting, router]);

  const contextMessage = getSignInContextMessage(reason, rawRedirect);
  const showContextMessage = Boolean(
    isExpired ||
    reason ||
    (rawRedirect && rawRedirect !== "/account" && rawRedirect !== "/")
  );
  const registerHref = rawRedirect
    ? `/register?redirect=${encodeURIComponent(redirectTarget)}`
    : "/register";

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
  });

  const hasRestoredDraftRef = useRef(false);

  useEffect(() => {
    const draft = loadFormDraft<{ email?: string }>("auth_login");
    if (draft?.email) {
      setValue("email", draft.email);
    }
    hasRestoredDraftRef.current = true;
  }, [setValue]);

  useEffect(() => {
    const subscription = watch((values) => {
      if (!hasRestoredDraftRef.current) return;
      saveFormDraft("auth_login", { email: values.email || "" });
    });
    return () => subscription.unsubscribe();
  }, [watch]);

  const onSubmit = async (data: LoginFormValues) => {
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
        clearFormDraft("auth_login");
        const loggedUser = response.data.data.user;
        const isAdminUser =
          loggedUser.role === "ADMIN" || loggedUser.role === "SUPER_ADMIN";
        const needsAdminLanding = !rawRedirect && isAdminUser;

        if (needsAdminLanding) {
          setIsRedirecting(true);
        }
        const destination = needsAdminLanding
          ? await resolveAdminLandingRoute()
          : rawRedirect
            ? redirectTarget
            : "/account";
        setUser(loggedUser);
        Promise.all([
          useCartStore.getState().fetchCart().catch(() => {}),
          useWishlistStore.getState().fetchWishlist().catch(() => {}),
        ]);
        router.replace(destination);
      } else {
        setApiError(response.data?.message || "Invalid email or password.");
      }
    } catch (error: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      let msg = "An unexpected error occurred. Please try again.";
      if (error && typeof error === "object" && "response" in error) {
        const resp = error.response as { data?: { message?: string } };
        if (resp?.data?.message) msg = resp.data.message;
      }
      setApiError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  if (authLoading || isAuthenticated) {
    return (
      <AuthPageShell backHref="/" backLabel="Back to store">
        <div className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-sm p-8 flex flex-col items-center gap-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
          <p className="text-sm text-on-surface-variant">
            {isAuthenticated ? "You are already signed in. Redirecting…" : "Checking your session…"}
          </p>
        </div>
      </AuthPageShell>
    );
  }

  return (
    <AuthPageShell backHref="/" backLabel="Back to store">
      <div className="w-full max-w-md bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-sm overflow-hidden">
        <div className="p-5 sm:p-6 space-y-4 sm:space-y-5">
          <div className="text-center space-y-2">
            <p className="font-sans text-xs uppercase tracking-[0.08em] text-primary font-bold">
              VIRASAT CLUB
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold font-headline-lg uppercase tracking-tight text-on-surface">
              SIGN IN
            </h1>
            <p className="text-xs font-sans text-on-surface-variant">
              ACCESS YOUR BAG, WISHLIST &amp; ORDERS
            </p>
          </div>

          <GoogleAuthButton
            label="Continue with Google"
            redirectTo={redirectTarget}
            captchaToken={captchaToken}
            onError={(err) => setApiError(err)}
          />

          <div className="relative my-3 sm:my-4">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t border-outline-variant/40" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-surface-container-lowest px-2 text-on-surface-variant font-sans">
                or continue with email
              </span>
            </div>
          </div>

          {showContextMessage && (
            <p className="text-center text-xs text-on-surface-variant">
              {isExpired
                ? "Your session expired. Sign in again to continue shopping."
                : contextMessage}
            </p>
          )}

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            {apiError && (
              <div className="p-3 text-sm bg-red-50 text-red-500 border border-red-200 rounded-md">
                {apiError}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="customer-email">
                Email Address
              </label>
              <input
                id="customer-email"
                type="email"
                autoComplete="email"
                placeholder="name@example.com"
                className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-on-surface-variant focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                {...register("email")}
              />
              {errors.email && (
                <p className="text-xs text-red-500">{errors.email.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium" htmlFor="customer-password">
                  Password
                </label>
                <Link
                  href="/forgot-password"
                  className="inline-flex min-h-[28px] items-center text-xs text-primary underline-offset-4 hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <input
                  id="customer-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  className="flex h-11 w-full rounded-md border border-input bg-background px-3.5 py-2 text-base sm:text-sm ring-offset-background placeholder:text-on-surface-variant focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pr-12"
                  {...register("password")}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-0 top-1/2 -translate-y-1/2 inline-flex h-11 w-11 items-center justify-center text-on-surface-variant hover:text-foreground transition-colors"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {errors.password && (
                <p className="text-xs text-red-500">{errors.password.message}</p>
              )}
            </div>

            <TurnstileWidget
              action="login"
              resetKey={captchaResetKey}
              onToken={setCaptchaToken}
              onExpire={() => setCaptchaToken("")}
              onError={(message) => setApiError(message)}
            />

            <Button type="submit" variant="cobalt" className="w-full h-11 font-sans uppercase tracking-wider font-bold text-xs" disabled={isLoading}>
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Sign In
            </Button>
          </form>

          <div className="mt-4 text-center text-sm text-on-surface-variant">
            Don&apos;t have an account?{" "}
            <Link
              href={registerHref}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Create an account
            </Link>
          </div>
        </div>
      </div>
    </AuthPageShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">Loading...</div>}>
      <LoginForm />
    </Suspense>
  );
}
