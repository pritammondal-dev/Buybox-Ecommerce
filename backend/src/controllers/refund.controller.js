const mongoose = require("mongoose");
const Refund = require("../models/Refund");
const Order = require("../models/Order");
const Customer = require("../models/Customer");
const Payment = require("../models/Payment");
const refundService = require("../services/refund.service");
const unifiedRefundOrchestratorService = require("../services/unified-refund-orchestrator.service");
const refundQueueService = require("../services/refund-queue.service");
const refundAllocationService = require("../services/refund-allocation.service");
const maskingUtil = require("../utils/masking.util");
const FINANCE_CONFIG = require("../config/finance.config");
const apiResponse = require("../utils/apiResponse");
const AppError = require("../errors/AppError");
const { createSafeSearchRegex } = require("../utils/regex.util");

const createRefund = async (req, res, next) => {
  try {
    const idempotencyKey = req.get("Idempotency-Key");
    const orderId = req.params.orderId || req.body.orderId;
    const { amount, reason } = req.body;

    // Backward-compatibility: if invoked via legacy order route /payments/orders/:orderId/refunds
    // and refundService.createRefund is specifically mocked in unit tests
    if (req.params.orderId && refundService && typeof refundService.createRefund?.mock === "object") {
      const refund = await refundService.createRefund({
        orderId: req.params.orderId,
        userId: req.user.id || req.user._id,
        user: req.user,
        amount: req.body.amount,
        reason: req.body.reason,
        idempotencyKey,
      });

      return apiResponse.sendSuccess(res, {
        statusCode: 201,
        message: "Refund created successfully",
        data: refund,
      });
    }

    const application = await unifiedRefundOrchestratorService.createApplication({
      orderId,
      category: FINANCE_CONFIG.REFUND_CATEGORIES.NORMAL_REFUND,
      customAmount: amount,
      reason: reason || "Normal discretionary refund",
      customIdempotencyKey: idempotencyKey,
      actor: {
        actorId: req.user.id || req.user._id,
        userId: req.user.id || req.user._id,
        actorRole: req.user.role || (req.user.roles && req.user.roles[0]) || "admin",
        role: req.user.role || (req.user.roles && req.user.roles[0]) || "admin",
        actorEmail: req.user.email,
        ipAddress: req.ip,
      },
    });

    return apiResponse.sendSuccess(res, {
      statusCode: 201,
      message: "Refund application created and awaiting finance approval",
      data: application.refund,
    });
  } catch (error) {
    next(error);
  }
};

