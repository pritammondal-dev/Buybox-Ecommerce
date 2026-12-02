const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const EmailProvider = require("./email.provider");
const EmailLog = require("../../models/EmailLog");
const logger = require("../../config/logger");

const DEFAULT_OUTBOX_PATH = path.resolve(__dirname, "../../../logs/dev-emails.jsonl");

function maskEmail(email) {
  if (!email || typeof email !== "string") return "***";
  const parts = email.trim().split("@");
  if (parts.length !== 2) return "***";
  const [user, domain] = parts;
  const maskedUser = user.length > 1 ? `${user[0]}***` : "*";
  return `${maskedUser}@${domain}`;
}

/**
 * Isolated Development-Only Local Email Capture Provider
 *
 * Captures outbound emails to a local JSONL outbox file in development/test
 * environments when external SMTP/Elastic Email credentials are unavailable.
 * Strictly forbidden in production and staging environments.
 */
class DevCaptureEmailProvider extends EmailProvider {
  constructor(options = {}) {
    super();
    this.outboxPath = options.outboxPath || process.env.DEV_EMAIL_OUTBOX_PATH || DEFAULT_OUTBOX_PATH;
  }

  async send({
    to,
    subject,
    html,
    text,
    replyTo,
    emailType = "transactional",
    metadata = {},
    runtimeCredentials,
  }) {
    const currentEnv = String(process.env.NODE_ENV || "development").toLowerCase().trim();

    if (currentEnv === "production" || currentEnv === "staging") {
      return {
        success: false,
        status: "forbidden_in_env",
        error: "DevCaptureEmailProvider is strictly disabled in production and staging environments.",
      };
    }

    if (runtimeCredentials?.simulateFailure) {
      return {
        success: false,
        status: "simulated_failure",
        error: "Simulated email delivery failure",
      };
    }

    if (!to) {
      throw new Error("Email recipient is required");
    }

    if (!subject) {
      throw new Error("Email subject is required");
    }

    if (!html && !text) {
      throw new Error("Email content is required");
    }

    const recipients = Array.isArray(to) ? to : [to];
    const normalizedRecipients = recipients
      .map((email) => String(email).trim())
      .filter(Boolean);

    if (normalizedRecipients.length === 0) {
      throw new Error("At least one valid email recipient is required");
    }

    const messageId = `dev-capture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Persist captured email payload to local dev outbox file (never in production)
    try {
      const dir = path.dirname(this.outboxPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const record = {
        timestamp: new Date().toISOString(),
        messageId,
        to: normalizedRecipients,
        replyTo: replyTo || null,
        subject,
        emailType,
        text: text || null,
        html: html || null,
        metadata,
      };
      fs.appendFileSync(this.outboxPath, JSON.stringify(record) + "\n", "utf8");
    } catch (fsErr) {
      logger.warn("DevCaptureEmailProvider failed to write local outbox file:", {
        error: fsErr.message,
      });
    }

    // Record best-effort EmailLog entry in MongoDB
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      try {
        await EmailLog.create({
          recipient: normalizedRecipients[0],
          emailType,
          provider: "dev_capture",
          providerMessageId: messageId,
          status: "sent",
          metadata: {
            ...metadata,
            capturedLocally: true,
            environment: currentEnv,
          },
        });
      } catch {
        // Logging is best-effort
      }
    }

    logger.info("[DEV EMAIL CAPTURE] Email captured locally in dev outbox", {
      recipient: maskEmail(normalizedRecipients[0]),
      emailType,
      messageId,
    });

    return {
      success: true,
      messageId,
      status: "captured_dev",
      provider: "dev_capture",
    };
  }
}

module.exports = DevCaptureEmailProvider;
