"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, ArrowRight, Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";

export function NewsletterForm() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [shouldLoadCaptcha, setShouldLoadCaptcha] = useState(false);
  const captchaRequired = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);

  const activateCaptcha = () => {
    if (captchaRequired && !shouldLoadCaptcha) {
      setShouldLoadCaptcha(true);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const trimmed = email.trim();
    if (!trimmed) {
      setError("Please enter your email address");
      return;
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmed)) {
      setError("Please enter a valid email address");
      return;
    }
    if (captchaRequired && !captchaToken) {
      setShouldLoadCaptcha(true);
      setError("Please complete the security verification below.");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      await api.post("/newsletter/subscribe", {
        email: trimmed,
        source: "footer",
        captchaToken: captchaToken || undefined,
      });
      setIsSubmitted(true);
    } catch (err: unknown) {
      setCaptchaToken("");
      setCaptchaResetKey((k) => k + 1);
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      setError(msg || "Could not subscribe right now. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isSubmitted) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="bg-secondary border border-on-secondary-fixed-variant rounded-lg p-3.5 space-y-2 mt-1"
      >
        <div className="flex items-center gap-2 text-emerald-400 font-sans text-xs font-bold uppercase tracking-wider">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>Priority Alert Confirmed</span>
        </div>
        <p className="text-[11px] text-surface-dim leading-relaxed">
          You&apos;re subscribed for drop notifications. Create an account to save sizes and track orders.
        </p>
        <Link
          href={`/register?email=${encodeURIComponent(email)}`}
          className="inline-flex items-center gap-1 font-sans text-xs text-brand-border hover:text-white transition-colors uppercase font-bold pt-1"
        >
          <span>Complete Member Profile</span>
          <ArrowRight className="w-3 h-3" />
        </Link>
      </div>
    );
  }

  return (
    <form
      id="newsletter-subscription-form"
      name="newsletterSubscription"
      onSubmit={handleSubmit}
      onPointerDown={activateCaptcha}
      noValidate
      className="space-y-1.5 mt-1"
      toolname="subscribeNewsletter"
      tooldescription="Subscribe customer email to Virasat Club drop alerts and seasonal offers"
      data-toolname="subscribeNewsletter"
      data-tooldescription="Subscribe customer email to Virasat Club drop alerts and seasonal offers"
    >
      <div className="flex max-w-sm">
        <input
          id="newsletter-email-input"
          name="email"
          type="email"
          value={email}
          onFocus={activateCaptcha}
          onChange={(e) => {
            activateCaptcha();
            setEmail(e.target.value);
            if (error) setError("");
          }}
          placeholder="Enter your email"
          aria-label="Email address for exclusive drops"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "newsletter-error" : undefined}
          toolparamdescription="Customer email address to receive menswear drop announcements"
          data-toolparamdescription="Customer email address to receive menswear drop announcements"
          className="bg-secondary border border-on-secondary-fixed-variant text-white font-body-sm text-xs px-3.5 h-11 rounded-l-md focus:outline-none focus:border-brand w-full placeholder:text-secondary-fixed-dim/70 focus-ring"
        />
        <button
          type="submit"
          disabled={isSubmitting}
          aria-busy={isSubmitting}
          aria-label="Join newsletter for exclusive drops"
          className="bg-brand text-white px-5 h-11 rounded-r-md font-sans text-xs font-bold uppercase tracking-wider hover:bg-brand-hover active:scale-[0.97] transition-transform duration-150 ease-out shrink-0 min-h-[44px] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed inline-flex items-center justify-center gap-1.5"
        >
          {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "JOIN"}
        </button>
      </div>
      {captchaRequired && shouldLoadCaptcha && (
        <div className="pt-1 min-h-[65px]">
          <TurnstileWidget
            action="newsletter"
            resetKey={captchaResetKey}
            onToken={(tok) => {
              setCaptchaToken(tok);
              if (error) setError("");
            }}
            onExpire={() => {
              setCaptchaToken("");
            }}
            onError={(msg) => {
              setCaptchaToken("");
              setError(msg);
            }}
          />
        </div>
      )}
      {error && (
        <p id="newsletter-error" role="alert" className="text-red-400 font-sans text-xs pt-0.5">
          {error}
        </p>
      )}
    </form>
  );
}
