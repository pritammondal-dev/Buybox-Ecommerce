/**
 * BUYBOX-VENDOR-FULFILLMENT-CONFIRMATION-03
 * Authoritative Vendor Order Projection Contract Constants & Validator
 *
 * Enforces a strict, frozen schema contract between backend serializers (projectVendorOrder)
 * and the frontend Vendor Console consumption layers (VendorOrderDetailPage, VendorOrdersPage).
 *
 * Prevents silent omissions of critical fulfillment, payment, or logistics fields.
 */

const logger = require("../config/logger");

// 1. Mandatory Top-Level Fields on the Projected Vendor Order
const VENDOR_ORDER_REQUIRED_ROOT_FIELDS = [
  "_id",
  "secureId",
  "orderNumber",
  "status",
  "fulfillmentStatus",
  "paymentStatus",       // Authoritative: "paid", "pending", "authorized", "failed", "refunded"
  "paymentMethod",       // Authoritative: "online", "cod", "upi", "card", "netbanking"
  "currency",
  "items",
  "itemCount",
  "subtotal",
  "shippingAddress",
  "shipments",
  "vendorFulfillment",
  "fulfillmentVersion",
  "payment",
  "paymentDetails",
  "financialBreakdown",
  "placedAt",
  "createdAt",
  "updatedAt",
];

// Top-level fields that may legitimately be null (e.g. before payment or order finalization)
const VENDOR_ORDER_NULLABLE_ROOT_FIELDS = new Set([
  "placedAt",
  "createdAt",
  "updatedAt",
  "payment",
  "paymentDetails",
]);

// 2. Mandatory Fields on each Vendor Order Item
const VENDOR_ORDER_REQUIRED_ITEM_FIELDS = [
  "_id",
  "vendorId",
  "sku",
  "quantity",
  "unitPrice",
  "lineTotal",
  "fulfillmentStatus",
  "vendorAcceptance",
  "assignedShipmentPartner",
  "expectedDeliveryDate",
  "isFulfillmentConfirmed",
];

// Item fields that may legitimately be null (e.g. prior to courier assignment, custom items, or delivery scheduling)
const VENDOR_ORDER_NULLABLE_ITEM_FIELDS = new Set([
  "productId",
  "productVariantId",
  "productName",
  "assignedShipmentPartner",
  "expectedDeliveryDate",
  "warehouseId",
  "variantName",
  "inventoryReleasedAt",
  "shipmentId",
  "settlementId",
]);

// 3. Mandatory Fields on the Per-Vendor Fulfillment Package (vendorFulfillment)
const VENDOR_ORDER_REQUIRED_FULFILLMENT_FIELDS = [
  "vendorId",
  "acceptanceStatus",
  "assignedShipmentPartner",
  "expectedDeliveryDate",
  "isFulfillmentConfirmed",
  "fulfillmentStatus",
  "version",
];

// Fulfillment package fields that may legitimately be null
const VENDOR_ORDER_NULLABLE_FULFILLMENT_FIELDS = new Set([
  "assignedShipmentPartner",
  "expectedDeliveryDate",
  "rejectionReason",
  "rejectedAt",
  "fulfillmentConfirmedAt",
  "notes",
]);

// 4. Mandatory Fields on the Payment Dossier (payment & paymentDetails)
const VENDOR_ORDER_REQUIRED_PAYMENT_FIELDS = [
  "method",
  "gateway",
  "status",
  "isCod",
  "codAmount",
  "amountPaid",
  "transactionReference",
];

const VENDOR_ORDER_NULLABLE_PAYMENT_FIELDS = new Set([
  "paidAt",
]);

// 5. Mandatory Fields on the Authoritative Financial Breakdown (financialBreakdown)
const VENDOR_ORDER_REQUIRED_FINANCIAL_FIELDS = [
  "subtotal",
  "discountTotal",
  "taxTotal",
  "commissionTotal",
  "estimatedReceivable",
  "isAuthoritative",
];

/**
 * Custom Error Class for Projection Contract Violations
 */
class ContractViolationError extends Error {
  constructor(message, violations = [], missingFields = []) {
    super(message);
    this.name = "ContractViolationError";
    this.code = "VENDOR_PROJECTION_CONTRACT_VIOLATION";
    this.statusCode = 500;
    this.violations = violations;
    this.missingFields = missingFields;
  }
}

/**
 * Validates a projected vendor order object against the formal contract.
 *
 * Behavior:
 * - In test/dev environment: throws ContractViolationError if any required field is missing or undefined.
 * - In production: logs a structured error/warning without throwing to protect customer requests.
 *
 * @param {Object} projected - The output object of projectVendorOrder
 * @param {Object} [options]
 * @param {boolean} [options.throwOnViolation] - Force throwing regardless of NODE_ENV
 * @returns {{ valid: boolean, violations: string[], missingFields: string[] }}
 */
