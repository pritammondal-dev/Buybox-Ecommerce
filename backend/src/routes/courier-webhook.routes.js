const express = require("express");
const courierWebhookController = require("../controllers/courier-webhook.controller");
const { webhookLimiter } = require("../middlewares/rate-limiter.middleware");

const router = express.Router();

/**
 * Public Courier Webhook Listener
 * Endpoint: POST /api/v1/shipping/webhooks/:provider
 */
router.post("/:provider", webhookLimiter, courierWebhookController.handleWebhook);

module.exports = router;
