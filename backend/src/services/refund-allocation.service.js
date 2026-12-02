const mongoose = require("mongoose");
const AppError = require("../errors/AppError");

const toMinorUnits = (val) => {
  if (val === null || val === undefined) return 0;
  const num = Number(val?.toString ? val.toString() : String(val));
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
};

const fromMinorUnits = (minor) => {
  return (Number(minor || 0) / 100).toFixed(2);
};

const toDecimal128 = (val) => {
  const normalized = Number(val || 0);
  return mongoose.Types.Decimal128.fromString(normalized.toFixed(2));
};

/**
 * Distributes an integer total across items proportionally using the
 * Largest Remainder Method (Hare-Niemeyer) to prevent rounding leakage.
 */
const distributeWithLargestRemainder = (totalMinor, weights) => {
  if (totalMinor === 0 || weights.length === 0) {
    return weights.map(() => 0);
  }

  const sumWeights = weights.reduce((acc, w) => acc + w, 0);
  if (sumWeights === 0) {
    const share = Math.floor(totalMinor / weights.length);
    const rem = totalMinor % weights.length;
    return weights.map((_, i) => (i < rem ? share + 1 : share));
  }

  const rawShares = weights.map((w) => (w * totalMinor) / sumWeights);
  const floors = rawShares.map((r) => Math.floor(r));
  let allocated = floors.reduce((acc, f) => acc + f, 0);
  let remainder = totalMinor - allocated;

  const remaindersWithIndex = rawShares.map((r, i) => ({
    index: i,
    remainder: r - floors[i],
  }));

  remaindersWithIndex.sort((a, b) => b.remainder - a.remainder);

  for (let i = 0; i < remainder; i++) {
    floors[remaindersWithIndex[i % remaindersWithIndex.length].index] += 1;
  }

  return floors;
};

/**
 * Authoritative Proportional Multi-Vendor Refund Allocation Engine
 *
 * Implements Phase 2.1 Specification:
 * 1. Line-item price, discounts, GST, subsidies, and commissions.
 * 2. Proportional partial quantity scaling.
 * 3. Largest Remainder Rounding (guarantees exact paisa balancing).
 * 4. Multi-vendor isolation.
 */
