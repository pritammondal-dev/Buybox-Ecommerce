/**
 * Campaign & Event Route State Classification Utility
 *
 * Distinguishes expired campaigns/events, unknown or unpublished drafts,
 * and infrastructure/API failures without leaking unpublished draft details.
 */

const EXPIRED_CODES = new Set(["CAMPAIGN_EXPIRED", "EVENT_PAGE_EXPIRED"]);
const UNAVAILABLE_CODES = new Set([
  "CAMPAIGN_NOT_FOUND",
  "CAMPAIGN_NOT_AVAILABLE",
  "EVENT_PAGE_NOT_FOUND",
  "EVENT_PAGE_NOT_AVAILABLE",
  "EVENT_PAGE_NOT_STARTED",
]);

/**
 * Classify an error thrown by campaignService.getCampaignBySlug or eventPageService.getEventBySlug.
 *
 * @param {any} error
 * @returns {{ state: 'expired' | 'unavailable' | 'error', httpStatus: number | null, code: string | null }}
 */
export function classifyCampaignOrEventError(error) {
  const status = error?.response?.status ?? error?.status ?? null;
  const code =
    error?.response?.data?.code ||
    error?.response?.data?.errorCode ||
    error?.code ||
    null;

  if (status === 404 || status === 410) {
    if (EXPIRED_CODES.has(code) || status === 410) {
      return { state: "expired", httpStatus: status, code };
    }
    return { state: "unavailable", httpStatus: status, code };
  }

  if (UNAVAILABLE_CODES.has(code)) {
    return { state: "unavailable", httpStatus: status, code };
  }

  // 5xx, network errors, timeouts, or unexpected infrastructure errors
  return { state: "error", httpStatus: status, code };
}
