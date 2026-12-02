const mongoose = require("mongoose");
const User = require("../models/User");
const Customer = require("../models/Customer");
const Address = require("../models/Address");
const Cart = require("../models/Cart");
const Wishlist = require("../models/Wishlist");
const CustomerNotification = require("../models/CustomerNotification");
const PaymentMethod = require("../models/PaymentMethod");
const RewardAccount = require("../models/RewardAccount");
const RewardTransaction = require("../models/RewardTransaction");
const RefreshToken = require("../models/RefreshToken");
const Otp = require("../models/Otp");
const EmailVerificationToken = require("../models/EmailVerificationToken");
const PasswordResetToken = require("../models/PasswordResetToken");
const Order = require("../models/Order");
const ReturnRequest = require("../models/ReturnRequest");
const ProductQuestion = require("../models/ProductQuestion");
const DigitalEntitlement = require("../models/DigitalEntitlement");

const AppError = require("../errors/AppError");
const { recordAuditLog } = require("./governance.service");

/**
 * Validate whether a customer is operationally eligible for permanent account deletion.
 *
 * Checks:
 * 1. No in-flight orders ("pending", "confirmed", "processing", "shipped" or cancellationStatus "pending")
 * 2. No active return/refund requests in progress
 *
 * @param {Object} params
 * @param {string|mongoose.Types.ObjectId} params.userId
 * @param {string|mongoose.Types.ObjectId} [params.customerId]
 */
const validateDeletionEligibility = async ({ userId, customerId = null }) => {
  const targetIds = [userId, customerId].filter(Boolean);

  // 1. Check for active/in-flight orders
  const activeOrders = await Order.find({
    customerId: { $in: targetIds },
    $or: [
      { status: { $in: ["pending", "confirmed", "processing", "shipped"] } },
      { cancellationStatus: "pending" },
    ],
  })
    .select("_id orderNumber status cancellationStatus")
    .lean();

  if (activeOrders.length > 0) {
    const orderNumbers = activeOrders.map((o) => o.orderNumber).join(", ");
    throw new AppError(
      `Cannot permanently delete account while orders are in progress (${orderNumbers}). Please wait for fulfillment or cancel them before deletion.`,
      400,
      "ACTIVE_ORDERS_IN_PROGRESS"
    );
  }

  // 2. Check for active return or refund requests
  const activeReturns = await ReturnRequest.find({
    customerId: { $in: targetIds },
    status: {
      $nin: [
        "refunded",
        "exchange_completed",
        "exchange_fulfilled",
        "rejected",
        "cancelled",
      ],
    },
  })
    .select("_id returnNumber status")
    .lean();

  if (activeReturns.length > 0) {
    const returnNumbers = activeReturns.map((r) => r.returnNumber).join(", ");
    throw new AppError(
      `Cannot permanently delete account with active return or refund requests in progress (${returnNumbers}). Please resolve these requests first.`,
      400,
      "ACTIVE_RETURNS_IN_PROGRESS"
    );
  }
};

/**
 * Permanently delete a deactivated customer account and purge personal records,
 * while preserving historical orders, payments, refunds, and financial compliance
 * records in an anonymized state.
 *
 * Strictly enforces the two-step lifecycle:
 * Active Customer -> Deactivated Customer -> Permanently Deleted Customer.
 *
 * @param {Object} params
 * @param {string|mongoose.Types.ObjectId} params.userId
 * @param {string} params.reason - Administrative reason for permanent deletion
 * @param {string|mongoose.Types.ObjectId} params.actorId - Superadmin user ID
 * @param {Object} [params.req] - Express request for audit logging
 * @returns {Promise<Object>} Deletion result
 */