const validateVendorOrderProjectionContract = (projected, options = {}) => {
  const violations = [];
  const missingFields = [];

  if (!projected || typeof projected !== "object") {
    violations.push("Projected order must be a non-null object");
    const err = new ContractViolationError("Projected order is null or not an object", violations, ["root"]);
    if (options.throwOnViolation || process.env.NODE_ENV !== "production") {
      throw err;
    }
    return { valid: false, violations, missingFields: ["root"] };
  }

  // 1. Root Field Validation
  for (const field of VENDOR_ORDER_REQUIRED_ROOT_FIELDS) {
    if (!(field in projected) || projected[field] === undefined) {
      violations.push(`Root field '${field}' is missing or undefined`);
      missingFields.push(field);
    } else if (projected[field] === null && !VENDOR_ORDER_NULLABLE_ROOT_FIELDS.has(field)) {
      violations.push(`Root field '${field}' is null but is not nullable`);
      missingFields.push(field);
    }
  }

  // 2. Items Array Validation
  if (!Array.isArray(projected.items)) {
    violations.push("Field 'items' must be an array");
    missingFields.push("items");
  } else {
    projected.items.forEach((item, idx) => {
      for (const field of VENDOR_ORDER_REQUIRED_ITEM_FIELDS) {
        if (!(field in item) || item[field] === undefined) {
          violations.push(`Item[${idx}] field '${field}' is missing or undefined`);
          missingFields.push(`items[${idx}].${field}`);
        } else if (item[field] === null && !VENDOR_ORDER_NULLABLE_ITEM_FIELDS.has(field)) {
          violations.push(`Item[${idx}] field '${field}' is null but is not nullable`);
          missingFields.push(`items[${idx}].${field}`);
        }
      }
    });
  }

  // 3. Vendor Fulfillment Package Validation
  if (!projected.vendorFulfillment || typeof projected.vendorFulfillment !== "object") {
    violations.push("Field 'vendorFulfillment' must be a non-null object");
    missingFields.push("vendorFulfillment");
  } else {
    const vf = projected.vendorFulfillment;
    for (const field of VENDOR_ORDER_REQUIRED_FULFILLMENT_FIELDS) {
      if (!(field in vf) || vf[field] === undefined) {
        violations.push(`vendorFulfillment field '${field}' is missing or undefined`);
        missingFields.push(`vendorFulfillment.${field}`);
      } else if (vf[field] === null && !VENDOR_ORDER_NULLABLE_FULFILLMENT_FIELDS.has(field)) {
        violations.push(`vendorFulfillment field '${field}' is null but is not nullable`);
        missingFields.push(`vendorFulfillment.${field}`);
      }
    }
  }

  // 4. Payment Dossier Validation
  if (projected.payment !== null) {
    if (typeof projected.payment !== "object") {
      violations.push("Field 'payment' must be an object or null");
      missingFields.push("payment");
    } else {
      for (const field of VENDOR_ORDER_REQUIRED_PAYMENT_FIELDS) {
        if (!(field in projected.payment) || projected.payment[field] === undefined) {
          violations.push(`payment field '${field}' is missing or undefined`);
          missingFields.push(`payment.${field}`);
        } else if (projected.payment[field] === null && !VENDOR_ORDER_NULLABLE_PAYMENT_FIELDS.has(field)) {
          violations.push(`payment field '${field}' is null but is not nullable`);
          missingFields.push(`payment.${field}`);
        }
      }
    }
  }

  // 5. Financial Breakdown Validation
  if (!projected.financialBreakdown || typeof projected.financialBreakdown !== "object") {
    violations.push("Field 'financialBreakdown' must be a non-null object");
    missingFields.push("financialBreakdown");
  } else {
    for (const field of VENDOR_ORDER_REQUIRED_FINANCIAL_FIELDS) {
      if (!(field in projected.financialBreakdown) || projected.financialBreakdown[field] === undefined) {
        violations.push(`financialBreakdown field '${field}' is missing or undefined`);
        missingFields.push(`financialBreakdown.${field}`);
      }
    }
  }

  const isValid = violations.length === 0;

  if (!isValid) {
    const errorMessage = `Vendor order projection contract violation: [${violations.join("; ")}]`;
    const err = new ContractViolationError(errorMessage, violations, missingFields);

    const shouldThrow =
      options.throwOnViolation === true ||
      (options.throwOnViolation !== false && process.env.NODE_ENV !== "production");

    if (shouldThrow) {
      throw err;
    } else {
      logger.warn("Vendor order projection contract violation encountered in production", {
        orderId: projected._id,
        orderNumber: projected.orderNumber,
        violations,
        missingFields,
      });
    }
  }

  return {
    valid: isValid,
    violations,
    missingFields,
  };
};

module.exports = {
  VENDOR_ORDER_REQUIRED_ROOT_FIELDS,
  VENDOR_ORDER_NULLABLE_ROOT_FIELDS,
  VENDOR_ORDER_REQUIRED_ITEM_FIELDS,
  VENDOR_ORDER_NULLABLE_ITEM_FIELDS,
  VENDOR_ORDER_REQUIRED_FULFILLMENT_FIELDS,
  VENDOR_ORDER_NULLABLE_FULFILLMENT_FIELDS,
  VENDOR_ORDER_REQUIRED_PAYMENT_FIELDS,
  VENDOR_ORDER_NULLABLE_PAYMENT_FIELDS,
  VENDOR_ORDER_REQUIRED_FINANCIAL_FIELDS,
  ContractViolationError,
  validateVendorOrderProjectionContract,
};