const calculateProportionalAllocations = (
  orderDoc,
  {
    itemsToRefund = null,
    includeShipping = null,
    isSettled = false,
    authoritativeAmount = null,
  } = {}
) => {
  if (!orderDoc || !Array.isArray(orderDoc.items) || orderDoc.items.length === 0) {
    throw new AppError("Order has no items to allocate refunds", 400, "ORDER_ITEMS_EMPTY");
  }

  // 1. Determine targets
  const itemSelectionMap = new Map();
  if (Array.isArray(itemsToRefund) && itemsToRefund.length > 0) {
    for (const reqItem of itemsToRefund) {
      const idStr = String(reqItem.orderItemId || reqItem._id || reqItem.id);
      itemSelectionMap.set(idStr, Number(reqItem.quantity || 1));
    }
  }

  const isFullOrder = itemSelectionMap.size === 0;

  // 2. Shipping calculation: Full order refunds include 100% shipping
  const orderShippingMinor = toMinorUnits(orderDoc.shippingTotal || orderDoc.shippingAmount || 0);
  const shouldIncludeShipping = includeShipping !== null ? Boolean(includeShipping) : isFullOrder;
  const shippingRefundMinor = shouldIncludeShipping ? orderShippingMinor : 0;

  // 3. Process each item
  const rawItemCalculations = [];

  for (const item of orderDoc.items) {
    const itemIdStr = String(item._id || item.id);
    const orderQty = Number(item.quantity || 1);

    let refundQty = 0;
    if (isFullOrder) {
      refundQty = orderQty;
    } else if (itemSelectionMap.has(itemIdStr)) {
      refundQty = Math.min(orderQty, Math.max(1, itemSelectionMap.get(itemIdStr)));
    }

    if (refundQty <= 0) continue;

    const unitPriceMinor = toMinorUnits(item.unitPrice || 0);
    const lineTotalMinor = toMinorUnits(item.lineTotal || (unitPriceMinor * orderQty) / 100);
    const itemTaxMinor = toMinorUnits(
      item.taxTotal || item.taxDetails?.taxAmount || item.taxDetails?.taxTotal || 0
    );
    const itemDiscountMinor = toMinorUnits(item.discountTotal || 0);

    const pricingMode =
      item.taxDetails?.pricingMode ||
      orderDoc.taxSnapshot?.pricingMode ||
      orderDoc.pricingMode ||
      (item.taxDetails?.taxAmount && !item.itemCustomerPaidTotal ? "tax_exclusive" : "tax_inclusive");
    const isInclusive = pricingMode === "tax_inclusive";

    // Platform subsidy vs Vendor discount
    let platformSubsidyMinor = 0;
    if (item.isPromotional && item.fundingSource === "platform") {
      const unitSubsidy = toMinorUnits(item.promotionDiscountAmount || 0);
      platformSubsidyMinor = unitSubsidy * refundQty;
    }

    // Commission snapshot rate
    let commissionRate = 0.10;
    if (item.commissionSnapshot?.commissionRate !== undefined && item.commissionSnapshot?.commissionRate !== null) {
      commissionRate = Number(item.commissionSnapshot.commissionRate.toString());
    } else if (item.commissionRate !== undefined && item.commissionRate !== null) {
      commissionRate = Number(item.commissionRate.toString());
    }

    // Scale to refund quantity
    const quantityRatio = refundQty / orderQty;
    const scaledTaxMinor = Math.round(itemTaxMinor * quantityRatio);

    let itemCustomerPaidFullMinor;
    let fullTaxableBaseMinor;

    if (item.itemCustomerPaidTotal !== undefined && item.itemCustomerPaidTotal !== null) {
      itemCustomerPaidFullMinor = Math.max(0, toMinorUnits(item.itemCustomerPaidTotal) - platformSubsidyMinor);
      fullTaxableBaseMinor = Math.max(0, itemCustomerPaidFullMinor - itemTaxMinor);
    } else if (isInclusive) {
      itemCustomerPaidFullMinor = Math.max(0, lineTotalMinor - itemDiscountMinor - platformSubsidyMinor);
      fullTaxableBaseMinor = Math.max(0, lineTotalMinor - itemDiscountMinor - itemTaxMinor);
    } else {
      // tax_exclusive: customer pays lineTotal (net base) plus tax
      const netBaseMinor = Math.max(0, lineTotalMinor - itemDiscountMinor);
      itemCustomerPaidFullMinor = Math.max(0, netBaseMinor + itemTaxMinor - platformSubsidyMinor);
      fullTaxableBaseMinor = netBaseMinor;
    }

    const scaledCustomerPaidMinor = Math.round(itemCustomerPaidFullMinor * quantityRatio);
    const scaledTaxableBaseMinor = Math.round(fullTaxableBaseMinor * quantityRatio);

    rawItemCalculations.push({
      item,
      orderItemId: item._id,
      vendorId: item.vendorId,
      sku: item.sku || "",
      quantity: refundQty,
      unitPriceMinor,
      commissionRate,
      rawCustomerPaidMinor: scaledCustomerPaidMinor,
      rawTaxMinor: scaledTaxMinor,
      rawTaxableBaseMinor: scaledTaxableBaseMinor,
      platformSubsidyMinor,
      itemIsSettled: isSettled || Boolean(item.settlementId),
    });
  }

  if (rawItemCalculations.length === 0) {
    throw new AppError("No eligible items selected for refund allocation", 400, "NO_ITEMS_SELECTED");
  }

  // 4. Calculate total allocated customer refund
  let totalItemRefundMinor = rawItemCalculations.reduce(
    (acc, it) => acc + it.rawCustomerPaidMinor,
    0
  );
  let totalCustomerRefundMinor = totalItemRefundMinor + shippingRefundMinor;

  // Harmonize with authoritative amount if full order
  const authoritativeTargetMinor =
    authoritativeAmount !== null && authoritativeAmount !== undefined
      ? toMinorUnits(authoritativeAmount)
      : orderDoc.grandTotal
      ? toMinorUnits(orderDoc.grandTotal)
      : null;

  if (isFullOrder && authoritativeTargetMinor !== null && authoritativeTargetMinor > 0) {
    const diffMinor = authoritativeTargetMinor - totalCustomerRefundMinor;
    if (diffMinor !== 0 && rawItemCalculations.length > 0) {
      const weights = rawItemCalculations.map((c) => Math.max(1, c.rawCustomerPaidMinor));
      const adjustments = distributeWithLargestRemainder(Math.abs(diffMinor), weights);
      const sign = diffMinor > 0 ? 1 : -1;
      adjustments.forEach((adj, idx) => {
        rawItemCalculations[idx].rawCustomerPaidMinor += sign * adj;
        const baseAdj = Math.round(
          (adj * rawItemCalculations[idx].rawTaxableBaseMinor) /
            Math.max(1, rawItemCalculations[idx].rawCustomerPaidMinor)
        );
        rawItemCalculations[idx].rawTaxableBaseMinor = Math.max(
          0,
          rawItemCalculations[idx].rawTaxableBaseMinor + sign * baseAdj
        );
      });
      totalCustomerRefundMinor = authoritativeTargetMinor;
    }
  }

  // 5. Build allocations with exact double-entry splits
  const allocations = rawItemCalculations.map((calc) => {
    const customerRefundMinor = calc.rawCustomerPaidMinor;
    const commissionReversedMinor = Math.round(calc.rawTaxableBaseMinor * calc.commissionRate);
    const vendorNetDebitMinor = Math.max(
      0,
      customerRefundMinor - commissionReversedMinor - calc.platformSubsidyMinor
    );

    return {
      vendorId: calc.vendorId,
      orderItemId: calc.orderItemId,
      sku: calc.sku,
      quantity: calc.quantity,
      itemPrice: toDecimal128(fromMinorUnits(calc.unitPriceMinor)),
      commissionRateSnapshot: toDecimal128(calc.commissionRate),
      commissionAmount: toDecimal128(fromMinorUnits(commissionReversedMinor)),
      vendorDebitAmount: toDecimal128(fromMinorUnits(vendorNetDebitMinor)),
      customerRefundAmount: toDecimal128(fromMinorUnits(customerRefundMinor)),
      isSettled: calc.itemIsSettled,
      minorUnits: {
        customerRefundMinor,
        taxRefundMinor: calc.rawTaxMinor,
        commissionReversedMinor,
        vendorNetDebitMinor,
        platformSubsidyReversedMinor: calc.platformSubsidyMinor,
      },
    };
  });

  const totalCommissionReversedMinor = allocations.reduce(
    (acc, a) => acc + a.minorUnits.commissionReversedMinor,
    0
  );
  const totalVendorNetDebitMinor = allocations.reduce(
    (acc, a) => acc + a.minorUnits.vendorNetDebitMinor,
    0
  );
  const totalPlatformSubsidyReversedMinor = allocations.reduce(
    (acc, a) => acc + a.minorUnits.platformSubsidyReversedMinor,
    0
  );

  return {
    allocations,
    totalCustomerRefundMinor,
    totalCustomerRefund: toDecimal128(fromMinorUnits(totalCustomerRefundMinor)),
    totalShippingRefundMinor: shippingRefundMinor,
    totalShippingRefund: toDecimal128(fromMinorUnits(shippingRefundMinor)),
    totalCommissionReversedMinor,
    totalCommissionReversed: toDecimal128(fromMinorUnits(totalCommissionReversedMinor)),
    totalVendorNetDebitMinor,
    totalVendorNetDebit: toDecimal128(fromMinorUnits(totalVendorNetDebitMinor)),
    totalPlatformSubsidyReversedMinor,
    isFullOrder,
  };
};

module.exports = {
  toMinorUnits,
  fromMinorUnits,
  toDecimal128,
  distributeWithLargestRemainder,
  calculateProportionalAllocations,
};