const executeSuperAdminPermanentDeletion = async ({
  userId,
  reason,
  actorId,
  req = null,
}) => {
  if (!mongoose.isValidObjectId(userId)) {
    throw new AppError("Invalid customer user ID", 400, "INVALID_ID");
  }

  const user = await User.findById(userId);
  if (!user) {
    throw new AppError("Customer account not found", 404, "CUSTOMER_NOT_FOUND");
  }

  if (user.role === "super_admin" || (user.roles || []).includes("super_admin")) {
    throw new AppError("Superadmin accounts cannot be deleted", 403, "CANNOT_DELETE_SUPERADMIN");
  }

  if (user.role !== "customer" && !(user.roles || []).includes("customer")) {
    throw new AppError(
      "Only customer accounts can be permanently deleted through this endpoint",
      403,
      "NOT_A_CUSTOMER"
    );
  }

  // Enforce Rule 1: Active customers cannot be permanently deleted
  if (user.isActive && !user.deletedAt) {
    throw new AppError(
      "Active customers cannot be permanently deleted. The customer account must be deactivated first.",
      400,
      "CUSTOMER_NOT_DEACTIVATED"
    );
  }

  const customerDoc = await Customer.findOne({ userId: user._id });
  const customerId = customerDoc?._id || null;

  // Enforce operational eligibility (no orders/returns in progress)
  await validateDeletionEligibility({ userId: user._id, customerId });

  const targetIds = [user._id, customerId].filter(Boolean);

  const performDeletion = async (session = null) => {
    const opts = session ? { session } : {};

    // 1. Order & Financial Anonymization (Option A)
    // Redact personal identifiers; strictly preserve line items, totals, taxes, and tax jurisdiction.
    await Order.updateMany(
      { customerId: { $in: targetIds } },
      {
        $set: {
          "shippingAddress.fullName": "Deleted Customer",
          "shippingAddress.phone": "0000000000",
          "shippingAddress.addressLine1": "Redacted for privacy (Account Deleted)",
          "shippingAddress.addressLine2": "",
          guestEmail: null,
        },
      },
      opts
    );

    // 2. ReturnRequest Anonymization
    await ReturnRequest.updateMany(
      { customerId: { $in: targetIds } },
      {
        $set: {
          "pickupAddress.fullName": "Deleted Customer",
          "pickupAddress.phone": "0000000000",
          "pickupAddress.addressLine1": "Redacted",
          "bankDetails.accountHolderName": "Deleted Customer",
          "bankDetails.accountNumberMasked": "****",
          "bankDetails.upiId": "redacted@upi",
        },
      },
      opts
    );

    // 3. Product Questions Anonymization
    await ProductQuestion.updateMany(
      { $or: [{ userId: user._id }, { customerId: { $in: targetIds } }] },
      {
        $set: {
          userName: "Deleted Customer",
        },
      },
      opts
    );

    // 4. Physical Document Erasure
    await User.deleteOne({ _id: user._id }, opts);
    await Customer.deleteMany({ userId: user._id }, opts);
    await Address.deleteMany({ userId: user._id }, opts);
    await Cart.deleteMany({ customerId: { $in: targetIds } }, opts);
    await Wishlist.deleteMany({ customerId: { $in: targetIds } }, opts);
    await CustomerNotification.deleteMany(
      { $or: [{ userId: user._id }, { customerId: { $in: targetIds } }] },
      opts
    );
    await PaymentMethod.deleteMany({ customerId: { $in: targetIds } }, opts);
    await RewardAccount.deleteMany(
      { $or: [{ userId: user._id }, { customerId: { $in: targetIds } }] },
      opts
    );
    await RewardTransaction.deleteMany({ customerId: { $in: targetIds } }, opts);
    await DigitalEntitlement.deleteMany(
      { $or: [{ userId: user._id }, { customerId: { $in: targetIds } }] },
      opts
    );
    await RefreshToken.deleteMany({ userId: user._id }, opts);
    await Otp.deleteMany(
      { $or: [{ userId: user._id }, { email: user.email }] },
      opts
    );
    await EmailVerificationToken.deleteMany({ userId: user._id }, opts);
    await PasswordResetToken.deleteMany({ userId: user._id }, opts);
  };

  // Execute in replica set transaction if supported, fallback to multi-step execution
  const session = await mongoose.startSession().catch(() => null);
  try {
    if (session) {
      await session.withTransaction(async () => {
        await performDeletion(session);
      });
    } else {
      await performDeletion();
    }
  } finally {
    if (session) {
      await session.endSession().catch(() => {});
    }
  }

  // 5. Record Privacy-Conscious Governance Audit Log (Zero raw PII stored)
  await recordAuditLog({
    actorId,
    targetId: user._id,
    action: "customer.permanently_deleted",
    entityType: "customer",
    beforeState: {
      id: user._id,
      role: user.role,
      isActive: user.isActive,
      deletedAt: user.deletedAt,
    },
    afterState: {
      id: user._id,
      permanentlyDeleted: true,
      deletedAt: new Date(),
      reason,
    },
    reason,
    req,
  });

  return {
    success: true,
    userId: user._id,
    deletedAt: new Date(),
  };
};

module.exports = {
  validateDeletionEligibility,
  executeSuperAdminPermanentDeletion,
};

