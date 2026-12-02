const mongoose = require("mongoose");
const refundAllocationService = require("../src/services/refund-allocation.service");

describe("Refund Allocation Engine & Hare-Niemeyer Rounding", () => {
  it("converts amounts between major and minor integer units accurately", () => {
    expect(refundAllocationService.toMinorUnits("1499.00")).toBe(149900);
    expect(refundAllocationService.toMinorUnits(14.99)).toBe(1499);
    expect(refundAllocationService.toMinorUnits("0.05")).toBe(5);
    expect(refundAllocationService.toMinorUnits(null)).toBe(0);

    expect(refundAllocationService.fromMinorUnits(149900)).toBe("1499.00");
    expect(refundAllocationService.fromMinorUnits(5)).toBe("0.05");
  });

  it("distributes integer values with Hare-Niemeyer Largest Remainder method without penny leakage", () => {
    // Total 100 paise distributed among 3 equal shares of 33.333... paise
    // Largest remainder must allocate: [34, 33, 33] -> sum = 100
    const totalMinor = 100;
    const weights = [1, 1, 1];
    const shares = refundAllocationService.distributeWithLargestRemainder(totalMinor, weights);

    expect(shares.reduce((a, b) => a + b, 0)).toBe(totalMinor);
    expect(shares).toEqual([34, 33, 33]);
  });

  it("calculates exact proportional allocations for a multi-vendor order", () => {
    const vendor1Id = new mongoose.Types.ObjectId();
    const vendor2Id = new mongoose.Types.ObjectId();

    const mockOrder = {
      _id: new mongoose.Types.ObjectId(),
      orderNumber: "BB-TEST-ALLOC-01",
      currency: "INR",
      shippingAmount: mongoose.Types.Decimal128.fromString("100.00"),
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId: vendor1Id,
          sku: "SKU-V1-01",
          quantity: 2,
          unitPrice: mongoose.Types.Decimal128.fromString("500.00"),
          price: mongoose.Types.Decimal128.fromString("1000.00"),
          taxAmount: mongoose.Types.Decimal128.fromString("180.00"),
          itemCustomerPaidTotal: mongoose.Types.Decimal128.fromString("1000.00"),
          commissionRate: mongoose.Types.Decimal128.fromString("0.10"),
          settlementId: null, // pre-settlement
        },
        {
          _id: new mongoose.Types.ObjectId(),
          vendorId: vendor2Id,
          sku: "SKU-V2-01",
          quantity: 1,
          unitPrice: mongoose.Types.Decimal128.fromString("800.00"),
          price: mongoose.Types.Decimal128.fromString("800.00"),
          taxAmount: mongoose.Types.Decimal128.fromString("144.00"),
          itemCustomerPaidTotal: mongoose.Types.Decimal128.fromString("800.00"),
          commissionRate: mongoose.Types.Decimal128.fromString("0.15"),
          settlementId: new mongoose.Types.ObjectId(), // post-settlement
        },
      ],
    };

    const result = refundAllocationService.calculateProportionalAllocations(mockOrder, {
      includeShipping: true,
    });

    expect(result.allocations.length).toBe(2);

    // Sum of item refunds + shipping must equal totalCustomerRefundMinor
    const itemRefundSum = result.allocations.reduce(
      (sum, a) => sum + refundAllocationService.toMinorUnits(a.customerRefundAmount),
      0
    );
    expect(itemRefundSum + result.totalShippingRefundMinor).toBe(result.totalCustomerRefundMinor);

    // Total customer refund: 1000 + 800 + 100 shipping = 1900.00
    expect(result.totalCustomerRefundMinor).toBe(190000);

    // Verify vendor 1 allocation (pre-settlement, 10% commission on 1000 = 100 comm reversed, 900 debit)
    const alloc1 = result.allocations.find((a) => a.vendorId.toString() === vendor1Id.toString());
    expect(alloc1.isSettled).toBe(false);
    expect(refundAllocationService.toMinorUnits(alloc1.commissionAmount)).toBe(10000);
    expect(refundAllocationService.toMinorUnits(alloc1.vendorDebitAmount)).toBe(90000);

    // Verify vendor 2 allocation (post-settlement, 15% commission on 800 = 120 comm reversed, 680 debit)
    const alloc2 = result.allocations.find((a) => a.vendorId.toString() === vendor2Id.toString());
    expect(alloc2.isSettled).toBe(true);
    expect(refundAllocationService.toMinorUnits(alloc2.commissionAmount)).toBe(12000);
    expect(refundAllocationService.toMinorUnits(alloc2.vendorDebitAmount)).toBe(68000);

    // Mathematical invariant check
    const totalDebitAndComm = result.allocations.reduce(
      (sum, a) =>
        sum +
        refundAllocationService.toMinorUnits(a.commissionAmount) +
        refundAllocationService.toMinorUnits(a.vendorDebitAmount),
      0
    );
    expect(totalDebitAndComm).toBe(itemRefundSum);
  });

  it("handles partial line-item refund with quantity scaling", () => {
    const vendorId = new mongoose.Types.ObjectId();
    const itemId = new mongoose.Types.ObjectId();

    const mockOrder = {
      _id: new mongoose.Types.ObjectId(),
      items: [
        {
          _id: itemId,
          vendorId,
          sku: "SKU-PARTIAL",
          quantity: 4,
          unitPrice: mongoose.Types.Decimal128.fromString("250.00"),
          price: mongoose.Types.Decimal128.fromString("1000.00"),
          itemCustomerPaidTotal: mongoose.Types.Decimal128.fromString("1000.00"),
          commissionRate: mongoose.Types.Decimal128.fromString("0.10"),
        },
      ],
    };

    // Refund only 1 out of 4 items
    const result = refundAllocationService.calculateProportionalAllocations(mockOrder, {
      itemsToRefund: [{ orderItemId: itemId, quantity: 1 }],
      includeShipping: false,
    });

    expect(result.allocations.length).toBe(1);
    expect(refundAllocationService.toMinorUnits(result.totalCustomerRefund)).toBe(25000); // 250.00
    expect(refundAllocationService.toMinorUnits(result.allocations[0].commissionAmount)).toBe(2500); // 25.00
    expect(refundAllocationService.toMinorUnits(result.allocations[0].vendorDebitAmount)).toBe(22500); // 225.00
  });
});
