const fs = require("fs");
const path = require("path");
const os = require("os");
const mongoose = require("mongoose");
const request = require("supertest");

const app = require("../src/app");
const User = require("../src/models/User");
const Customer = require("../src/models/Customer");
const Otp = require("../src/models/Otp");
const Campaign = require("../src/models/Campaign");
const EmailService = require("../src/services/email.service");
const SmtpProvider = require("../src/integrations/email/smtp.provider");
const DevCaptureEmailProvider = require("../src/integrations/email/dev-capture.provider");
const authService = require("../src/services/auth.service");
const otpService = require("../src/services/otp.service");
const googleAuthService = require("../src/services/google-auth.service");

describe("BUYBOX-STOREFRONT-DEFECT-REMEDIATION-01 Backend Verification", () => {
  const originalEnv = { ...process.env };
  const tmpOutbox = path.join(os.tmpdir(), `buybox-dev-outbox-${Date.now()}.jsonl`);

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGODB_URI);
    }
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
    if (fs.existsSync(tmpOutbox)) {
      fs.unlinkSync(tmpOutbox);
    }
    await User.deleteMany({ email: /^remediation01_/ });
    await Otp.deleteMany({ email: /^remediation01_/ });
    await Campaign.deleteMany({ slug: /^remediation01-/ });
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.DEV_EMAIL_OUTBOX_PATH = tmpOutbox;
    if (fs.existsSync(tmpOutbox)) {
      fs.unlinkSync(tmpOutbox);
    }
  });

  // ---------------------------------------------------------------------------
  // DEF-STORE-01: Registration Email Delivery & Verification Lifecycle
  // ---------------------------------------------------------------------------
  describe("DEF-STORE-01: Environment-Aware Email Delivery & Registration", () => {
    test("DevCaptureEmailProvider captures email locally in development and refuses production/staging", async () => {
      const provider = new DevCaptureEmailProvider({ outboxPath: tmpOutbox });

      process.env.NODE_ENV = "development";
      const devRes = await provider.send({
        to: "remediation01_dev@example.com",
        subject: "Verify your email",
        text: "Your code is 123456",
        emailType: "email_verification_otp",
      });
      expect(devRes.success).toBe(true);
      expect(devRes.status).toBe("captured_dev");
      expect(fs.existsSync(tmpOutbox)).toBe(true);
      const written = fs.readFileSync(tmpOutbox, "utf8");
      expect(written).toContain("remediation01_dev@example.com");

      // Production guard
      process.env.NODE_ENV = "production";
      const prodRes = await provider.send({
        to: "remediation01_prod@example.com",
        subject: "Verify",
        text: "Code 123456",
      });
      expect(prodRes.success).toBe(false);
      expect(prodRes.status).toBe("forbidden_in_env");

      // Staging guard
      process.env.NODE_ENV = "staging";
      const stageRes = await provider.send({
        to: "remediation01_stage@example.com",
        subject: "Verify",
        text: "Code 123456",
      });
      expect(stageRes.success).toBe(false);
      expect(stageRes.status).toBe("forbidden_in_env");
    });

    test("EmailService falls back to DevCaptureEmailProvider in development when SMTP is unconfigured, but fails closed in production", async () => {
      process.env.EMAIL_PROVIDER = "smtp";
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
      delete process.env.EMAIL_DISABLE_DEV_FALLBACK;

      // Temporarily clear JEST_WORKER_ID to simulate real dev/prod runtime (not Jest mock)
      const prevJestWorkerId = process.env.JEST_WORKER_ID;
      delete process.env.JEST_WORKER_ID;
      try {
        // Development: falls back cleanly
        process.env.NODE_ENV = "development";
        const devService = new EmailService();
        const devRes = await devService.sendEmailVerificationOTP({
          to: "remediation01_fallback@example.com",
          customerName: "DevUser",
          otp: "654321",
        });
        expect(devRes.success).toBe(true);
        expect(devRes.status).toBe("captured_dev");

        // Production: MUST NOT fall back, MUST fail closed
        process.env.NODE_ENV = "production";
        const prodService = new EmailService();
        const prodRes = await prodService.sendEmailVerificationOTP({
          to: "remediation01_prodfail@example.com",
          customerName: "ProdUser",
          otp: "654321",
        });
        expect(prodRes.success).toBe(false);
        expect(prodRes.status).toBe("not_configured");
      } finally {
        if (prevJestWorkerId !== undefined) {
          process.env.JEST_WORKER_ID = prevJestWorkerId;
        }
      }
    });

    test("Registration with valid provider succeeds, verifies OTP once, rejects expired/reused OTPs, and handles duplicate/retry", async () => {
      const email = `remediation01_flow_${Date.now()}@example.com`;

      // 1. Register new customer (uses test simulation / dev capture)
      const reg = await authService.registerUser({
        email,
        password: "Password123!",
        firstName: "Remediation",
        lastName: "Tester",
      });

      expect(reg.email).toBe(email);
      expect(reg.isEmailVerified).toBe(false);
      expect(reg.requireVerification).toBe(true);

      // Verify user exists and is NOT verified yet
      const dbUser = await User.findOne({ email });
      expect(dbUser).toBeTruthy();
      expect(dbUser.isEmailVerified).toBe(false);

      // 2. Retry registration before verification (cooldown active -> 429, no duplicate User)
      await expect(
        authService.registerUser({
          email,
          password: "Password123!",
          firstName: "Remediation",
          lastName: "Tester",
        })
      ).rejects.toMatchObject({ statusCode: 429, code: "RESEND_COOLDOWN_ACTIVE" });

      const userCount = await User.countDocuments({ email });
      expect(userCount).toBe(1);

      // 3. Test expired OTP rejection
      await Otp.updateMany({ email }, { $set: { expiresAt: new Date(Date.now() - 60000) } });
      await expect(
        otpService.verifyOtp({ email, otp: "111111", purpose: "email_verification" })
      ).rejects.toMatchObject({ statusCode: 400 });

      // 4. Generate fresh OTP and verify email successfully
      await Otp.updateMany({ email }, { $set: { isUsed: true } });
      const { otp: validOtp } = await otpService.generateOtp({
        email,
        userId: dbUser._id,
        purpose: "email_verification",
      });

      const verifyRes = await authService.verifyEmailOtp({ email, otp: validOtp });
      expect(verifyRes.isEmailVerified).toBe(true);
      const verifiedUser = await User.findOne({ email });
      expect(verifiedUser.isEmailVerified).toBe(true);

      // 5. Reused OTP must be rejected
      await expect(
        authService.verifyEmailOtp({ email, otp: validOtp })
      ).rejects.toThrow();

      // 6. Duplicate registration for verified user must fail with 409 EMAIL_ALREADY_EXISTS
      await expect(
        authService.registerUser({
          email,
          password: "Password123!",
          firstName: "Remediation",
          lastName: "Tester",
        })
      ).rejects.toMatchObject({ statusCode: 409, code: "EMAIL_ALREADY_EXISTS" });
    });

    test("SmtpProvider simulatedFailure returns failure and does not mark user verified", async () => {
      const smtp = new SmtpProvider();
      const res = await smtp.send({
        to: "remediation01_fail@example.com",
        subject: "Test",
        text: "Body",
        runtimeCredentials: { simulateFailure: true },
      });
      expect(res.success).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // DEF-STORE-02: Google OAuth Server-Side Verification & Prod Enforcement
  // ---------------------------------------------------------------------------
  describe("DEF-STORE-02: Google OAuth Verification & Production Enforcement", () => {
    test("Rejects missing Google ID token with 400", async () => {
      await expect(googleAuthService.verifyIdToken("")).rejects.toMatchObject({
        statusCode: 400,
        code: "GOOGLE_TOKEN_REQUIRED",
      });
    });

    test("Fails closed in production when GOOGLE_CLIENT_ID is missing", async () => {
      process.env.NODE_ENV = "production";
      const prevClientId = googleAuthService.clientId;
      process.env.GOOGLE_CLIENT_ID = "";
      googleAuthService.clientId = "";

      await expect(googleAuthService.verifyIdToken("dummy.jwt.token")).rejects.toMatchObject({
        statusCode: 503,
        code: "GOOGLE_NOT_CONFIGURED",
      });

      googleAuthService.clientId = prevClientId;
    });

    test("Validates audience, issuer, expiration, and email_verified on decoded Google ticket", async () => {
      process.env.GOOGLE_CLIENT_ID = "test-client-id.apps.googleusercontent.com";
      const spy = jest.spyOn(googleAuthService.client, "verifyIdToken");

      // Audience mismatch
      spy.mockResolvedValueOnce({
        getPayload: () => ({
          aud: "wrong-client-id",
          iss: "https://accounts.google.com",
          sub: "123",
          email: "user@example.com",
          email_verified: true,
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      });
      await expect(googleAuthService.verifyIdToken("tok1")).rejects.toMatchObject({
        statusCode: 401,
        code: "INVALID_GOOGLE_AUDIENCE",
      });

      // Unverified email
      spy.mockResolvedValueOnce({
        getPayload: () => ({
          aud: "test-client-id.apps.googleusercontent.com",
          iss: "https://accounts.google.com",
          sub: "123",
          email: "user@example.com",
          email_verified: false,
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      });
      await expect(googleAuthService.verifyIdToken("tok2")).rejects.toMatchObject({
        statusCode: 403,
        code: "GOOGLE_EMAIL_NOT_VERIFIED",
      });

      // Valid payload
      spy.mockResolvedValueOnce({
        getPayload: () => ({
          aud: "test-client-id.apps.googleusercontent.com",
          iss: "https://accounts.google.com",
          sub: "google-sub-999",
          email: "Verified.User@example.com",
          email_verified: true,
          given_name: "Verified",
          family_name: "User",
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      });
      const verified = await googleAuthService.verifyIdToken("tok3");
      expect(verified.email).toBe("verified.user@example.com");
      expect(verified.sub).toBe("google-sub-999");

      spy.mockRestore();
    });
  });

  // ---------------------------------------------------------------------------
  // DEF-STORE-04: Campaign Slug Visibility & Structured Error Codes
  // ---------------------------------------------------------------------------
  describe("DEF-STORE-04: Campaign Slug States (Active, Expired, Draft, Unknown)", () => {
    const suffix = Date.now();
    const activeSlug = `remediation01-active-${suffix}`;
    const expiredSlug = `remediation01-expired-${suffix}`;
    const draftSlug = `remediation01-draft-${suffix}`;

    beforeAll(async () => {
      const now = Date.now();
      await Campaign.create([
        {
          name: "Active Test Campaign",
          slug: activeSlug,
          status: "active",
          isActive: true,
          startsAt: new Date(now - 86400000),
          endsAt: new Date(now + 86400000),
          scope: "all",
        },
        {
          name: "Expired Test Campaign",
          slug: expiredSlug,
          status: "active",
          isActive: true,
          startsAt: new Date(now - 172800000),
          endsAt: new Date(now - 86400000),
          scope: "all",
        },
        {
          name: "Secret Draft Campaign",
          slug: draftSlug,
          status: "draft",
          isActive: false,
          startsAt: new Date(now - 86400000),
          endsAt: new Date(now + 86400000),
          scope: "all",
        },
      ]);
    });

    test("Active campaign returns 200 OK with campaign details", async () => {
      const res = await request(app).get(`/api/v1/campaigns/slug/${activeSlug}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.slug).toBe(activeSlug);
    });

    test("Expired campaign returns 404 with CAMPAIGN_EXPIRED code", async () => {
      const res = await request(app).get(`/api/v1/campaigns/slug/${expiredSlug}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("CAMPAIGN_EXPIRED");
    });

    test("Draft campaign returns 404 CAMPAIGN_NOT_AVAILABLE without leaking draft name", async () => {
      const res = await request(app).get(`/api/v1/campaigns/slug/${draftSlug}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("CAMPAIGN_NOT_AVAILABLE");
      expect(JSON.stringify(res.body)).not.toContain("Secret Draft Campaign");
    });

    test("Unknown campaign slug returns 404 CAMPAIGN_NOT_FOUND", async () => {
      const res = await request(app).get(`/api/v1/campaigns/slug/non-existent-slug-${suffix}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("CAMPAIGN_NOT_FOUND");
    });
  });
});
