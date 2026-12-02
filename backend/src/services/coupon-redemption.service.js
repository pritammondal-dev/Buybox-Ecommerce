const mongoose = require("mongoose");

const couponRepository = require("../repositories/coupon.repository");
const couponRedemptionRepository = require("../repositories/coupon-redemption.repository");
const AppError = require("../errors/AppError");

let redisClient = null;
try {
  redisClient = require("../config/redis");
} catch {
  // Optional Redis dependency in decoupled test runs
}

/**
 * Checks whether an active coupon migration or maintenance gate is asserted.
 * Supports dual-layer checking: Redis distributed lock key and MongoDB _migration_locks document.
 *
 * @returns {Promise<boolean>}
 */
const isCouponMigrationLockActive = async () => {
  try {
    // 1. Check Redis distributed maintenance lock
    if (redisClient && (redisClient.status === "ready" || redisClient.status === "connect")) {
      const lockVal = await redisClient.get("lock:maintenance:coupon-migration");
      if (lockVal) return true;
    }

    // 2. Check MongoDB durable migration lock
    if (mongoose.connection && mongoose.connection.readyState === 1 && mongoose.connection.db) {
      const lockDoc = await mongoose.connection.db.collection("_migration_locks").findOne({
        _id: "coupon_redemption_migration",
        active: true,
        expiresAt: { $gt: new Date() },
      });
      if (lockDoc) return true;
    }
  } catch {
    // Fail-open for standard operations if lock check throws unexpected network error
  }
  return false;
};

const redeemCoupon = async ({
  couponId,
  customerId,
  orderId,
  session = null,
}) => {
  // Application-level maintenance gate: prevent concurrent redemption writes during migrations
  if (await isCouponMigrationLockActive()) {
    throw new AppError(
      "Coupon redemptions are temporarily paused for database maintenance. Please retry in a few moments.",
      503,
      "COUPON_REDEMPTION_MAINTENANCE"
    );
  }

  if (!mongoose.isValidObjectId(couponId)) {
    throw new AppError(
      "Invalid coupon ID",
      400,
      "INVALID_COUPON_ID"
    );
  }

  if (!mongoose.isValidObjectId(customerId)) {
    throw new AppError(
      "Invalid customer ID",
      400,
      "INVALID_CUSTOMER_ID"
    );
  }

  if (!mongoose.isValidObjectId(orderId)) {
    throw new AppError(
      "Invalid order ID",
      400,
      "INVALID_ORDER_ID"
    );
  }

  const coupon =
    await couponRepository.findById(
      couponId,
      { session }
    );

  if (!coupon) {
    throw new AppError(
      "Coupon not found",
      404,
      "COUPON_NOT_FOUND"
    );
  }

  if (
    !coupon.isActive ||
    coupon.status !== "active"
  ) {
    throw new AppError(
      "Coupon is inactive",
      400,
      "COUPON_INACTIVE"
    );
  }

  const now = new Date();

  if (now < coupon.startsAt) {
    throw new AppError(
      "Coupon is not active yet",
      400,
      "COUPON_NOT_STARTED"
    );
  }

  if (now > coupon.expiresAt) {
    throw new AppError(
      "Coupon has expired",
      400,
      "COUPON_EXPIRED"
    );
  }

  /*
   * An order can only have one coupon redemption.
   */
  const existingOrderRedemption =
    await couponRedemptionRepository.findByOrderId(
      orderId,
      { session }
    );

  if (existingOrderRedemption) {
    if (
      existingOrderRedemption.couponId.toString() ===
      couponId.toString()
    ) {
      return existingOrderRedemption;
    }

    throw new AppError(
      "Order already has a coupon redemption",
      409,
      "ORDER_COUPON_ALREADY_REDEEMED"
    );
  }

  /*
   * Resolve an available atomic redemption slot for this customer.
   */
  let allocatedSlot = 1;
  if (
    coupon.perCustomerLimit !== null &&
    coupon.perCustomerLimit !== undefined
  ) {
    const usedSlots =
      await couponRedemptionRepository.findActiveSlotsByCouponAndCustomer(
        couponId,
        customerId,
        { session }
      );

    if (usedSlots.length >= coupon.perCustomerLimit) {
      throw new AppError(
        "Customer coupon usage limit has been reached",
        409,
        "CUSTOMER_COUPON_LIMIT_REACHED"
      );
    }

    let freeSlot = null;
    for (let slot = 1; slot <= coupon.perCustomerLimit; slot++) {
      if (!usedSlots.includes(slot)) {
        freeSlot = slot;
        break;
      }
    }

    if (freeSlot === null) {
      throw new AppError(
        "Customer coupon usage limit has been reached",
        409,
        "CUSTOMER_COUPON_LIMIT_REACHED"
      );
    }

    allocatedSlot = freeSlot;
  } else {
    const usedSlots =
      await couponRedemptionRepository.findActiveSlotsByCouponAndCustomer(
        couponId,
        customerId,
        { session }
      );
    allocatedSlot = usedSlots.length > 0 ? Math.max(...usedSlots) + 1 : 1;
  }

  /*
   * Atomically consume one global coupon usage.
   *
   * If the limit is reached, the repository returns null.
   * Because this runs inside the checkout transaction,
   * any redemption changes are rolled back as well.
   */
  const updatedCoupon =
    await couponRepository.incrementUsage(
      couponId,
      { session }
    );

  if (!updatedCoupon) {
    throw new AppError(
      "Coupon usage limit has been reached",
      409,
      "COUPON_USAGE_LIMIT_REACHED"
    );
  }

  /*
   * Record the redemption linked specifically to this order and atomic customer slot.
   */
  try {
    const redemption =
      await couponRedemptionRepository.create(
        {
          couponId,
          customerId,
          orderId,
          redemptionSlot: allocatedSlot,
          redemptionCount: 1,
        },
        { session }
      );

    return redemption;
  } catch (error) {
    // If running outside a session, rollback the global usage increment
    if (!session) {
      try {
        await couponRepository.decrementUsage(couponId);
      } catch {
        // Non-blocking cleanup
      }
    }

    /*
     * Duplicate key on orderId or (couponId, customerId, redemptionSlot)
     */
    if (error?.code === 11000) {
      if (error?.keyPattern?.orderId || error?.message?.includes("orderId")) {
        throw new AppError(
          "Order already has a coupon redemption",
          409,
          "ORDER_COUPON_ALREADY_REDEEMED"
        );
      }

      throw new AppError(
        "Customer coupon usage limit has been reached",
        409,
        "CUSTOMER_COUPON_LIMIT_REACHED"
      );
    }

    throw error;
  }
};

const getCustomerRedemptions = async (
  customerId
) => {
  if (!mongoose.isValidObjectId(customerId)) {
    throw new AppError(
      "Invalid customer ID",
      400,
      "INVALID_CUSTOMER_ID"
    );
  }

  return couponRedemptionRepository.findByCustomerId(
    customerId
  );
};

const getCouponRedemptions = async (
  couponId
) => {
  if (!mongoose.isValidObjectId(couponId)) {
    throw new AppError(
      "Invalid coupon ID",
      400,
      "INVALID_COUPON_ID"
    );
  }

  return couponRedemptionRepository.findByCouponId(
    couponId
  );
};

module.exports = {
  redeemCoupon,
  getCustomerRedemptions,
  getCouponRedemptions,
  isCouponMigrationLockActive,
};
