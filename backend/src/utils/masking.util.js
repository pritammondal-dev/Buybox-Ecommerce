/**
 * Data Masking Utility for PII and Sensitive Financial Information
 * Enforces privacy standards: never expose complete phone numbers,
 * bank account numbers, UPI VPAs, card numbers, or credentials.
 */

/**
 * Mask a phone number (e.g., +91 98765 43210 -> +91 98*** **210)
 * @param {string} phone
 * @returns {string}
 */
const maskPhoneNumber = (phone) => {
  if (!phone || typeof phone !== "string") return "—";
  const cleaned = phone.trim();
  if (cleaned.length <= 4) return "****";
  
  const visiblePrefix = cleaned.slice(0, 3);
  const visibleSuffix = cleaned.slice(-3);
  const maskedMiddle = "*".repeat(Math.max(cleaned.length - 6, 3));
  return `${visiblePrefix}${maskedMiddle}${visibleSuffix}`;
};

/**
 * Mask a bank account number (e.g., 123456789012 -> XXXXXXXX9012)
 * @param {string} account
 * @returns {string}
 */
const maskAccountNumber = (account) => {
  if (!account || typeof account !== "string") return "—";
  const cleaned = account.trim();
  if (cleaned.length <= 4) return "XXXX" + cleaned;
  const suffix = cleaned.slice(-4);
  return "X".repeat(Math.max(cleaned.length - 4, 4)) + suffix;
};

/**
 * Mask an IFSC code (e.g., HDFC0001234 -> HDFC****234)
 * @param {string} ifsc
 * @returns {string}
 */
const maskIfscCode = (ifsc) => {
  if (!ifsc || typeof ifsc !== "string") return "—";
  const cleaned = ifsc.trim().toUpperCase();
  if (cleaned.length <= 4) return cleaned;
  return cleaned.slice(0, 4) + "****" + cleaned.slice(-3);
};

/**
 * Mask a UPI VPA (e.g., customer.name@oksbi -> cus***@oksbi)
 * @param {string} vpa
 * @returns {string}
 */
const maskUpiVpa = (vpa) => {
  if (!vpa || typeof vpa !== "string") return "—";
  const cleaned = vpa.trim();
  const parts = cleaned.split("@");
  if (parts.length !== 2) return "***@***";
  
  const username = parts[0];
  const handle = parts[1];
  const prefix = username.slice(0, Math.min(3, username.length));
  return `${prefix}***@${handle}`;
};

/**
 * Mask card details (only allow last 4 digits)
 * @param {string} cardLast4
 * @returns {string}
 */
const maskCardNumber = (cardLast4) => {
  if (!cardLast4 || typeof cardLast4 !== "string") return "•••• •••• •••• ••••";
  return `•••• •••• •••• ${cardLast4.slice(-4)}`;
};

/**
 * Mask a person's name for public display (e.g., "Pritam Karmakar" -> "Pritam K.")
 * If input is an email, masks the email (e.g. "pritam@example.com" -> "pri***@example.com").
 * @param {string} name
 * @param {string} [fallback="Verified Customer"]
 * @returns {string}
 */
const maskPersonName = (name, fallback = "Verified Customer") => {
  if (!name || typeof name !== "string") return fallback;
  const cleaned = name.trim();
  if (!cleaned) return fallback;

  if (cleaned.includes("@")) {
    return maskUpiVpa(cleaned);
  }

  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0];
  }

  const firstName = parts[0];
  const lastInitial = parts[parts.length - 1].slice(0, 1).toUpperCase();
  return `${firstName} ${lastInitial}.`;
};

module.exports = {
  maskPhoneNumber,
  maskAccountNumber,
  maskIfscCode,
  maskUpiVpa,
  maskCardNumber,
  maskPersonName,
};