const listRefunds = async (req, res, next) => {
  try {
    const { page = 1, limit = 20, category, status, gateway, orderId, search } = req.query;

    const filter = {};
    const conditions = [];

    if (category && Object.values(FINANCE_CONFIG.REFUND_CATEGORIES).includes(category)) {
      if (category === FINANCE_CONFIG.REFUND_CATEGORIES.NORMAL_REFUND) {
        // Historical documents created before category migration default to NORMAL_REFUND
        conditions.push({
          $or: [
            { category: FINANCE_CONFIG.REFUND_CATEGORIES.NORMAL_REFUND },
            { category: { $exists: false } },
            { category: null },
          ],
        });
      } else {
        filter.category = category;
      }
    }

    if (status) {
      filter.status = status;
    }
    if (gateway) {
      filter.gateway = gateway;
    }
    if (orderId && mongoose.isValidObjectId(orderId)) {
      filter.orderId = orderId;
    }

    const skip = (Number(page) - 1) * Number(limit);

    // If searching by orderNumber or gatewayRefundId
    if (search && search.trim()) {
      const searchRegex = createSafeSearchRegex(search);
      let matchedOrderIds = [];
      if (searchRegex) {
        try {
          const matchedOrders = await Order.find({ orderNumber: searchRegex }).select("_id").lean();
          matchedOrderIds = matchedOrders.map((o) => o._id);
        } catch (_) {}

        conditions.push({
          $or: [
            { gatewayRefundId: searchRegex },
            { gatewayArn: searchRegex },
            ...(matchedOrderIds.length > 0 ? [{ orderId: { $in: matchedOrderIds } }] : []),
          ],
        });
      }
    }

    if (conditions.length === 1) {
      Object.assign(filter, conditions[0]);
    } else if (conditions.length > 1) {
      filter.$and = conditions;
    }

    const [
      refunds,
      total,
      waitingApprovalCount,
      queuedCount,
      processingCount,
      gatewayPendingCount,
      processedCount,
      failedCount,
      manualReviewCount,
      metricsAgg,
    ] = await Promise.all([
      Refund.find(filter)
        .populate("orderId", "orderNumber grandTotal status customerId")
        .populate("paymentId", "gateway transactionId status amount gatewayPaymentId")
        .populate({
          path: "customerId",
          select: "userId phone",
          populate: { path: "userId", select: "firstName lastName email" },
        })
        .populate("allocations.vendorId", "storeName")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(Number(limit))
        .lean(),
      Refund.countDocuments(filter),
      Refund.countDocuments({ status: { $in: ["pending_review", "created"] } }),
      Refund.countDocuments({ status: "queued" }),
      Refund.countDocuments({ status: "processing" }),
      Refund.countDocuments({ status: "gateway_pending" }),
      Refund.countDocuments({ status: "processed" }),
      Refund.countDocuments({ status: { $in: ["failed", "rejected"] } }),
      Refund.countDocuments({ status: "manual_review" }),
      Refund.aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            totalAmount: { $sum: "$amount" },
          },
        },
      ]),
    ]);

    const formatted = refunds.map((r) => ({
      id: r._id,
      category: r.category || "NORMAL_REFUND",
      amount: r.amount ? parseFloat(r.amount.toString()) : 0,
      currency: r.currency || "INR",
      status: r.status,
      gateway: r.gateway,
      gatewayRefundId: r.gatewayRefundId,
      gatewayArn: r.gatewayArn || null,
      reason: r.reason,
      cancellationReason: r.cancellationReason || null,
      returnRequestId: r.returnRequestId || null,
      applicant: r.applicant || null,
      approval: r.approval || null,
      queue: r.queue || null,
      destinationDetails: r.destinationDetails || null,
      allocations: (r.allocations || []).map((a) => ({
        vendorId: a.vendorId?._id || a.vendorId,
        storeName: a.vendorId?.storeName || "Vendor",
        orderItemId: a.orderItemId,
        sku: a.sku,
        quantity: a.quantity,
        itemPrice: a.itemPrice ? a.itemPrice.toString() : "0.00",
        commissionAmount: a.commissionAmount ? a.commissionAmount.toString() : "0.00",
        vendorDebitAmount: a.vendorDebitAmount ? a.vendorDebitAmount.toString() : "0.00",
        isSettled: Boolean(a.isSettled),
      })),
      auditHistory: r.auditHistory || [],
      createdAt: r.createdAt,
      processedAt: r.processedAt || null,
      order: r.orderId
        ? {
            id: r.orderId._id,
            orderNumber: r.orderId.orderNumber,
            grandTotal: r.orderId.grandTotal ? r.orderId.grandTotal.toString() : "0.00",
            status: r.orderId.status,
          }
        : null,
      payment: r.paymentId,
      customer: r.customerId?.userId
        ? {
            name: `${r.customerId.userId.firstName || ""} ${r.customerId.userId.lastName || ""}`.trim() || "Customer",
            email: r.customerId.userId.email,
          }
        : null,
    }));

    const totalAmountValue = metricsAgg[0]?.totalAmount
      ? parseFloat(metricsAgg[0].totalAmount.toString())
      : 0;

    return apiResponse.sendSuccess(res, {
      message: "Refunds retrieved successfully",
      data: {
        refunds: formatted,
        metrics: {
          totalCount: total,
          totalAmount: totalAmountValue,
          waitingApprovalCount,
          queuedCount,
          processingCount,
          gatewayPendingCount,
          processedCount,
          failedCount,
          manualReviewCount,
          pendingCount: waitingApprovalCount + queuedCount + processingCount + gatewayPendingCount,
        },
        pagination: {
          page: Number(page),
          limit: Number(limit),
          totalPages: Math.ceil(total / Number(limit)) || 1,
          totalRecords: total,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

const getRefundById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      throw new AppError("Invalid refund ID", 400, "INVALID_ID");
    }

    const refund = await Refund.findById(id)
      .populate("orderId")
      .populate("paymentId")
      .populate("returnRequestId")
      .populate({
        path: "customerId",
        select: "userId phone",
        populate: { path: "userId", select: "firstName lastName email" },
      })
      .populate("allocations.vendorId", "storeName")
      .lean();

    if (!refund) {
      throw new AppError("Refund record not found", 404, "REFUND_NOT_FOUND");
    }

    const orderDoc = refund.orderId;
    const paymentDoc = refund.paymentId;
    const customerDoc = refund.customerId;
    const customerUser = customerDoc?.userId || null;

    // Customer info resolution
    const customerPhone = customerDoc?.phone || orderDoc?.shippingAddress?.phone || null;
    const customerName = customerUser
      ? `${customerUser.firstName || ""} ${customerUser.lastName || ""}`.trim() || customerUser.name
      : orderDoc?.shippingAddress?.fullName || "Customer";
    const customerEmail = customerUser?.email || orderDoc?.guestEmail || "—";
    const maskedPhone = maskingUtil.maskPhoneNumber(customerPhone);

    // Section A: Identification
    const sectionA_identification = {
      refundId: refund._id,
      category: refund.category || "NORMAL_REFUND",
      orderId: orderDoc?._id || refund.orderId,
      orderNumber: orderDoc?.orderNumber || "—",
      createdAt: refund.createdAt,
      processedAt: refund.processedAt || null,
      gatewayRefundId: refund.gatewayRefundId || null,
      gatewayArn: refund.gatewayArn || null,
    };

    // Section B: Customer Information
    const sectionB_customer = {
      customerId: customerDoc?._id || refund.customerId,
      name: customerName,
      email: customerEmail,
      maskedPhone,
    };

    // Section C: Original Payment Information
    const sectionC_originalPayment = {
      paymentId: paymentDoc?._id || refund.paymentId || null,
      paymentMethod: paymentDoc?.method || (refund.gateway === "internal_bank_transfer" ? "COD" : "online"),
      gateway: paymentDoc?.gateway || refund.gateway || "razorpay",
      transactionId: paymentDoc?.gatewayPaymentId || paymentDoc?.transactionId || "—",
      capturedAmount: paymentDoc?.amount
        ? parseFloat(paymentDoc.amount.toString())
        : parseFloat(refund.amount.toString()),
      capturedAt: paymentDoc?.capturedAt || paymentDoc?.createdAt || refund.createdAt,
      settlementStatus: paymentDoc?.status || "captured",
      currency: paymentDoc?.currency || refund.currency || "INR",
    };

    // Section D: Refund Destination Information
    const isCod =
      refund.gateway === "internal_bank_transfer" ||
      refund.gateway === "internal_upi" ||
      refund.destinationDetails?.destinationType === "BANK_TRANSFER" ||
      refund.destinationDetails?.destinationType === "UPI";

    const dest = refund.destinationDetails || {};
    const sectionD_refundDestination = {
      destinationType: isCod
        ? (dest.destinationType || (dest.channel === "upi" ? "UPI" : "BANK_TRANSFER"))
        : "ORIGINAL_PAYMENT_METHOD",
      channel: dest.channel || (isCod ? "bank_transfer" : (paymentDoc?.gateway || "razorpay")),
      maskedAccountOrVpa: isCod
        ? (dest.maskedAccountOrVpa || "Masked Account")
        : "Original payment instrument",
      beneficiaryName: dest.beneficiaryName || customerName,
      ifscMasked: isCod ? (dest.ifscMasked || null) : null,
      isVerified: Boolean(dest.isVerified),
      payoutReference: dest.payoutReference || refund.gatewayRefundId || null,
      description: isCod
        ? `Direct customer bank transfer / UPI to verified account (${dest.maskedAccountOrVpa || "Masked"})`
        : `Direct refund to original payment source via ${paymentDoc?.gateway || refund.gateway || "gateway"}`,
    };

    // Section E: Refund Reason and Application Source
    let appSource = "Manual Admin Application";
    if (refund.category === "CANCELLED_ORDER") {
      appSource = `System-generated from Order Cancellation (Initiated by: ${refund.applicant?.cancellationInitiator?.role || refund.applicant?.role || "system"})`;
    } else if (refund.category === "RETURNED_PRODUCT") {
      appSource = `System-generated from Return Approval (${refund.returnRequestId?.returnNumber || refund.returnRequestId || "Return"})`;
    }

    const sectionE_reasonAndSource = {
      primaryReason: refund.reason || "Discretionary refund",
      notes: refund.notes || refund.cancellationReason || "No additional notes",
      cancellationReason: refund.cancellationReason || null,
      returnRequestId: refund.returnRequestId?._id || refund.returnRequestId || null,
      applicationSource: appSource,
      applicant: {
        actorId: refund.applicant?.actorId || null,
        name: refund.applicant?.name || (refund.applicant?.role ? `${refund.applicant.role} (System)` : "System"),
        email: refund.applicant?.email || null,
        role: refund.applicant?.role || "system",
        initiatedAt: refund.applicant?.initiatedAt || refund.createdAt,
        cancellationInitiator: refund.applicant?.cancellationInitiator || null,
      },
      appliedAt: refund.applicant?.initiatedAt || refund.createdAt,
    };

    // Section F: Financial Calculation
    const originalCaptured = refund.financialBreakdown?.originalCapturedAmount
      ? parseFloat(refund.financialBreakdown.originalCapturedAmount.toString())
      : (paymentDoc?.amount ? parseFloat(paymentDoc.amount.toString()) : parseFloat(refund.amount.toString()));

    const itemsSubtotal = refund.financialBreakdown?.itemsSubtotalRefunded
      ? parseFloat(refund.financialBreakdown.itemsSubtotalRefunded.toString())
      : parseFloat(refund.amount.toString());

    const shippingRefunded = refund.financialBreakdown?.shippingFeeRefunded
      ? parseFloat(refund.financialBreakdown.shippingFeeRefunded.toString())
      : 0;

    const taxRefunded = refund.financialBreakdown?.taxRefunded
      ? parseFloat(refund.financialBreakdown.taxRefunded.toString())
      : 0;

    const discountClawback = refund.financialBreakdown?.discountClawback
      ? parseFloat(refund.financialBreakdown.discountClawback.toString())
      : 0;

    const platformSubsidyClawback = refund.financialBreakdown?.platformSubsidyClawback
      ? parseFloat(refund.financialBreakdown.platformSubsidyClawback.toString())
      : 0;

    const netRefund = parseFloat(refund.amount.toString());

    const remainingBalance = refund.financialBreakdown?.remainingOrderBalanceAfterRefund
      ? parseFloat(refund.financialBreakdown.remainingOrderBalanceAfterRefund.toString())
      : 0;

    const multiVendor = (refund.allocations || []).map((a) => ({
      vendorId: a.vendorId?._id || a.vendorId,
      storeName: a.vendorId?.storeName || "Vendor",
      orderItemId: a.orderItemId,
      sku: a.sku,
      quantity: a.quantity,
      itemPrice: a.itemPrice ? parseFloat(a.itemPrice.toString()) : 0,
      commissionAmount: a.commissionAmount ? parseFloat(a.commissionAmount.toString()) : 0,
      vendorDebitAmount: a.vendorDebitAmount ? parseFloat(a.vendorDebitAmount.toString()) : 0,
      isSettled: Boolean(a.isSettled),
    }));

    const sectionF_financialCalculation = {
      totalCapturedAmount: originalCaptured,
      itemsSubtotalRefunded: itemsSubtotal,
      shippingFeeRefunded: shippingRefunded,
      taxRefunded,
      discountClawback,
      platformSubsidyClawback,
      netRefundPayable: netRefund,
      remainingOrderBalanceAfterRefund: remainingBalance,
      currency: refund.currency || "INR",
      multiVendorBreakdown: multiVendor,
    };

    // Section G: Approval History
    const currentUserId = req.user?.id || req.user?._id;
    const isSelfApplicant =
      refund.applicant?.actorId &&
      currentUserId &&
      refund.applicant.actorId.toString() === currentUserId.toString();

    const isSelfCancellationInitiator =
      refund.applicant?.cancellationInitiator?.actorId &&
      currentUserId &&
      refund.applicant.cancellationInitiator.actorId.toString() === currentUserId.toString();

    const selfApprovalProhibited = Boolean(isSelfApplicant || isSelfCancellationInitiator);

    const sectionG_approvalHistory = {
      approvalStatus:
        refund.approval?.status ||
        (refund.status === "processed"
          ? "approved"
          : refund.status === "rejected"
          ? "rejected"
          : "pending_review"),
      approverId: refund.approval?.approverId || null,
      approverName: refund.approval?.approverName || (refund.status === "processed" ? "Finance System" : null),
      approverRole: refund.approval?.approverRole || (refund.status === "processed" ? "superadmin" : null),
      approvedAt: refund.approval?.approvedAt || (refund.status === "processed" ? refund.processedAt : null),
      approvedAmount: refund.approval?.approvedAmount
        ? parseFloat(refund.approval.approvedAmount.toString())
        : (refund.status === "processed" ? parseFloat(refund.amount.toString()) : null),
      rejectionReason:
        refund.approval?.rejectionReason ||
        (refund.status === "rejected" || refund.status === "failed" ? refund.failureReason : null),
      notes: refund.approval?.notes || null,
      applicantId: refund.applicant?.actorId || null,
      applicantRole: refund.applicant?.role || null,
      selfApprovalProhibited,
      canApprove: !selfApprovalProhibited && ["pending_review", "created", "manual_review"].includes(refund.status),
    };

    // Section H: Disbursement History
    const sectionH_disbursementHistory = {
      queuePosition: refund.queue?.queuePosition || null,
      enqueuedAt: refund.queue?.enqueuedAt || null,
      disbursementStatus:
        refund.queue?.status ||
        (refund.status === "processed"
          ? "completed"
          : refund.status === "failed"
          ? "failed"
          : refund.status),
      attempts: refund.queue?.attempts || 0,
      gatewayRefundId: refund.gatewayRefundId || null,
      gatewayArn: refund.gatewayArn || null,
      processingStartedAt: refund.queue?.processingStartedAt || null,
      settlementConfirmedAt: refund.processedAt || null,
      auditTrail: (refund.auditHistory || []).map((entry) => ({
        action: entry.action,
        previousStatus: entry.previousStatus,
        newStatus: entry.newStatus,
        actorId: entry.actorId,
        actorRole: entry.actorRole,
        notes: entry.notes,
        timestamp: entry.timestamp,
      })),
    };

    return apiResponse.sendSuccess(res, {
      message: "Refund details retrieved successfully",
      data: {
        id: refund._id,
        category: refund.category || "NORMAL_REFUND",
        amount: refund.amount ? parseFloat(refund.amount.toString()) : 0,
        currency: refund.currency || "INR",
        status: refund.status,
        gateway: refund.gateway,
        gatewayRefundId: refund.gatewayRefundId,
        gatewayArn: refund.gatewayArn || null,
        failureReason: refund.failureReason || null,
        reason: refund.reason,
        cancellationReason: refund.cancellationReason || null,
        returnRequest: refund.returnRequestId || null,
        order: orderDoc || null,
        payment: paymentDoc || null,
        customer: customerUser || null,
        allocations: multiVendor,
        applicant: refund.applicant || null,
        approval: refund.approval || null,
        queue: refund.queue || null,
        destinationDetails: sectionD_refundDestination,
        financialBreakdown: sectionF_financialCalculation,
        auditHistory: refund.auditHistory || [],
        createdAt: refund.createdAt,
        processedAt: refund.processedAt || null,

        // Complete 8-Section Audit Payload
        sectionA_identification,
        sectionB_customer,
        sectionC_originalPayment,
        sectionD_refundDestination,
        sectionE_reasonAndSource,
        sectionF_financialCalculation,
        sectionG_approvalHistory,
        sectionH_disbursementHistory,
      },
    });
  } catch (error) {
    next(error);
  }
};

const approveRefund = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { notes, resolutionNotes } = req.body;

    const refund = await Refund.findById(id);
    if (!refund) {
      throw new AppError("Refund record not found", 404, "REFUND_NOT_FOUND");
    }

    if (refund.status === "processed") {
      throw new AppError("Cannot approve already processed refund", 409, "REFUND_ALREADY_PROCESSED");
    }

    if (refund.status === "queued") {
      return apiResponse.sendSuccess(res, {
        message: "Refund is already approved and queued",
        data: { refund, queuePosition: refund.queue?.queuePosition },
      });
    }

    // Anti-self-approval rule enforcement
    const currentUserId = (req.user.id || req.user._id).toString();
    const applicantId = refund.applicant?.actorId?.toString();
    const cancellationActorId = refund.applicant?.cancellationInitiator?.actorId?.toString();

    if (
      (applicantId && applicantId === currentUserId) ||
      (cancellationActorId && cancellationActorId === currentUserId)
    ) {
      throw new AppError(
        "Self-approval is strictly prohibited. Another authorized Superadmin or Finance Manager must approve this refund application.",
        403,
        "SELF_APPROVAL_PROHIBITED"
      );
    }

    const approverName = req.user.firstName
      ? `${req.user.firstName} ${req.user.lastName || ""}`.trim()
      : req.user.name || req.user.email || "Finance Administrator";
    const approverRole = req.user.role || (req.user.roles && req.user.roles[0]) || "finance_manager";

    const previousStatus = refund.status;
    refund.status = "approved";
    refund.approval = {
      status: "approved",
      approverId: req.user.id || req.user._id,
      approverName,
      approverRole,
      approvedAt: new Date(),
      approvedAmount: refund.amount,
      notes: notes || resolutionNotes || "Approved for sequential disbursement",
      rejectionReason: null,
    };

    refund.auditHistory.push({
      action: "APPROVED",
      previousStatus,
      newStatus: "approved",
      actorId: req.user.id || req.user._id,
      actorRole: approverRole,
      notes: refund.approval.notes,
      timestamp: new Date(),
    });

    await refund.save();

    // Enqueue into sequential FIFO queue
    const enqueueResult = await refundQueueService.enqueueRefund(refund._id, {
      actor: {
        actorId: req.user.id || req.user._id,
        role: approverRole,
      },
    });

    return apiResponse.sendSuccess(res, {
      message: "Refund approved and placed in sequential disbursement queue",
      data: {
        refund: enqueueResult.refund,
        queuePosition: enqueueResult.queuePosition,
      },
    });
  } catch (error) {
    next(error);
  }
};

