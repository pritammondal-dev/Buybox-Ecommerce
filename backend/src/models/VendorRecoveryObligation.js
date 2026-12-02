const mongoose = require("mongoose");
const { Schema } = mongoose;

const recoveryAuditEntrySchema = new Schema(
  {
    settlementId: {
      type: Schema.Types.ObjectId,
      ref: "VendorSettlement",
      default: null,
    },
    recoveredAmount: {
      type: Schema.Types.Decimal128,
      required: true,
    },
    journalId: {
      type: String,
      required: true,
    },
    notes: {
      type: String,
      default: null,
      maxlength: 1000,
    },
    recoveredAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const vendorRecoveryObligationSchema = new Schema(
  {
    vendorId: {
      type: Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
      index: true,
    },

    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      index: true,
    },

    refundId: {
      type: Schema.Types.ObjectId,
      ref: "Refund",
      required: true,
      index: true,
    },

    returnRequestId: {
      type: Schema.Types.ObjectId,
      ref: "ReturnRequest",
      default: null,
      index: true,
    },

    currency: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      default: "INR",
    },

    originalDeficitAmount: {
      type: Schema.Types.Decimal128,
      required: true,
    },

    outstandingBalance: {
      type: Schema.Types.Decimal128,
      required: true,
    },

    recoveredAmount: {
      type: Schema.Types.Decimal128,
      required: true,
      default: "0.00",
    },

    status: {
      type: String,
      enum: [
        "active",       // Unrecovered deficit
        "recovering",   // Partially satisfied through offsets
        "satisfied",    // Fully recovered
        "disputed",     // Formally disputed by vendor, paused from enforcement
        "written_off",  // Approved bad debt write-off by Superadmin
      ],
      default: "active",
      required: true,
      index: true,
    },

    disputeDetails: {
      isDisputed: { type: Boolean, default: false },
      disputeReason: { type: String, default: null, maxlength: 1000 },
      disputedAt: { type: Date, default: null },
      resolvedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
      resolutionNotes: { type: String, default: null, maxlength: 1000 },
    },

    recoveryAuditTrail: [recoveryAuditEntrySchema],

    resolvedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Guarantee exactly ONE recovery obligation per refund per vendor
vendorRecoveryObligationSchema.index(
  { refundId: 1, vendorId: 1 },
  { unique: true, name: "idx_recovery_refund_vendor_unique" }
);

// High-speed lookup for active debts during settlement generation & threshold monitoring
vendorRecoveryObligationSchema.index(
  { vendorId: 1, status: 1 },
  { name: "idx_recovery_vendor_status" }
);

module.exports = mongoose.model(
  "VendorRecoveryObligation",
  vendorRecoveryObligationSchema
);

