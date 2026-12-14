export const MOBILE_LANDING_PATH = "/settings/accounts";
export const DESKTOP_LANDING_PATH = "/review";

/** Phones. iPad and desktop browsers stay on the review dashboard. */
export function isMobileUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent) return false;
  return /iPhone|iPod|Android.+Mobile|webOS|IEMobile|Opera Mini/i.test(userAgent);
}

export function landingPathForUserAgent(userAgent: string | null | undefined): string {
  return isMobileUserAgent(userAgent) ? MOBILE_LANDING_PATH : DESKTOP_LANDING_PATH;
}

/**
 * Home-screen icons added while the manifest start URL was /capture still launch there.
 * A fresh document load of that URL, inside the installed app, should open Accounts.
 * Later visits to Capture in the same app session are not document navigations to /capture,
 * so this stays null and the Capture tab keeps working.
 */
export function standaloneCaptureLaunchTarget(input: {
  standalone: boolean;
  navigationPath: string;
  navigationType: string;
}): string | null {
  if (!input.standalone) return null;
  if (input.navigationType !== "navigate") return null;
  const path = input.navigationPath;
  if (path !== "/capture" && !path.startsWith("/capture/")) return null;
  return MOBILE_LANDING_PATH;
}
