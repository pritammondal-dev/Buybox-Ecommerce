/**
 * Google Identity Services Origin & Configuration Helpers
 *
 * Never disables server-side ID token verification; prevents client-side GIS origin errors
 * when explicit NEXT_PUBLIC_GOOGLE_ALLOWED_ORIGINS is configured for environment separation.
 */
export function getGoogleSignInOriginSupport({
  clientId = "",
  origin = "",
  allowedOriginsEnv = "",
} = {}) {
  const trimmedClientId = String(clientId || "").trim();
  if (!trimmedClientId) {
    return {
      isSupported: false,
      reason: "MISSING_CLIENT_ID",
      message: "Google Sign-In is not configured. Missing NEXT_PUBLIC_GOOGLE_CLIENT_ID.",
    };
  }

  const trimmedOrigins = String(allowedOriginsEnv || "").trim();
  if (trimmedOrigins && origin) {
    const allowedList = trimmedOrigins
      .split(",")
      .map((o) => o.trim().replace(/\/+$/, ""))
      .filter(Boolean);
    const normalizedOrigin = String(origin).trim().replace(/\/+$/, "");

    if (allowedList.length > 0 && !allowedList.includes(normalizedOrigin)) {
      return {
        isSupported: false,
        reason: "ORIGIN_NOT_ALLOWED",
        message: `Google Sign-In is not authorized for origin ${normalizedOrigin}. Add it to Authorized JavaScript origins in Google Cloud Console.`,
      };
    }
  }

  return {
    isSupported: true,
    reason: null,
    message: null,
  };
}