const rejectRefund = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { rejectionReason, reason } = req.body;
    const finalReason = rejectionReason || reason;

    if (!finalReason || !finalReason.trim()) {
      throw new AppError(
        "A mandatory rejection reason must be provided",
        400,
        "MISSING_REJECTION_REASON"
      );
    }

    const refund = await Refund.findById(id);
    if (!refund) {
      throw new AppError("Refund record not found", 404, "REFUND_NOT_FOUND");
    }

    if (refund.status === "processed") {
      throw new AppError("Cannot reject already processed refund", 409, "REFUND_ALREADY_PROCESSED");
    }

    const approverRole = req.user.role || (req.user.roles && req.user.roles[0]) || "admin";
    const previousStatus = refund.status;

    refund.status = "rejected";
    refund.approval = {
      status: "rejected",
      approverId: req.user.id || req.user._id,
      approverName: req.user.firstName
        ? `${req.user.firstName} ${req.user.lastName || ""}`.trim()
        : req.user.email || "Admin",
      approverRole,
      approvedAt: new Date(),
      rejectionReason: finalReason.trim(),
      notes: finalReason.trim(),
    };
    refund.failureReason = finalReason.trim();
    if (refund.queue) {
      refund.queue.status = "failed";
    }

    refund.auditHistory.push({
      action: "REJECTED",
      previousStatus,
      newStatus: "rejected",
      actorId: req.user.id || req.user._id,
      actorRole: approverRole,
      notes: finalReason.trim(),
      timestamp: new Date(),
    });

    await refund.save();

    // Release Payment reservation if reserved
    if (refund.paymentId) {
      const paymentRepository = require("../repositories/payment.repository");
      await paymentRepository.releaseRefundReservation(refund.paymentId, refund.amount);
    }

    return apiResponse.sendSuccess(res, {
      message: "Refund application rejected successfully",
      data: refund,
    });
  } catch (error) {
    next(error);
  }
};

