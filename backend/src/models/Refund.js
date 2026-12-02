const mongoose = require("mongoose");
const { Schema } = mongoose;

const refundAllocationSchema = new Schema(
  {
    vendorId: {
      type: Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
      index: true,
    },
    orderItemId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    sku: {
      type: String,
      default: null,
      trim: true,
    },
    quantity: {
      type: Number,
      default: 1,
      min: 1,
    },
    itemPrice: {
      type: Schema.Types.Decimal128,
      required: true,
    },
    commissionRateSnapshot: {
      type: Schema.Types.Decimal128,
      required: true,
    },
    commissionAmount: {
      type: Schema.Types.Decimal128,
      required: true,
    },
    vendorDebitAmount: {
      type: Schema.Types.Decimal128,
      required: true,
    },
    isSettled: {
      type: Boolean,
      default: false,
    },
  },
  { _id: false }
);

const refundAuditEntrySchema = new Schema(
  {
    action: {
      type: String,
      required: true,
    },
    previousStatus: {
      type: String,
      default: null,
    },
    newStatus: {
      type: String,
      required: true,
    },
    actorId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    actorRole: {
      type: String,
      default: "system",
      trim: true,
    },
    actorEmail: {
      type: String,
      default: null,
      trim: true,
    },
    ipAddress: {
      type: String,
      default: null,
      trim: true,
    },
    notes: {
      type: String,
      default: null,
      maxlength: 1000,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const refundSchema = new Schema(
  {
    // Mandatory 3-Category Distinction
    category: {
      type: String,
      required: true,
      enum: ["CANCELLED_ORDER", "RETURNED_PRODUCT", "NORMAL_REFUND"],
      default: "NORMAL_REFUND",
      index: true,
    },

    paymentId: {
      type: Schema.Types.ObjectId,
      ref: "Payment",
      required: true,
      index: true,
    },

    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      index: true,
    },

    customerId: {
      type: Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      index: true,
    },

    returnRequestId: {
      type: Schema.Types.ObjectId,
      ref: "ReturnRequest",
      default: null,
      index: true,
    },

    gateway: {
      type: String,
      required: true,
      enum: ["razorpay", "paypal", "internal_bank_transfer", "internal_upi"],
      default: "razorpay",
      index: true,
    },

    gatewayRefundId: {
      type: String,
      default: null,
      trim: true,
      index: true,
    },

    gatewayArn: {
      type: String,
      default: null,
      trim: true,
    },

    amount: {
      type: Schema.Types.Decimal128,
      required: true,
      min: 0.01,
    },

    currency: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      minlength: 3,
      maxlength: 3,
      default: "INR",
    },

    originalCapturedAmount: {
      type: Schema.Types.Decimal128,
      default: null,
    },

    allocations: [refundAllocationSchema],

    status: {
      type: String,
      required: true,
      enum: [
        "created",
        "pending",          // Backward compatibility
        "pending_review",   // Awaiting dual-key financial approval (e.g. COD / return / cancellation)
        "approved",         // Approved by Superadmin / Finance Manager
        "queued",           // Placed in sequential disbursement FIFO queue
        "processing",       // Worker executing gateway/bank payout
        "gateway_pending",  // Timeout under reconciliation
        "processed",        // Confirmed settled
        "failed",           // Gateway rejected
        "manual_review",    // Flagged for financial controller intervention
        "rejected",         // Administratively rejected
        "cancelled",        // Cancelled before execution
      ],
      default: "pending_review",
      index: true,
    },

    applicant: {
      actorId: {
        type: Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      name: {
        type: String,
        default: null,
        trim: true,
      },
      email: {
        type: String,
        default: null,
        trim: true,
      },
      role: {
        type: String,
        enum: ["customer", "vendor", "admin", "superadmin", "super_admin", "system", "manager", "support"],
        default: "system",
      },
      initiatedAt: {
        type: Date,
        default: Date.now,
      },
      cancellationInitiator: {
        actorId: {
          type: Schema.Types.ObjectId,
          ref: "User",
          default: null,
        },
        name: {
          type: String,
          default: null,
        },
        role: {
          type: String,
          default: null,
        },
      },
    },

    approval: {
      status: {
        type: String,
        enum: ["pending_review", "approved", "rejected", "manual_review"],
        default: "pending_review",
        index: true,
      },
      approverId: {
        type: Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      approverName: {
        type: String,
        default: null,
        trim: true,
      },
      approverRole: {
        type: String,
        default: null,
        trim: true,
      },
      approvedAt: {
        type: Date,
        default: null,
      },
      approvedAmount: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      rejectionReason: {
        type: String,
        default: null,
        trim: true,
        maxlength: 1000,
      },
      notes: {
        type: String,
        default: null,
        trim: true,
        maxlength: 1000,
      },
    },

    queue: {
      queuePosition: {
        type: Number,
        default: null,
        index: true,
      },
      enqueuedAt: {
        type: Date,
        default: null,
        index: true,
      },
      processingStartedAt: {
        type: Date,
        default: null,
      },
      attempts: {
        type: Number,
        default: 0,
      },
      lockedBy: {
        type: String,
        default: null,
      },
      lockExpiresAt: {
        type: Date,
        default: null,
      },
      status: {
        type: String,
        enum: ["not_queued", "queued", "processing", "paused", "completed", "failed"],
        default: "not_queued",
      },
    },

    destinationDetails: {
      destinationType: {
        type: String,
        enum: ["ORIGINAL_PAYMENT_METHOD", "BANK_TRANSFER", "UPI"],
        default: "ORIGINAL_PAYMENT_METHOD",
      },
      channel: {
        type: String,
        default: null,
      },
      maskedAccountOrVpa: {
        type: String,
        default: null,
        trim: true,
      },
      beneficiaryName: {
        type: String,
        default: null,
        trim: true,
      },
      ifscMasked: {
        type: String,
        default: null,
        trim: true,
      },
      isVerified: {
        type: Boolean,
        default: false,
      },
      payoutReference: {
        type: String,
        default: null,
        trim: true,
      },
    },

    financialBreakdown: {
      originalCapturedAmount: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      productSubtotal: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      discountTotal: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      vendorDiscount: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      platformSubsidy: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      taxAllocation: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      shippingAllocation: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      previouslyRefundedAmount: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      currentApprovedRefundAmount: {
        type: Schema.Types.Decimal128,
        default: null,
      },
      remainingRefundableAmount: {
        type: Schema.Types.Decimal128,
        default: null,
      },
    },

    cancellationReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },

    reason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },

    failureReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 1000,
    },

    gatewayResponsePayload: {
      type: Schema.Types.Mixed,
      default: null,
    },

    idempotencyKey: {
      type: String,
      default: null,
      trim: true,
      minlength: 8,
      maxlength: 128,
    },

    auditHistory: [refundAuditEntrySchema],

    metadata: {
      type: Map,
      of: String,
      default: {},
    },

    processedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Prevent duplicate refund requests when the same idempotency key is used for the same gateway
refundSchema.index(
  {
    gateway: 1,
    idempotencyKey: 1,
  },
  {
    unique: true,
    name: "idx_refund_gateway_idempotency_unique",
    partialFilterExpression: {
      idempotencyKey: {
        $type: "string",
      },
    },
  }
);

// A gateway refund ID must identify only one local refund
refundSchema.index(
  {
    gateway: 1,
    gatewayRefundId: 1,
  },
  {
    unique: true,
    name: "idx_refund_gateway_refund_id_unique",
    partialFilterExpression: {
      gatewayRefundId: {
        $type: "string",
      },
    },
  }
);

// Prevent duplicate refunds for the same return request
refundSchema.index(
  {
    returnRequestId: 1,
  },
  {
    unique: true,
    name: "idx_refund_return_request_unique",
    partialFilterExpression: {
      returnRequestId: {
        $type: "objectId",
      },
    },
  }
);

// Category and Status index for high-speed 3-tab admin console queries
refundSchema.index({
  category: 1,
  status: 1,
  createdAt: -1,
});

refundSchema.index({
  paymentId: 1,
  status: 1,
  createdAt: -1,
});

refundSchema.index({
  orderId: 1,
  status: 1,
  createdAt: -1,
});

// Queue order index for FIFO sequential processing
refundSchema.index({
  status: 1,
  "queue.enqueuedAt": 1,
  "queue.queuePosition": 1,
});

refundSchema.index({
  "approval.status": 1,
  createdAt: -1,
});

module.exports = mongoose.model("Refund", refundSchema);
