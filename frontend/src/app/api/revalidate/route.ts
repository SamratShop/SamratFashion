import { timingSafeEqual } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { clearMerchantFeedCache } from "@/lib/merchantFeedCache";

const SLUG_PATTERN = /^[a-z0-9-]+$/i;

function isAuthorized(request: NextRequest): boolean {
  const expectedSecret = process.env.FRONTEND_REVALIDATE_SECRET?.trim();
  if (!expectedSecret) {
    return false;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader) {
    return false;
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return false;
  }

  const providedSecret = match[1].trim();
  const expectedBuffer = Buffer.from(expectedSecret, "utf8");
  const providedBuffer = Buffer.from(providedSecret, "utf8");

  if (expectedBuffer.length !== providedBuffer.length) {
    return false;
  }

  return timingSafeEqual(expectedBuffer, providedBuffer);
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      { success: false, message: "Unauthorized" },
      { status: 401 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, message: "Invalid JSON body" },
      { status: 400 }
    );
  }

  const rawSlug =
    typeof body === "object" && body !== null && "slug" in body
      ? (body as { slug?: unknown }).slug
      : undefined;
  const slug = typeof rawSlug === "string" ? rawSlug.trim() : "";

  if (!slug || !SLUG_PATTERN.test(slug)) {
    return NextResponse.json(
      { success: false, message: "Valid product slug is required" },
      { status: 400 }
    );
  }

  clearMerchantFeedCache();
  revalidateTag("catalog", { expire: 0 });
  revalidateTag(`product:${slug}`, { expire: 0 });
  revalidatePath(`/shop/${slug}`);
  revalidatePath("/shop");
  revalidatePath("/collections/[slug]", "page");
  revalidatePath("/sitemap.xml");
  revalidatePath("/feeds/google-merchant.xml");
  revalidatePath("/");

  return NextResponse.json({ success: true });
}