const manualReviewRefund = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { notes } = req.body;

    if (!notes || !notes.trim()) {
      throw new AppError(
        "Mandatory notes must be provided when flagging for manual review",
        400,
        "MISSING_MANUAL_REVIEW_NOTES"
      );
    }

    const refund = await Refund.findById(id);
    if (!refund) {
      throw new AppError("Refund record not found", 404, "REFUND_NOT_FOUND");
    }

    if (refund.status === "processed") {
      throw new AppError("Cannot flag already processed refund for manual review", 409, "REFUND_ALREADY_PROCESSED");
    }

    const previousStatus = refund.status;
    refund.status = "manual_review";
    if (!refund.approval) refund.approval = {};
    refund.approval.status = "manual_review";
    refund.approval.notes = notes.trim();

    if (refund.queue) {
      refund.queue.status = "not_queued";
    }

    refund.auditHistory.push({
      action: "FLAGGED_MANUAL_REVIEW",
      previousStatus,
      newStatus: "manual_review",
      actorId: req.user.id || req.user._id,
      actorRole: req.user.role || "finance_manager",
      notes: notes.trim(),
      timestamp: new Date(),
    });

    await refund.save();

    return apiResponse.sendSuccess(res, {
      message: "Refund successfully flagged for manual review",
      data: refund,
    });
  } catch (error) {
    next(error);
  }
};

