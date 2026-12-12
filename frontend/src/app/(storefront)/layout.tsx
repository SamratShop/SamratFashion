import { Navbar } from "@/components/ui/Navbar";
import { Footer } from "@/components/ui/Footer";
import { getActiveCategories, filterStorefrontCategories } from "@/lib/catalog";
import { serverFetch } from "@/lib/serverApi";
import { MotionProvider } from "@/components/providers/MotionProvider";

export const revalidate = 60;

export default async function StorefrontLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [rawCategories, announcementRes] = await Promise.all([
    getActiveCategories(),
    serverFetch<{ data?: Array<{ title: string; subtitle?: string; ctaUrl?: string }> }>(
      "/catalog/banners",
      { params: { position: "ANNOUNCEMENT_BAR" }, revalidate: 60 }
    ).catch(() => null),
  ]);
  const categories = filterStorefrontCategories(rawCategories || []) as NonNullable<
    React.ComponentProps<typeof Navbar>["categories"]
  >;
  const announcementBanner =
    Array.isArray(announcementRes?.data) && announcementRes.data.length > 0
      ? announcementRes.data[0]
      : null;

  return (
    <MotionProvider>
      <Navbar categories={categories} initialAnnouncementBanner={announcementBanner} />
      <div className="flex-grow w-full flex flex-col items-center overflow-x-clip min-w-0">
        {children}
      </div>
      <Footer categories={categories} />
    </MotionProvider>
  );
}
