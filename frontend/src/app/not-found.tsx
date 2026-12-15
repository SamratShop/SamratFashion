import Link from "next/link";

export default function NotFound() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="min-h-[60vh] flex flex-col items-center justify-center px-4 py-16 text-center outline-none"
    >
      <p className="text-xs font-sans font-semibold uppercase tracking-[0.2em] text-on-surface-variant mb-2">
        404 · Page Not Found
      </p>
      <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-on-surface mb-3">
        This page could not be found
      </h1>
      <p className="text-sm text-on-surface-variant max-w-md mb-8 leading-relaxed">
        The link you followed may be outdated or the garment may no longer be available. Explore our latest tailored menswear collections below.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/shop"
          className="inline-flex items-center justify-center h-11 px-6 rounded-lg bg-brand text-white text-xs font-sans font-bold uppercase tracking-wider hover:bg-brand-hover transition-colors"
        >
          Explore Shop
        </Link>
        <Link
          href="/"
          className="inline-flex items-center justify-center h-11 px-6 rounded-lg border border-outline-variant text-xs font-sans font-bold uppercase tracking-wider text-on-surface hover:bg-surface-container transition-colors"
        >
          Back to Home
        </Link>
      </div>
    </main>
  );
}
