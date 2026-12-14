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
