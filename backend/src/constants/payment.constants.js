const PAYMENT_GATEWAYS = Object.freeze({
  RAZORPAY: "razorpay",
  PAYPAL: "paypal",
  INTERNAL: "internal",
  MANUAL_BANK_TRANSFER: "manual_bank_transfer",
  RAZORPAYX: "razorpayx",
});

const PAYOUT_PROVIDERS = Object.freeze({
  RAZORPAYX: "razorpayx",
  MANUAL_BANK_TRANSFER: "manual_bank_transfer",
  RAZORPAY: "razorpay",
  SANDBOX: "sandbox",
});

const PAYMENT_STATUSES = Object.freeze({
  CREATED: "created",
  PENDING: "pending",
  AUTHORIZED: "authorized",
  CAPTURED: "captured",
  FAILED: "failed",
  CANCELLED: "cancelled",
  PARTIALLY_REFUNDED: "partially_refunded",
  REFUNDED: "refunded",
});

const PAYMENT_METHODS = Object.freeze([
  "card",
  "netbanking",
  "upi",
  "wallet",
  "emi",
  "bank_transfer",
  "international_card",
  "paypal",
  "cod",
  "other",
]);

const PAYMENT_STATUS_TRANSITIONS = Object.freeze({
  created: [
    "pending",
    "authorized",
    "captured",
    "failed",
    "cancelled",
  ],

  pending: [
    "authorized",
    "captured",
    "failed",
    "cancelled",
  ],

  authorized: [
    "captured",
    "failed",
    "cancelled",
  ],

  captured: [
    "partially_refunded",
    "refunded",
  ],

  partially_refunded: [
    "partially_refunded",
    "refunded",
  ],

  failed: [],

  cancelled: [],

  refunded: [],
});

const canTransitionPaymentStatus = (
  currentStatus,
  nextStatus
) => {
  const allowedTransitions =
    PAYMENT_STATUS_TRANSITIONS[currentStatus] || [];

  return allowedTransitions.includes(nextStatus);
};

module.exports = {
  PAYMENT_GATEWAYS,
  PAYOUT_PROVIDERS,
  PAYMENT_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUS_TRANSITIONS,
  canTransitionPaymentStatus,
};