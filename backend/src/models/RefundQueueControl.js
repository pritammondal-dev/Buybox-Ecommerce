const mongoose = require("mongoose");
const { Schema } = mongoose;

const queueControlAuditSchema = new Schema(
  {
    action: {
      type: String,
      required: true,
      enum: ["PAUSED", "RESUMED", "AUTO_HALTED", "RECOVERED"],
    },
    reason: {
      type: String,
      required: true,
      maxlength: 1000,
    },
    actorId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    actorRole: {
      type: String,
      default: "system",
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const refundQueueControlSchema = new Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "GLOBAL_REFUND_QUEUE",
    },
    isPaused: {
      type: Boolean,
      default: false,
    },
    pausedReason: {
      type: String,
      default: null,
      maxlength: 1000,
    },
    pausedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    pausedAt: {
      type: Date,
      default: null,
    },
    activeDisbursementId: {
      type: Schema.Types.ObjectId,
      ref: "Refund",
      default: null,
    },
    activeWorkerId: {
      type: String,
      default: null,
    },
    activeWorkerHeartbeat: {
      type: Date,
      default: null,
    },
    lastProcessedAt: {
      type: Date,
      default: null,
    },
    nextQueuePosition: {
      type: Number,
      default: 1,
      min: 1,
    },
    auditLog: [queueControlAuditSchema],
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

const RefundQueueControl = mongoose.model(
  "RefundQueueControl",
  refundQueueControlSchema
);

module.exports = RefundQueueControl;

