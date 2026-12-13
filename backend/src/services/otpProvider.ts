import { isStrictProductionOrStaging } from "../config/env";
import { AppError } from "../utils/AppError";

export interface OtpSendResult {
  sent: boolean;
  provider: string;
  messageId?: string;
}

export interface OtpProvider {
  readonly name: string;
  sendOtp(phone: string, otp: string): Promise<OtpSendResult>;
}

const WHATSAPP_FETCH_TIMEOUT_MS = 10_000;

/**
 * WhatsApp Cloud API OTP Provider (Meta Graph API, plain HTTPS fetch).
 * Expects a canonical 10-digit Indian mobile number and prepends country code 91.
 * All credentials come from environment variables only; OTPs are never logged.
 */
export class WhatsAppCloudApiProvider implements OtpProvider {
  readonly name = "whatsapp";

  async sendOtp(phone: string, otp: string): Promise<OtpSendResult> {
    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
    const templateName = process.env.WHATSAPP_OTP_TEMPLATE_NAME?.trim() || "otp_verification";
    const templateLang = process.env.WHATSAPP_OTP_TEMPLATE_LANG?.trim() || "en";
    const apiVersion = process.env.WHATSAPP_GRAPH_API_VERSION?.trim() || "v21.0";
    const includeUrlButton =
      (process.env.WHATSAPP_OTP_TEMPLATE_HAS_URL_BUTTON || "true").trim().toLowerCase() !== "false";

    if (!accessToken || !phoneNumberId) {
      if (isStrictProductionOrStaging()) {
        console.error("[OTP_PROVIDER] WhatsApp Cloud API credentials are not configured.");
        throw new Error("WhatsApp OTP delivery is not configured.");
      }
      console.warn(
        `[OTP_PROVIDER] WhatsApp Cloud API credentials missing in non-production; skipping external send for ***${phone.slice(-4)}.`
      );
      return { sent: false, provider: this.name };
    }

    const to = phone.startsWith("91") && phone.length === 12 ? phone : `91${phone}`;
    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

    const components: Array<Record<string, unknown>> = [
      {
        type: "body",
        parameters: [{ type: "text", text: otp }],
      },
    ];

    if (includeUrlButton) {
      components.push({
        type: "button",
        sub_type: "url",
        index: "0",
        parameters: [{ type: "text", text: otp }],
      });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), WHATSAPP_FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: templateName,
            language: { code: templateLang },
            components,
          },
        }),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        console.error(
          `[OTP_PROVIDER] WhatsApp Cloud API error (${response.status}): ${errorText.slice(0, 300)}`
        );
        let parsedErr: { error?: { code?: number; message?: string } } | null = null;
        try {
          parsedErr = JSON.parse(errorText);
        } catch {
          parsedErr = null;
        }
        const metaCode = parsedErr?.error?.code;
        const metaMsg = (parsedErr?.error?.message || "").toLowerCase();
        if (metaCode === 131026 || metaMsg.includes("undeliverable") || metaMsg.includes("not a whatsapp")) {
          throw new AppError(
            "This mobile number is not registered on WhatsApp. Please use a WhatsApp-active number or continue with Email / Google.",
            400,
            "NOT_ON_WHATSAPP"
          );
        }
        if (metaCode === 131030) {
          throw new AppError(
            "WhatsApp OTP is temporarily restricted for this number while WhatsApp is in test mode.",
            400,
            "WHATSAPP_RECIPIENT_NOT_ALLOWED"
          );
        }
        throw new Error("Failed to deliver OTP via WhatsApp.");
      }

      const payload = (await response.json().catch(() => null)) as
        | { messages?: Array<{ id?: string }> }
        | null;

      const messageId = payload?.messages?.[0]?.id;
      if (typeof messageId !== "string" || !messageId.trim()) {
        console.error("[OTP_PROVIDER] WhatsApp Cloud API response missing accepted message id.");
        throw new Error("WhatsApp Cloud API did not confirm OTP message acceptance.");
      }

      return {
        sent: true,
        provider: this.name,
        messageId,
      };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        console.error("[OTP_PROVIDER] WhatsApp Cloud API request timed out.");
        throw new Error("WhatsApp OTP delivery timed out.");
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

class OtpService {
  private provider: OtpProvider = new WhatsAppCloudApiProvider();

  setProvider(provider: OtpProvider): void {
    this.provider = provider;
  }

  resetProvider(): void {
    this.provider = new WhatsAppCloudApiProvider();
  }

  getProviderName(): string {
    return this.provider.name;
  }

  async sendOtp(phone: string, otp: string): Promise<OtpSendResult> {
    return this.provider.sendOtp(phone, otp);
  }
}

export const otpService = new OtpService();
