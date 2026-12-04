import { isStrictProductionOrStaging } from "../config/env";

export interface OtpSendResult {
  sent: boolean;
  provider: string;
  messageId?: string;
}

export interface OtpProvider {
  readonly name: string;
  sendOtp(phone: string, otp: string): Promise<OtpSendResult>;
}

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

    if (!accessToken || !phoneNumberId) {
      if (isStrictProductionOrStaging()) {
        console.error("[OTP_PROVIDER] WhatsApp Cloud API credentials are not configured.");
        throw new Error("WhatsApp OTP delivery is not configured.");
      }
      console.warn(
        `[OTP_PROVIDER] WhatsApp Cloud API credentials missing in non-production; skipping external send for ${phone.slice(-4)}.`
      );
      return { sent: false, provider: this.name };
    }

    const to = phone.startsWith("91") && phone.length === 12 ? phone : `91${phone}`;
    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: templateName,
          language: { code: templateLang },
          components: [
            {
              type: "body",
              parameters: [{ type: "text", text: otp }],
            },
            {
              type: "button",
              sub_type: "url",
              index: "0",
              parameters: [{ type: "text", text: otp }],
            },
          ],
        },
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      console.error(
        `[OTP_PROVIDER] WhatsApp Cloud API error (${response.status}): ${errorText.slice(0, 300)}`
      );
      throw new Error("Failed to deliver OTP via WhatsApp.");
    }

    const payload = (await response.json().catch(() => null)) as
      | { messages?: Array<{ id?: string }> }
      | null;

    return {
      sent: true,
      provider: this.name,
      messageId: payload?.messages?.[0]?.id,
    };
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
