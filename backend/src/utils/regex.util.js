/**
 * Regular Expression Security Utility
 *
 * Provides functions to escape user input and construct safe regular expressions,
 * preventing Regular Expression Denial of Service (ReDoS) and regex syntax injection.
 */

/**
 * Escapes all regular expression metacharacters in a string to guarantee literal text matching.
 *
 * @param {string} string - Raw string input.
 * @returns {string} - Metacharacter-escaped string safe for RegExp construction.
 */
const escapeRegex = (string) => {
  if (typeof string !== "string") return "";
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

/**
 * Creates a safe, bounded, case-insensitive regular expression from arbitrary user input.
 *
 * Enforces a maximum input length (default: 100 characters) to bound computational complexity,
 * trims leading/trailing whitespace, escapes all special regex characters, and compiles with
 * the requested flags (default: "i").
 *
 * @param {string} input - User-supplied search or query term.
 * @param {Object} [options]
 * @param {number} [options.maxLength=100] - Maximum allowed length before truncation.
 * @param {string} [options.flags="i"] - RegExp flags (e.g., "i", "g").
 * @returns {RegExp|null} - Compiled safe RegExp object, or null if input is empty or invalid.
 */
const createSafeSearchRegex = (input, options = {}) => {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const maxLength = options.maxLength || 100;
  const bounded = trimmed.slice(0, maxLength);
  const escaped = escapeRegex(bounded);

  return new RegExp(escaped, options.flags || "i");
};

module.exports = {
  escapeRegex,
  createSafeSearchRegex,
};
