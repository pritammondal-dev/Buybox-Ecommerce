const { z } = require("zod");

const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "Invalid ObjectId format");

const createWithdrawalRequestSchema = z
  .object({
    amount: z
      .union([z.number(), z.string()])
      .transform((val) => Number(val))
      .refine((val) => Number.isFinite(val) && val > 0, {
        message: "Amount must be a positive number",
      }),
    bankAccountId: objectId,
    notes: z
      .string()
      .trim()
      .max(500, "Notes cannot exceed 500 characters")
      .optional()
      .nullable(),
  })
  .strict();

const rejectWithdrawalSchema = z
  .object({
    rejectionReason: z
      .string({
        required_error: "Rejection reason is required",
      })
      .trim()
      .min(10, "Rejection reason must be at least 10 characters long")
      .max(1000, "Rejection reason cannot exceed 1000 characters"),
  })
  .strict();

const isValidBankingReference = (val) => {
  if (typeof val !== "string") return false;
  const ref = val.trim();
  if (ref.length < 8 || ref.length > 40) return false;

  // Must only contain alphanumeric characters, hyphens, underscores, or slashes
  if (!/^[A-Za-z0-9\-_/]+$/.test(ref)) return false;

  // Must contain at least 2 digits (all Indian banking references/UTRs/RRNs contain digits)
  const digitMatches = ref.match(/\d/g);
  if (!digitMatches || digitMatches.length < 2) return false;

  // Reject all repeating single character strings (e.g. "aaaaaaaa", "11111111")
  if (/^(.)\1+$/.test(ref)) return false;

  // Reject keyboard mash / non-reference sequences
  const lower = ref.toLowerCase();
  const mashPatterns = [
    "asdf",
    "hjkl",
    "qwer",
    "zxcv",
    "test",
    "fake",
    "dummy",
    "sample",
    "xxxx",
    "00000000",
  ];
  if (mashPatterns.some((pattern) => lower.includes(pattern))) {
    return false;
  }

  // Common Indian banking reference patterns:
  // 1. IMPS RRN: 12 numeric digits
  const isImps = /^\d{12}$/.test(ref);

  // 2. NEFT / RTGS standard UTR: 16 to 22 alphanumeric characters starting with 4-letter bank code
  const isNeftRtgs = /^[A-Za-z]{4}[A-Za-z0-9]{12,18}$/.test(ref);

  // 3. Formatted/prefixed UTR or Gateway reference: e.g. UTR-..., CMS-..., TXN-...
  const isPrefixed = /^(UTR|CMS|TXN|REF|NEFT|RTGS|IMPS)[-_/][A-Za-z0-9\-_/]{6,32}$/i.test(ref);

  // 4. General corporate banking reference (10-35 alphanumeric with at least 3 digits and at least 2 letters)
  const letterCount = (ref.match(/[A-Za-z]/g) || []).length;
  const isGeneralBankRef =
    /^[A-Za-z0-9\-_/]{10,35}$/.test(ref) && digitMatches.length >= 3 && letterCount >= 2;

  return isImps || isNeftRtgs || isPrefixed || isGeneralBankRef;
};

const markWithdrawalPaidSchema = z
  .object({
    providerReference: z
      .string({
        required_error: "Banking reference / UTR is required",
      })
      .trim()
      .min(8, "Banking reference / UTR must be at least 8 characters")
      .max(50, "Banking reference / UTR cannot exceed 50 characters")
      .refine(isValidBankingReference, {
        message:
          "Invalid banking reference format. Must be an authoritative NEFT/RTGS UTR (16-22 chars), IMPS RRN (12 digits), or valid banking reference.",
      }),
    transferProofRef: z
      .string()
      .trim()
      .min(3, "Transfer proof reference must be at least 3 characters")
      .max(100, "Transfer proof reference cannot exceed 100 characters")
      .optional()
      .nullable(),
    bankTransferDate: z
      .union([z.string(), z.date()])
      .optional()
      .nullable()
      .refine(
        (val) => {
          if (!val) return true;
          const d = new Date(val);
          return !isNaN(d.getTime()) && d.getTime() <= Date.now() + 86400000;
        },
        { message: "Bank transfer date cannot be in the future" }
      ),
    confirmationNote: z
      .string()
      .trim()
      .max(500, "Confirmation note cannot exceed 500 characters")
      .optional()
      .nullable(),
    confirmedByTreasury: z.boolean().optional().default(false),
  })
  .strict();

const markWithdrawalFailedSchema = z
  .object({
    failureReason: z
      .string({
        required_error: "Failure reason is required",
      })
      .trim()
      .min(3, "Failure reason must be at least 3 characters long")
      .max(1000, "Failure reason cannot exceed 1000 characters"),
  })
  .strict();

const withdrawalQuerySchema = z
  .object({
    page: z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .optional(),
    limit: z
      .string()
      .regex(/^\d+$/)
      .transform(Number)
      .optional(),
    status: z.string().trim().optional(),
    search: z.string().trim().optional(),
    vendorId: objectId.optional(),
    startDate: z.string().trim().optional(),
    endDate: z.string().trim().optional(),
  })
  .passthrough();

module.exports = {
  isValidBankingReference,
  createWithdrawalRequestSchema,
  rejectWithdrawalSchema,
  markWithdrawalPaidSchema,
  markWithdrawalFailedSchema,
  withdrawalQuerySchema,
};

