/**
 * Opens an external share target without stranding mobile users on an orphan tab.
 * - `mailto:` always navigates in-place so the OS mail client opens without a blank tab.
 * - On mobile/touch devices, external share URLs navigate in-place so App Links / Universal Links
 *   hand off directly to the native app and pressing Back returns to the storefront page.
 * - On desktop, opens a compact popup window so the storefront tab remains intact.
 */
export function openShareTarget(url: string): void {
  if (!url || typeof window === "undefined") return;

  if (url.startsWith("mailto:")) {
    window.location.href = url;
    return;
  }

  const isMobileDevice =
    window.matchMedia?.("(pointer: coarse)").matches ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  if (isMobileDevice) {
    window.location.href = url;
    return;
  }

  window.open(url, "_blank", "noopener,noreferrer,width=600,height=640");
}