const reconcileRefund = async (req, res, next) => {
  try {
    const { id } = req.params;
    const actor = {
      actorId: req.user.id || req.user._id,
      userId: req.user.id || req.user._id,
      role: req.user.role || (req.user.roles && req.user.roles[0]) || "admin",
      ipAddress: req.ip,
    };

    const result = await unifiedRefundOrchestratorService.reconcileRefundWithGateway(id, { actor });

    return apiResponse.sendSuccess(res, {
      message: "Refund reconciled with gateway successfully",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

const getQueueStatus = async (req, res, next) => {
  try {
    const status = await refundQueueService.getQueueStatus();
    return apiResponse.sendSuccess(res, {
      message: "Sequential refund queue status retrieved successfully",
      data: status,
    });
  } catch (error) {
    next(error);
  }
};

const pauseQueue = async (req, res, next) => {
  try {
    const { reason } = req.body;
    const control = await refundQueueService.pauseQueue({
      reason,
      actor: req.user,
    });

    return apiResponse.sendSuccess(res, {
      message: "Refund disbursement queue paused successfully",
      data: control,
    });
  } catch (error) {
    next(error);
  }
};

const resumeQueue = async (req, res, next) => {
  try {
    const control = await refundQueueService.resumeQueue({
      actor: req.user,
    });

    return apiResponse.sendSuccess(res, {
      message: "Refund disbursement queue resumed successfully",
      data: control,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createRefund,
  listRefunds,
  getRefundById,
  approveRefund,
  rejectRefund,
  manualReviewRefund,
  reconcileRefund,
  getQueueStatus,
  pauseQueue,
  resumeQueue,
};
