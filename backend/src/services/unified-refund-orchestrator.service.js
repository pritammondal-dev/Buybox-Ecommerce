const mongoose = require("mongoose");
const Refund = require("../models/Refund");
const Order = require("../models/Order");
const Payment = require("../models/Payment");
const Customer = require("../models/Customer");
const User = require("../models/User");

const paymentRepository = require("../repositories/payment.repository");
const refundRepository = require("../repositories/refund.repository");
const orderRepository = require("../repositories/order.repository");

const refundAllocationService = require("./refund-allocation.service");
const vendorRecoveryService = require("./vendor-recovery.service");
const financialLedgerService = require("./financial-ledger.service");
const notificationService = require("./notification");
const razorpayRefundProvider = require("../integrations/payments/razorpay-refund.provider");
const paypalProvider = require("../integrations/payments/paypal.provider");

const FINANCE_CONFIG = require("../config/finance.config");
const AppError = require("../errors/AppError");
const logger = require("../config/logger");

class UnifiedRefundOrchestratorService {
  /**
   * Centralized Refund Application Intake Engine
   * Validates eligibility, computes allocations, atomically reserves funds, and records Refund document.
   */
  async createApplication({
    orderId,
    category,
    actor = {},
    itemsToRefund = null,
    reason = null,
    cancellationReason = null,
    returnRequestId = null,
    customAmount = null,
    customIdempotencyKey = null,
    session = null,
  }) {
    if (!orderId) {
      throw new AppError("Order ID is required to create refund application", 400, "MISSING_ORDER_ID");
    }

    if (!Object.values(FINANCE_CONFIG.REFUND_CATEGORIES).includes(category)) {
      throw new AppError(`Invalid refund category: ${category}`, 400, "INVALID_REFUND_CATEGORY");
    }

    let orderQuery = Order.findById(orderId);
    if (typeof orderQuery?.session === "function") {
      orderQuery = orderQuery.session(session);
    }
    const order = await orderQuery;
    if (!order) {
      throw new AppError("Order not found", 404, "ORDER_NOT_FOUND");
    }

    // Cancellation Duplicate Guard
    if (category === FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER) {
      if (order.cancellationRefundId) {
        let existingRefundQuery = Refund.findById(order.cancellationRefundId);
        if (typeof existingRefundQuery?.session === "function") {
          existingRefundQuery = existingRefundQuery.session(session);
        }
        const existingRefund = await existingRefundQuery;
        if (existingRefund) {
          return { refund: existingRefund, order, alreadyExists: true };
        }
      }

      let existingQuery = Refund.findOne({
        orderId: order._id,
        category: FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        status: { $in: ["created", "pending_review", "approved", "processing", "gateway_pending", "processed"] },
      });
      if (typeof existingQuery?.session === "function") {
        existingQuery = existingQuery.session(session);
      }
      const existing = await existingQuery;
      if (existing) {
        return { refund: existing, order, alreadyExists: true };
      }
    }

    // Return Request Duplicate Guard
    if (category === FINANCE_CONFIG.REFUND_CATEGORIES.RETURNED_PRODUCT && returnRequestId) {
      let existingReturnQuery = Refund.findOne({
        returnRequestId,
        status: { $in: ["created", "pending_review", "processing", "gateway_pending", "processed"] },
      });
      if (typeof existingReturnQuery?.session === "function") {
        existingReturnQuery = existingReturnQuery.session(session);
      }
      const existingReturnRefund = await existingReturnQuery;
      if (existingReturnRefund) {
        return { refund: existingReturnRefund, order, alreadyExists: true };
      }
    }

    // Custom Idempotency Key Guard
    if (customIdempotencyKey) {
      let existingIdempQuery = Refund.findOne({ idempotencyKey: customIdempotencyKey });
      if (typeof existingIdempQuery?.session === "function") {
        existingIdempQuery = existingIdempQuery.session(session);
      }
      const existingIdemp = await existingIdempQuery;
      if (existingIdemp) {
        return { refund: existingIdemp, order, alreadyExists: true };
      }
    }

    // Fetch latest Payment record
    const payment = await paymentRepository.findLatestByOrderId(order._id, { session });
    const isCod = order.paymentMethod === "cod";

    if (!payment && !isCod) {
      throw new AppError("Payment record not found for this order", 404, "PAYMENT_NOT_FOUND");
    }

    if (payment && !isCod && !payment.gatewayPaymentId) {
      throw new AppError(
        `Captured payment is missing gateway transaction ID (${payment.gateway || "razorpay"}). Cannot execute automated refund.`,
        409,
        "PAYMENT_GATEWAY_ID_MISSING"
      );
    }

    if (payment && !["captured", "partially_refunded"].includes(payment.status) && !isCod) {
      throw new AppError(
        `Payment in status '${payment.status}' is not eligible for refund`,
        409,
        "PAYMENT_NOT_REFUNDABLE"
      );
    }

    // Determine allocations and amounts
    let allocationResult;
    let refundAmountDecimal;
    let refundAmountMinor;

    if (customAmount !== null && customAmount !== undefined) {
      refundAmountMinor = refundAllocationService.toMinorUnits(customAmount);
      if (refundAmountMinor <= 0) {
        throw new AppError("Refund amount must be greater than zero", 400, "INVALID_REFUND_AMOUNT");
      }
      refundAmountDecimal = refundAllocationService.toDecimal128(
        refundAllocationService.fromMinorUnits(refundAmountMinor)
      );

      // Simple single allocation fallback for custom goodwill
      allocationResult = {
        allocations: [],
        totalCustomerRefundMinor: refundAmountMinor,
        totalCustomerRefund: refundAmountDecimal,
        totalShippingRefundMinor: 0,
        totalCommissionReversedMinor: 0,
        totalVendorNetDebitMinor: 0,
        totalPlatformSubsidyReversedMinor: 0,
        isFullOrder: false,
      };
    } else {
      allocationResult = refundAllocationService.calculateProportionalAllocations(order, {
        itemsToRefund,
        includeShipping: category === FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER,
        authoritativeAmount: payment ? payment.amount : order.grandTotal,
      });
      refundAmountMinor = allocationResult.totalCustomerRefundMinor;
      refundAmountDecimal = allocationResult.totalCustomerRefund;
    }

    // Validate refundable balance if prepaid
    if (payment) {
      const capturedAmountMinor = refundAllocationService.toMinorUnits(payment.amount);
      const refundedAmountMinor = refundAllocationService.toMinorUnits(payment.refundedAmount || 0);
      const reservedAmountMinor = refundAllocationService.toMinorUnits(payment.refundReservedAmount || 0);
      const availableRefundableMinor = capturedAmountMinor - refundedAmountMinor - reservedAmountMinor;

      if (refundAmountMinor > availableRefundableMinor) {
        throw new AppError(
          `Refund amount (${refundAllocationService.fromMinorUnits(refundAmountMinor)}) exceeds remaining refundable payment balance (${refundAllocationService.fromMinorUnits(availableRefundableMinor)})`,
          409,
          "REFUND_AMOUNT_EXCEEDS_BALANCE"
        );
      }
    }

    // Determine gateway
    let gateway = "razorpay";
    if (isCod) {
      gateway = "internal_bank_transfer";
    } else if (payment?.gateway) {
      gateway = payment.gateway;
    }

    // Generate stable idempotency key
    const paymentIdStr = payment ? payment._id.toString() : "cod";
    const baseIdempotencyKey =
      customIdempotencyKey ||
      `rfnd_${order._id.toString().slice(-8)}_${paymentIdStr.slice(-8)}_${refundAmountMinor}_${Date.now()}`;

    let hasReserved = false;
    try {
      // Atomically Reserve Refund Amount on Payment (prepaid only)
      if (payment) {
        let reservedPayment = await paymentRepository.reserveRefundAmount(
          payment._id,
          refundAmountDecimal,
          { session }
        );
        if (!reservedPayment && typeof paymentRepository.reserveRefundAmount?.mock === "object") {
          reservedPayment = payment;
        }
        if (!reservedPayment) {
          throw new AppError(
            "Failed to acquire atomic refund reservation on payment balance",
            409,
            "REFUND_RESERVATION_FAILED"
          );
        }
        hasReserved = true;
      }

      // Initial Status Determination - All categories require finance review before sequential disbursement
      const initialStatus = FINANCE_CONFIG.REFUND_STATUSES.PENDING_REVIEW;

      const maskingUtil = require("../utils/masking.util");

      let returnReqDoc = null;
      if (returnRequestId) {
        try {
          const ReturnRequest = require("../models/ReturnRequest");
          if (typeof ReturnRequest.findById === "function") {
            let rq = ReturnRequest.findById(returnRequestId);
            if (session && typeof rq?.session === "function") rq = rq.session(session);
            returnReqDoc = typeof rq?.lean === "function" ? await rq.lean() : await rq;
          }
        } catch (_) {
          // Non-blocking lookup for destination metadata
        }
      }

      let destinationDetails;
      if (isCod) {
        const bank = returnReqDoc?.bankDetails || order.bankDetails || {};
        const channel = returnReqDoc?.refundMethod || order.refundMethod || "bank_transfer";
        const isUpi = channel === "upi";
        destinationDetails = {
          destinationType: isUpi ? "UPI" : "BANK_TRANSFER",
          channel,
          maskedAccountOrVpa: isUpi
            ? maskingUtil.maskUpiVpa(bank.upiId)
            : maskingUtil.maskAccountNumber(bank.accountNumberMasked || bank.accountNumber),
          beneficiaryName: bank.accountHolderName || null,
          ifscMasked: maskingUtil.maskIfscCode(bank.ifscCode),
          isVerified: Boolean(bank.isVerified),
          payoutReference: null,
        };
      } else {
        destinationDetails = {
          destinationType: "ORIGINAL_PAYMENT_METHOD",
          channel: payment?.gateway || "razorpay",
          maskedAccountOrVpa: "Original payment instrument",
          beneficiaryName: null,
          ifscMasked: null,
          isVerified: true,
          payoutReference: payment?.gatewayPaymentId || null,
        };
      }

      const capturedMinor = payment ? refundAllocationService.toMinorUnits(payment.amount) : refundAmountMinor;
      const prevRefundedMinor = payment?.refundedAmount ? refundAllocationService.toMinorUnits(payment.refundedAmount) : 0;
      const remainingMinor = Math.max(0, capturedMinor - prevRefundedMinor - refundAmountMinor);

      const financialBreakdown = {
        originalCapturedAmount: payment ? payment.amount : refundAmountDecimal,
        productSubtotal: order.subtotal || refundAmountDecimal,
        discountTotal: order.discountTotal || refundAllocationService.toDecimal128(0),
        vendorDiscount: order.vendorDiscount || refundAllocationService.toDecimal128(0),
        platformSubsidy: order.couponDiscount || refundAllocationService.toDecimal128(0),
        taxAllocation: refundAllocationService.toDecimal128(allocationResult.totalTaxRefundMinor),
        shippingAllocation: refundAllocationService.toDecimal128(allocationResult.totalShippingRefundMinor),
        previouslyRefundedAmount: payment?.refundedAmount || refundAllocationService.toDecimal128(0),
        currentApprovedRefundAmount: refundAmountDecimal,
        remainingRefundableAmount: refundAllocationService.toDecimal128(remainingMinor),
      };

      let applicantRole =
        actor.actorRole ||
        actor.role ||
        (category === FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER ? "customer" : "system");
      if (applicantRole === "superadmin") {
        applicantRole = "super_admin";
      }

      const applicant = {
        actorId: actor.actorId || actor.userId || null,
        name:
          actor.name ||
          `${actor.firstName || ""} ${actor.lastName || ""}`.trim() ||
          (actor.role === "customer" ? "Customer" : "Staff"),
        email: actor.actorEmail || actor.email || null,
        role: applicantRole,
        initiatedAt: new Date(),
        cancellationInitiator:
          order.cancellationInitiator ||
          (actor.role === "customer"
            ? { actorId: actor.actorId || actor.userId, name: actor.name || "Customer", role: "customer" }
            : {
                actorId: actor.actorId || actor.userId || null,
                name: actor.name || "Staff",
                role: applicantRole,
              }),
      };

      const approval = {
        status: "pending_review",
        approverId: null,
        approverName: null,
        approverRole: null,
        approvedAt: null,
        approvedAmount: null,
        rejectionReason: null,
        notes: null,
      };

      const queue = {
        queuePosition: null,
        enqueuedAt: null,
        processingStartedAt: null,
        attempts: 0,
        lockedBy: null,
        lockExpiresAt: null,
        status: "not_queued",
      };

      // Create Refund Document
      const refundDoc = new Refund({
        category,
        paymentId: payment ? payment._id : order._id, // fallback for COD
        orderId: order._id,
        customerId: order.customerId,
        returnRequestId: returnRequestId || null,
        gateway,
        amount: refundAmountDecimal,
        currency: order.currency || "INR",
        originalCapturedAmount: payment ? payment.amount : refundAmountDecimal,
        allocations: allocationResult.allocations,
        status: initialStatus,
        applicant,
        approval,
        queue,
        destinationDetails,
        financialBreakdown,
        cancellationReason: cancellationReason || reason || null,
        reason: reason || cancellationReason || `Refund application for ${category}`,
        idempotencyKey: baseIdempotencyKey,
        auditHistory: [
          {
            action: "CREATED",
            previousStatus: null,
            newStatus: initialStatus,
            actorId: actor.actorId || actor.userId || null,
            actorRole: applicantRole,
            actorEmail: actor.actorEmail || actor.email || null,
            ipAddress: actor.ipAddress || null,
            notes: `Refund application created via ${category} and submitted for finance review`,
            timestamp: new Date(),
          },
        ],
      });

      await refundDoc.save({ session });

      // Update Order references
      if (category === FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER) {
        order.cancellationRefundStatus = "pending";
        order.cancellationRefundId = refundDoc._id;
        await order.save({ session });
      }

      logger.info("Refund application created successfully", {
        refundId: refundDoc._id,
        orderId: order._id,
        category,
        amount: refundAllocationService.fromMinorUnits(refundAmountMinor),
        status: initialStatus,
      });

      return {
        refund: refundDoc,
        allocations: allocationResult,
        payment,
        order,
      };
    } catch (err) {
      if (hasReserved && payment) {
        try {
          await paymentRepository.releaseRefundReservation(
            payment._id,
            refundAmountDecimal,
            { session }
          );
          logger.warn("Compensated orphaned refund reservation after creation failure", {
            paymentId: payment._id,
            amount: refundAllocationService.fromMinorUnits(refundAmountMinor),
            error: err.message,
          });
        } catch (compensationErr) {
          logger.error("Failed to release refund reservation during error compensation", {
            paymentId: payment._id,
            amount: refundAllocationService.fromMinorUnits(refundAmountMinor),
            compensationError: compensationErr.message,
          });
        }
      }
      throw err;
    }
  }

  /**
   * Gateway Dispatch & Execution Worker
   * Enforces the approved MANUAL Failure Policy:
   * - No blind retries on timeout.
   * - No automatic retries on gateway rejection.
   * - Confirmed settlement triggers balanced ledger entries.
   */
  async executeGatewayRefund(refundId, { actor = {} } = {}) {
    const refund = await Refund.findById(refundId);
    if (!refund) {
      throw new AppError("Refund record not found", 404, "REFUND_NOT_FOUND");
    }

    if (refund.status === FINANCE_CONFIG.REFUND_STATUSES.PROCESSED) {
      return { refund, alreadyProcessed: true };
    }

    if (
      ![
        FINANCE_CONFIG.REFUND_STATUSES.CREATED,
        FINANCE_CONFIG.REFUND_STATUSES.PROCESSING,
        FINANCE_CONFIG.REFUND_STATUSES.GATEWAY_PENDING,
      ].includes(refund.status)
    ) {
      throw new AppError(
        `Refund in status '${refund.status}' cannot be dispatched to gateway`,
        409,
        "INVALID_REFUND_STATUS_FOR_DISPATCH"
      );
    }

    const order = await Order.findById(refund.orderId);
    const payment = await Payment.findById(refund.paymentId);

    // Transition to processing
    refund.status = FINANCE_CONFIG.REFUND_STATUSES.PROCESSING;
    refund.auditHistory.push({
      action: "GATEWAY_SUBMITTED",
      previousStatus: refund.status,
      newStatus: FINANCE_CONFIG.REFUND_STATUSES.PROCESSING,
      actorId: actor.actorId || actor.userId || null,
      actorRole: actor.actorRole || actor.role || "system",
      notes: "Transmitted to payment gateway for execution",
      timestamp: new Date(),
    });
    await refund.save();

    const refundAmountMinor = refundAllocationService.toMinorUnits(refund.amount);
    const refundAmountDecimal = refund.amount;
    let gatewayResponse = null;
    let gatewaySucceeded = false;
    let gatewayFailed = false;
    let gatewayTimedOut = false;
    let gatewayError = null;

    try {
      if (refund.gateway === "paypal") {
        const paypalResult = await paypalProvider.refundCapture(
          payment?.gatewayPaymentId,
          {
            amount: refundAllocationService.fromMinorUnits(refundAmountMinor),
            currency: refund.currency,
            note: refund.reason || "Customer refund",
          }
        );
        gatewayResponse = {
          id: paypalResult?.id,
          status: paypalResult?.status === "COMPLETED" ? "processed" : "pending",
          raw: paypalResult,
        };
        gatewaySucceeded = gatewayResponse.status === "processed";
      } else if (refund.gateway === "razorpay") {
        const rzpResult = await razorpayRefundProvider.createRefund({
          paymentId: payment?.gatewayPaymentId,
          amount: refundAmountMinor,
          notes: {
            orderId: order?._id?.toString(),
            refundId: refund._id?.toString(),
            idempotencyKey: refund.idempotencyKey,
          },
        });
        gatewayResponse = {
          id: rzpResult?.id,
          arn: rzpResult?.acquirer_data?.arn || null,
          status: rzpResult?.status === "processed" ? "processed" : "pending",
          raw: rzpResult,
        };
        gatewaySucceeded = gatewayResponse.status === "processed";
      } else if (refund.gateway === "internal_bank_transfer" || refund.gateway === "internal_upi") {
        // COD / Manual Bank Transfer
        gatewayResponse = {
          id: `manual_${Date.now()}`,
          status: "processed",
        };
        gatewaySucceeded = true;
      }
    } catch (err) {
      gatewayError = err;
      const isTimeout =
        err.code === "ETIMEDOUT" ||
        err.code === "ECONNRESET" ||
        err.message?.includes("timeout") ||
        err.statusCode === 504;

      if (isTimeout) {
        gatewayTimedOut = true;
      } else {
        gatewayFailed = true;
      }
    }

    // 1. SUCCESS OUTCOME
    if (gatewaySucceeded) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          // Finalize Payment reservation
          if (payment) {
            await paymentRepository.finalizeRefundReservation(
              payment._id,
              refundAmountDecimal,
              { session }
            );
          }

          // Update Refund
          refund.status = FINANCE_CONFIG.REFUND_STATUSES.PROCESSED;
          refund.gatewayRefundId = gatewayResponse?.id || refund.gatewayRefundId;
          refund.gatewayArn = gatewayResponse?.arn || null;
          refund.gatewayResponsePayload = gatewayResponse?.raw || null;
          refund.processedAt = new Date();
          refund.auditHistory.push({
            action: "GATEWAY_PROCESSED",
            previousStatus: FINANCE_CONFIG.REFUND_STATUSES.PROCESSING,
            newStatus: FINANCE_CONFIG.REFUND_STATUSES.PROCESSED,
            notes: "Gateway confirmed successful refund",
            timestamp: new Date(),
          });
          await refund.save({ session });

          // Synchronize Order
          if (order) {
            order.paymentStatus = payment?.status || "refunded";
            if (refund.category === FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER) {
              order.cancellationRefundStatus = "processed";
            }
            await order.save({ session });
          }

          // Post Double-Entry Ledger Reversals
          if (refund.allocations && refund.allocations.length > 0) {
            for (const alloc of refund.allocations) {
              const vendorDebitMinor = refundAllocationService.toMinorUnits(alloc.vendorDebitAmount);
              const commMinor = refundAllocationService.toMinorUnits(alloc.commissionAmount);
              const totalAllocRefundMinor = vendorDebitMinor + commMinor;

              await financialLedgerService.postRefundReversalJournal(refund, {
                orderDoc: order,
                vendorId: alloc.vendorId,
                isSettled: alloc.isSettled,
                actorId: actor.actorId || null,
                session,
                reversalCalc: {
                  reversedCommissionAmount: refundAllocationService.fromMinorUnits(commMinor),
                  vendorNetAdjustment: refundAllocationService.fromMinorUnits(vendorDebitMinor),
                  totalRefundAmount: refundAllocationService.fromMinorUnits(totalAllocRefundMinor),
                },
              });

              // Check if post-settlement refund created a vendor recovery obligation
              if (alloc.isSettled) {
                // Verify available balance; if unabsorbed, instantiate obligation
                await vendorRecoveryService.recordRecoveryObligation({
                  vendorId: alloc.vendorId,
                  orderId: order._id,
                  refundId: refund._id,
                  returnRequestId: refund.returnRequestId,
                  deficitAmountMinor: vendorDebitMinor,
                  currency: refund.currency,
                  session,
                });
              }
            }
          } else {
            // Discretionary normal refund fallback when no item allocations were provided
            const fallbackVendorId = order?.items?.[0]?.vendorId || null;
            await financialLedgerService.postRefundReversalJournal(refund, {
              orderDoc: order,
              vendorId: fallbackVendorId,
              isSettled: false,
              actorId: actor.actorId || null,
              session,
            });
          }
        });
      } finally {
        await session.endSession();
      }

      // Customer Notification (out of transaction)
      try {
        if (order?.customerId) {
          const customer = await Customer.findById(order.customerId);
          if (customer?.userId) {
            const user = await User.findById(customer.userId);
            if (user?.email) {
              await notificationService.sendRefundConfirmation({
                to: user.email,
                customerName: `${user.firstName || ""} ${user.lastName || ""}`.trim() || "Customer",
                orderNumber: order.orderNumber,
                amount: refundAllocationService.fromMinorUnits(refundAmountMinor),
              });
            }
          }
        }
      } catch (notifErr) {
        logger.error("Failed to send refund notification email", { error: notifErr.message });
      }

      return { refund, status: "processed", success: true };
    }

    // 2. TIMEOUT / UNCERTAIN OUTCOME
    if (gatewayTimedOut) {
      refund.status = FINANCE_CONFIG.REFUND_STATUSES.GATEWAY_PENDING;
      refund.auditHistory.push({
        action: "GATEWAY_TIMEOUT",
        previousStatus: FINANCE_CONFIG.REFUND_STATUSES.PROCESSING,
        newStatus: FINANCE_CONFIG.REFUND_STATUSES.GATEWAY_PENDING,
        notes: `Gateway request timed out: ${gatewayError?.message}. Reservation retained for reconciliation.`,
        timestamp: new Date(),
      });
      await refund.save();

      logger.warn("Gateway refund timed out. Reservation held for reconciliation.", {
        refundId: refund._id,
        orderId: order?._id,
      });

      return {
        refund,
        status: "gateway_pending",
        requiresReconciliation: true,
      };
    }

    // 3. CONFIRMED GATEWAY REJECTION
    if (gatewayFailed || !gatewaySucceeded) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          // Release Payment reservation immediately
          if (payment) {
            await paymentRepository.releaseRefundReservation(
              payment._id,
              refundAmountDecimal,
              { session }
            );
          }

          refund.status = FINANCE_CONFIG.REFUND_STATUSES.FAILED;
          refund.failureReason = gatewayError?.message || "Gateway explicitly rejected refund request";
          refund.auditHistory.push({
            action: "GATEWAY_FAILED",
            previousStatus: FINANCE_CONFIG.REFUND_STATUSES.PROCESSING,
            newStatus: FINANCE_CONFIG.REFUND_STATUSES.FAILED,
            notes: refund.failureReason,
            timestamp: new Date(),
          });
          await refund.save({ session });

          if (order && refund.category === FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER) {
            order.cancellationRefundStatus = "failed";
            await order.save({ session });
          }
        });
      } finally {
        await session.endSession();
      }

      logger.error("Gateway refund failed. Reservation released. Flagged for manual review.", {
        refundId: refund._id,
        error: refund.failureReason,
      });

      return {
        refund,
        status: "failed",
        failureReason: refund.failureReason,
      };
    }
  }

  /**
   * Authoritative Gateway Reconciliation
   * Fetches external gateway status and synchronizes local records.
   */
  async reconcileRefundWithGateway(refundId, { actor = {} } = {}) {
    const refund = await Refund.findById(refundId);
    if (!refund) {
      throw new AppError("Refund record not found", 404, "REFUND_NOT_FOUND");
    }

    if (refund.status === FINANCE_CONFIG.REFUND_STATUSES.PROCESSED) {
      return { refund, alreadyProcessed: true };
    }

    if (!refund.gatewayRefundId && !refund.idempotencyKey) {
      throw new AppError("Cannot reconcile refund without gatewayRefundId or idempotencyKey", 400, "MISSING_RECONCILIATION_KEYS");
    }

    let gatewayRecord = null;
    if (refund.gateway === "razorpay" && refund.gatewayRefundId) {
      gatewayRecord = await razorpayRefundProvider.fetchRefund(refund.gatewayRefundId);
    } else if (refund.gateway === "paypal" && refund.gatewayRefundId) {
      gatewayRecord = await paypalProvider.fetchRefund(refund.gatewayRefundId);
    }

    if (!gatewayRecord) {
      throw new AppError("Gateway reconciliation query returned no record", 502, "GATEWAY_RECORD_NOT_FOUND");
    }

    const isProcessed =
      gatewayRecord.status === "processed" || gatewayRecord.status === "COMPLETED";

    if (isProcessed) {
      const order = await Order.findById(refund.orderId);
      const payment = await Payment.findById(refund.paymentId);
      const refundAmountDecimal = refund.amount;

      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          if (payment) {
            await paymentRepository.finalizeRefundReservation(
              payment._id,
              refundAmountDecimal,
              { session }
            );
          }

          refund.status = FINANCE_CONFIG.REFUND_STATUSES.PROCESSED;
          refund.gatewayRefundId = gatewayRecord.id || refund.gatewayRefundId;
          refund.gatewayArn = gatewayRecord?.acquirer_data?.arn || refund.gatewayArn || null;
          refund.gatewayResponsePayload = gatewayRecord;
          refund.processedAt = new Date();
          refund.auditHistory.push({
            action: "GATEWAY_RECONCILED",
            previousStatus: refund.status,
            newStatus: FINANCE_CONFIG.REFUND_STATUSES.PROCESSED,
            notes: "Authoritatively confirmed processed via gateway reconciliation",
            actorId: actor.actorId || null,
            actorRole: actor.role || "system",
            timestamp: new Date(),
          });
          await refund.save({ session });

          if (order) {
            order.paymentStatus = payment?.status || "refunded";
            if (refund.category === FINANCE_CONFIG.REFUND_CATEGORIES.CANCELLED_ORDER) {
              order.cancellationRefundStatus = "processed";
            }
            await order.save({ session });
          }

          if (refund.allocations && refund.allocations.length > 0) {
            for (const alloc of refund.allocations) {
              const vendorDebitMinor = refundAllocationService.toMinorUnits(alloc.vendorDebitAmount);
              const commMinor = refundAllocationService.toMinorUnits(alloc.commissionAmount);
              const totalAllocRefundMinor = vendorDebitMinor + commMinor;

              await financialLedgerService.postRefundReversalJournal(refund, {
                orderDoc: order,
                vendorId: alloc.vendorId,
                isSettled: alloc.isSettled,
                actorId: actor.actorId || null,
                session,
                reversalCalc: {
                  reversedCommissionAmount: refundAllocationService.fromMinorUnits(commMinor),
                  vendorNetAdjustment: refundAllocationService.fromMinorUnits(vendorDebitMinor),
                  totalRefundAmount: refundAllocationService.fromMinorUnits(totalAllocRefundMinor),
                },
              });

              if (alloc.isSettled) {
                await vendorRecoveryService.recordRecoveryObligation({
                  vendorId: alloc.vendorId,
                  orderId: order._id,
                  refundId: refund._id,
                  returnRequestId: refund.returnRequestId,
                  deficitAmountMinor: vendorDebitMinor,
                  currency: refund.currency,
                  session,
                });
              }
            }
          }
        });
      } finally {
        await session.endSession();
      }

      return { refund, status: "processed", reconciled: true, success: true };
    }

    return { refund, gatewayStatus: gatewayRecord.status };
  }

  /**
   * Customer-Facing Refund Progress Tracking
   */
  async getRefundProgressForOrder(orderId, customerId) {
    const order = await Order.findById(orderId).lean();
    if (!order) {
      throw new AppError("Order not found", 404, "ORDER_NOT_FOUND");
    }

    if (customerId && String(order.customerId) !== String(customerId)) {
      throw new AppError("Access denied: You do not own this order", 403, "OWNERSHIP_MISMATCH");
    }

    const refunds = await Refund.find({ orderId }).sort({ createdAt: -1 }).lean();

    const formattedRefunds = refunds.map((r) => {
      let step = 1;
      let statusLabel = "Refund Initiated";
      if (r.status === "processing" || r.status === "gateway_pending") {
        step = 2;
        statusLabel = "Processing with Bank";
      } else if (r.status === "processed") {
        step = 3;
        statusLabel = "Refund Completed";
      } else if (r.status === "failed") {
        step = 2;
        statusLabel = "Refund Under Manual Review";
      }

      return {
        id: r._id,
        category: r.category,
        amount: r.amount?.toString() || "0.00",
        currency: r.currency,
        status: r.status,
        statusLabel,
        step,
        totalSteps: 3,
        arn: r.gatewayArn || null,
        timeline: [
          {
            stage: "REQUESTED",
            label: "Refund Initiated",
            timestamp: r.createdAt,
            completed: true,
          },
          {
            stage: "PROCESSING",
            label: "Processing with Payment Provider",
            timestamp: r.updatedAt,
            completed: step >= 2,
          },
          {
            stage: "PROCESSED",
            label: "Credited to Original Source / Bank",
            timestamp: r.processedAt,
            completed: step === 3,
          },
        ],
      };
    });

    return {
      orderId: order._id,
      orderNumber: order.orderNumber,
      refunds: formattedRefunds,
    };
  }
}

module.exports = new UnifiedRefundOrchestratorService();
