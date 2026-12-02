const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");
const User = require("../src/models/User");
const Customer = require("../src/models/Customer");
const Address = require("../src/models/Address");
const Order = require("../src/models/Order");
const ReturnRequest = require("../src/models/ReturnRequest");
const Cart = require("../src/models/Cart");
const Wishlist = require("../src/models/Wishlist");
const CustomerNotification = require("../src/models/CustomerNotification");
const PaymentMethod = require("../src/models/PaymentMethod");
const RewardAccount = require("../src/models/RewardAccount");
const RewardTransaction = require("../src/models/RewardTransaction");
const RefreshToken = require("../src/models/RefreshToken");
const Otp = require("../src/models/Otp");
const EmailVerificationToken = require("../src/models/EmailVerificationToken");
const PasswordResetToken = require("../src/models/PasswordResetToken");
const Employee = require("../src/models/Employee");
const AuditLog = require("../src/models/AuditLog");
const { ROLES } = require("../src/constants/auth.constants");
const { hashPassword } = require("../src/utils/password");
const {
  generateAccessToken,
  TOKEN_CONTEXTS,
  TOKEN_AUDIENCES,
} = require("../src/services/token.service");
const googleAuthService = require("../src/services/google-auth.service");

describe("SUPERADMIN-CUSTOMER-PERMANENT-DELETE-03: Two-Step Lifecycle, Superadmin RBAC & Option A Erasure", () => {
  jest.setTimeout(60000);

  let superadminUser;
  let superadminToken;
  let ordinaryAdminUser;
  let ordinaryAdminToken;
  let customerUser;
  let customerToken;
  let createdSuperadmin = false;

  const TEST_URI = process.env.MONGODB_URI
    ? process.env.MONGODB_URI.replace("/buybox?", "/buybox_perm_del_test?")
    : "mongodb://127.0.0.1:27017/buybox_perm_del_test?replicaSet=rs0";

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_URI, { autoIndex: true });
    }

    const uniqueSuffix = Date.now();

    // 1. Super Administrator (Find existing or create)
    superadminUser = await User.findOne({ role: ROLES.SUPER_ADMIN, isActive: true });
    if (!superadminUser) {
      createdSuperadmin = true;
      superadminUser = await User.create({
        email: `superadmin-pdel-${uniqueSuffix}@buybox.test`,
        password: await hashPassword("SuperAdminPass123!"),
        firstName: "Super",
        lastName: "Admin",
        role: ROLES.SUPER_ADMIN,
        roles: [ROLES.SUPER_ADMIN],
        isActive: true,
        isEmailVerified: true,
      });

      await Employee.create({
        userId: superadminUser._id,
        jobTitle: "Chief Platform Admin",
        department: "Platform Engineering",
        employeeNumber: `EMP-SPDEL-${uniqueSuffix.toString().slice(-4)}`,
        status: "active",
      });
    }

    superadminToken = generateAccessToken(
      {
        sub: superadminUser._id.toString(),
        role: ROLES.SUPER_ADMIN,
        roles: [ROLES.SUPER_ADMIN],
        authVersion: superadminUser.authVersion || 1,
        permissionVersion: 1,
      },
      {
        context: TOKEN_CONTEXTS.ADMINISTRATOR,
        audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      }
    );

    // 2. Ordinary Admin (has customers:delete permission, but NOT super_admin role)
    ordinaryAdminUser = await User.create({
      email: `admin-ordinary-${uniqueSuffix}@buybox.test`,
      password: await hashPassword("AdminPass123!"),
      firstName: "Ordinary",
      lastName: "Admin",
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      isActive: true,
      isEmailVerified: true,
    });

    await Employee.create({
      userId: ordinaryAdminUser._id,
      jobTitle: "Operations Admin",
      department: "Customer Operations",
      employeeNumber: `EMP-ADM-${uniqueSuffix.toString().slice(-4)}`,
      status: "active",
    });

    ordinaryAdminToken = generateAccessToken(
      {
        sub: ordinaryAdminUser._id.toString(),
        role: ROLES.ADMIN,
        roles: [ROLES.ADMIN],
        permissions: ["customers:manage", "customers:delete", "customers:read"],
        authVersion: 1,
        permissionVersion: 1,
      },
      {
        context: TOKEN_CONTEXTS.ADMINISTRATOR,
        audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      }
    );
  });

  afterAll(async () => {
    // Teardown created admin accounts
    if (createdSuperadmin && superadminUser?._id) {
      await User.deleteOne({ _id: superadminUser._id });
      await Employee.deleteOne({ userId: superadminUser._id });
    }
    if (ordinaryAdminUser?._id) {
      await User.deleteOne({ _id: ordinaryAdminUser._id });
      await Employee.deleteOne({ userId: ordinaryAdminUser._id });
    }
  });

  // Helper to provision a customer with complete ecosystem documents
  const provisionCustomerEcosystem = async (prefix = "cust") => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const user = await User.create({
      email: `${prefix}-${suffix}@buybox.test`,
      password: await hashPassword("CustomerSecret123!"),
      firstName: "Test",
      lastName: "Customer",
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      isActive: true,
      isEmailVerified: true,
      authVersion: 1,
    });

    const customer = await Customer.create({
      userId: user._id,
      isActive: true,
    });

    const token = generateAccessToken(
      {
        sub: user._id.toString(),
        role: ROLES.CUSTOMER,
        roles: [ROLES.CUSTOMER],
        authVersion: 1,
        permissionVersion: 1,
      },
      {
        context: TOKEN_CONTEXTS.CUSTOMER,
        audience: TOKEN_AUDIENCES.CUSTOMER,
      }
    );

    const address = await Address.create({
      userId: user._id,
      firstName: "Test",
      lastName: "Customer",
      fullName: "Test Customer",
      addressLine1: "123 Test Street",
      city: "Mumbai",
      state: "Maharashtra",
      postalCode: "400001",
      country: "IN",
      phone: "9876543210",
      isDefault: true,
    });

    const cart = await Cart.create({
      customerId: user._id,
      items: [],
    });

    const wishlist = await Wishlist.create({
      customerId: user._id,
      items: [],
    });

    const notification = await CustomerNotification.create({
      userId: user._id,
      customerId: customer._id,
      title: "Welcome",
      message: "Welcome to Buybox",
      type: "system",
    });

    const rewardAccount = await RewardAccount.create({
      userId: user._id,
      customerId: customer._id,
      pointsBalance: 100,
    });

    return {
      user,
      customer,
      token,
      address,
      cart,
      wishlist,
      notification,
      rewardAccount,
    };
  };

  // =========================================================================
  // 1. AUTHORIZATION BOUNDARIES
  // =========================================================================
  describe("1. Authorization Boundaries for Permanent Deletion", () => {
    let testCustomer;

    beforeEach(async () => {
      testCustomer = await provisionCustomerEcosystem("auth-boundary");
    });

    it("rejects unauthenticated request with 401", async () => {
      const res = await request(app)
        .delete(`/api/v1/admin/customers/${testCustomer.user._id}/permanent`)
        .send({ reason: "Regulatory permanent account purge" });

      expect(res.status).toBe(401);
    });

    it("rejects customer JWT token with 403 or 401 boundary check", async () => {
      const res = await request(app)
        .delete(`/api/v1/admin/customers/${testCustomer.user._id}/permanent`)
        .set("Authorization", `Bearer ${testCustomer.token}`)
        .send({ reason: "Regulatory permanent account purge" });

      expect([401, 403]).toContain(res.status);
    });

    it("rejects ordinary admin (role: admin) with 403 FORBIDDEN - Super Admin required", async () => {
      // First deactivate using superadminToken so we don't trip CUSTOMER_NOT_DEACTIVATED first
      await request(app)
        .delete(`/api/v1/admin/customers/${testCustomer.user._id}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Deactivating before permanent deletion attempt" });

      const res = await request(app)
        .delete(`/api/v1/admin/customers/${testCustomer.user._id}/permanent`)
        .set("Authorization", `Bearer ${ordinaryAdminToken}`)
        .send({ reason: "Attempting permanent deletion as ordinary admin" });

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/Superadmin authority required/i);
    });

    it("rejects administrator attempting to permanently delete their own account with 400 CANNOT_DELETE_SELF", async () => {
      const res = await request(app)
        .delete(`/api/v1/admin/customers/${superadminUser._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Attempting to delete own account" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CANNOT_DELETE_SELF");
    });

    it("rejects permanent deletion of Super Admin accounts with 403 CANNOT_DELETE_SUPERADMIN", async () => {
      const otherSuperadmin = await User.create({
        email: `other-superadmin-${Date.now()}@buybox.test`,
        password: await hashPassword("OtherSuperPass123!"),
        firstName: "Other",
        lastName: "Superadmin",
        role: ROLES.SUPER_ADMIN,
        roles: [ROLES.SUPER_ADMIN],
        isActive: false, // Inactive so it doesn't violate single active superadmin invariant
      });

      const res = await request(app)
        .delete(`/api/v1/admin/customers/${otherSuperadmin._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Attempting to delete superadmin account" });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("CANNOT_DELETE_SUPERADMIN");

      await User.deleteOne({ _id: otherSuperadmin._id });
    });
  });

  // =========================================================================
  // 2. MANDATORY TWO-STEP LIFECYCLE ENFORCEMENT
  // =========================================================================
  describe("2. Mandatory Two-Step Lifecycle Enforcement", () => {
    it("REJECTS permanent deletion of an ACTIVE customer with 400 CUSTOMER_NOT_DEACTIVATED", async () => {
      const { user } = await provisionCustomerEcosystem("active-del");

      // Verify customer is currently active
      expect(user.isActive).toBe(true);
      expect(user.deletedAt).toBeFalsy();

      const res = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Attempting direct permanent deletion of active customer" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CUSTOMER_NOT_DEACTIVATED");
      expect(res.body.message).toMatch(/must be deactivated first/i);

      // Verify customer was NOT deleted
      const userStillExists = await User.findById(user._id);
      expect(userStillExists).not.toBeNull();
      expect(userStillExists.isActive).toBe(true);
    });

    it("SUCCEEDS only after customer has been deactivated first (Step 1 -> Step 2)", async () => {
      const { user } = await provisionCustomerEcosystem("two-step");

      // STEP 1: Deactivate customer
      const deactRes = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Step 1: Soft-deactivate customer account" });

      expect(deactRes.status).toBe(200);
      expect(deactRes.body.success).toBe(true);

      const deactivatedUser = await User.findById(user._id);
      expect(deactivatedUser.isActive).toBe(false);
      expect(deactivatedUser.deletedAt).not.toBeNull();

      // STEP 2: Permanently delete deactivated customer
      const permRes = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Step 2: Irreversible permanent account deletion" });

      expect(permRes.status).toBe(200);
      expect(permRes.body.success).toBe(true);
      expect(permRes.body.message).toMatch(/permanently deleted successfully/i);

      // Verify customer document is now physically erased
      const deletedUser = await User.findById(user._id);
      expect(deletedUser).toBeNull();
    });
  });

  // =========================================================================
  // 3. OPERATIONAL ELIGIBILITY INVARIANTS
  // =========================================================================
  describe("3. Operational Eligibility Invariants (In-Flight Orders & Returns)", () => {
    it("BLOCKS permanent deletion when customer has in-flight orders with 400 ACTIVE_ORDERS_IN_PROGRESS", async () => {
      const { user, customer } = await provisionCustomerEcosystem("active-order");

      // Create an active in-flight order
      const order = await Order.create({
        orderNumber: `ORD-TEST-${Date.now()}`,
        customerId: user._id,
        items: [
          {
            productId: new mongoose.Types.ObjectId(),
            productVariantId: new mongoose.Types.ObjectId(),
            vendorId: new mongoose.Types.ObjectId(),
            productName: "Test Widget",
            sku: "TEST-WIDGET-01",
            unitPrice: 500,
            quantity: 1,
            lineTotal: 500,
            discountTotal: 0,
            taxTotal: 90,
            currency: "INR",
          },
        ],
        currency: "INR",
        subtotal: 500,
        taxTotal: 90,
        grandTotal: 590,
        status: "processing", // In-flight status
        paymentStatus: "paid",
        shippingAddress: {
          fullName: "Test Customer",
          phone: "9876543210",
          addressLine1: "123 Street",
          city: "Mumbai",
          state: "Maharashtra",
          postalCode: "400001",
          country: "IN",
        },
      });

      // Deactivate first
      await request(app)
        .delete(`/api/v1/admin/customers/${user._id}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Deactivating before eligibility test" });

      // Attempt permanent deletion
      const res = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Attempting permanent deletion with in-flight order" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("ACTIVE_ORDERS_IN_PROGRESS");
      expect(res.body.message).toContain(order.orderNumber);

      // Cleanup order
      await Order.deleteOne({ _id: order._id });
    });

    it("BLOCKS permanent deletion when customer has active return requests with 400 ACTIVE_RETURNS_IN_PROGRESS", async () => {
      const { user } = await provisionCustomerEcosystem("active-return");

      // Create an active return request
      const returnReq = await ReturnRequest.create({
        returnNumber: `RET-TEST-${Date.now()}`,
        orderId: new mongoose.Types.ObjectId(),
        orderNumber: `ORD-RET-${Date.now()}`,
        customerId: user._id,
        items: [
          {
            orderItemId: new mongoose.Types.ObjectId(),
            productId: new mongoose.Types.ObjectId(),
            name: "Test Item",
            sku: "TEST-SKU",
            quantity: 1,
            itemPrice: 500,
            reason: "defective",
          },
        ],
        refundAmount: 500,
        type: "return",
        status: "requested", // In-progress return status
        pickupAddress: {
          fullName: "Test Customer",
          phone: "9876543210",
          addressLine1: "123 Street",
          city: "Mumbai",
          state: "Maharashtra",
          postalCode: "400001",
          country: "IN",
        },
      });

      // Deactivate first
      await request(app)
        .delete(`/api/v1/admin/customers/${user._id}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Deactivating before return test" });

      // Attempt permanent deletion
      const res = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Attempting permanent deletion with active return" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("ACTIVE_RETURNS_IN_PROGRESS");
      expect(res.body.message).toContain(returnReq.returnNumber);

      // Cleanup return request
      await ReturnRequest.deleteOne({ _id: returnReq._id });
    });
  });

  // =========================================================================
  // 4. DATA PURGING & OPTION A FINANCIAL ANONYMIZATION
  // =========================================================================
  describe("4. Option A Financial Anonymization & Ecosystem Cleanup", () => {
    it("erases personal documents and anonymizes order records without corrupting financial data", async () => {
      const {
        user,
        customer,
        address,
        cart,
        wishlist,
        notification,
        rewardAccount,
      } = await provisionCustomerEcosystem("option-a");

      // Create a completed historical order (delivered)
      const historicalOrder = await Order.create({
        orderNumber: `ORD-HIST-${Date.now()}`,
        customerId: user._id,
        items: [
          {
            productId: new mongoose.Types.ObjectId(),
            productVariantId: new mongoose.Types.ObjectId(),
            vendorId: new mongoose.Types.ObjectId(),
            productName: "Noise-Cancelling Headphones",
            sku: "NC-HEADPHONE-01",
            unitPrice: 3500,
            quantity: 1,
            lineTotal: 3500,
            discountTotal: 0,
            taxTotal: 630,
            currency: "INR",
          },
        ],
        currency: "INR",
        subtotal: 3500,
        taxTotal: 630,
        grandTotal: 4130,
        status: "delivered", // Completed status
        paymentStatus: "paid",
        shippingAddress: {
          fullName: "Original Customer Name",
          phone: "9988776655",
          addressLine1: "456 Private Luxury Villa",
          addressLine2: "Near Private Lake",
          city: "Bengaluru",
          state: "Karnataka",
          postalCode: "560001",
          country: "IN",
        },
        guestEmail: "guest-leak@buybox.test",
      });

      // Step 1: Deactivate
      await request(app)
        .delete(`/api/v1/admin/customers/${user._id}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Deactivating before permanent deletion" });

      // Step 2: Permanently delete
      const permRes = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "DPDP Right to Erasure - Permanent deletion" });

      expect(permRes.status).toBe(200);

      // 1. Verify physical document erasure across personal collections
      expect(await User.findById(user._id)).toBeNull();
      expect(await Customer.findOne({ userId: user._id })).toBeNull();
      expect(await Address.findById(address._id)).toBeNull();
      expect(await Cart.findById(cart._id)).toBeNull();
      expect(await Wishlist.findById(wishlist._id)).toBeNull();
      expect(await CustomerNotification.findById(notification._id)).toBeNull();
      expect(await RewardAccount.findById(rewardAccount._id)).toBeNull();

      // 2. Verify Order is preserved with financial integrity intact under Option A
      const preservedOrder = await Order.findById(historicalOrder._id);
      expect(preservedOrder).not.toBeNull();
      expect(preservedOrder.orderNumber).toBe(historicalOrder.orderNumber);
      expect(Number(preservedOrder.grandTotal)).toBe(4130);
      expect(Number(preservedOrder.subtotal)).toBe(3500);
      expect(Number(preservedOrder.taxTotal)).toBe(630);
      expect(preservedOrder.currency).toBe("INR");
      expect(preservedOrder.items.length).toBe(1);
      expect(preservedOrder.items[0].productName).toBe("Noise-Cancelling Headphones");
      expect(Number(preservedOrder.items[0].taxTotal)).toBe(630);

      // 3. Verify personal identifying information is redacted
      expect(preservedOrder.shippingAddress.fullName).toBe("Deleted Customer");
      expect(preservedOrder.shippingAddress.phone).toBe("0000000000");
      expect(preservedOrder.shippingAddress.addressLine1).toBe(
        "Redacted for privacy (Account Deleted)"
      );
      expect(preservedOrder.shippingAddress.addressLine2).toBe("");
      expect(preservedOrder.guestEmail).toBeNull();

      // 4. Verify statutory audit log
      const auditLog = await AuditLog.findOne({
        action: "customer.permanently_deleted",
        targetId: user._id.toString(),
      });
      expect(auditLog).not.toBeNull();
      expect(auditLog.entityType).toBe("customer");
      expect(auditLog.afterState.permanentlyDeleted).toBe(true);

      // Cleanup order
      await Order.deleteOne({ _id: historicalOrder._id });
    });
  });

  // =========================================================================
  // 5. IMMEDIATE SESSION REVOCATION & ACCESS TOKEN REJECTION
  // =========================================================================
  describe("5. Immediate Session Revocation & Access Token Rejection", () => {
    it("rejects deleted customer access token with 401 USER_NOT_FOUND on subsequent requests", async () => {
      const { user, token } = await provisionCustomerEcosystem("stale-jwt");

      // Verify token initially works on customer endpoints
      const preRes = await request(app)
        .get("/api/v1/customers/me")
        .set("Authorization", `Bearer ${token}`);

      expect(preRes.status).toBe(200);

      // Superadmin deactivates and permanently deletes customer
      await request(app)
        .delete(`/api/v1/admin/customers/${user._id}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Deactivating before token invalidation test" });

      await request(app)
        .delete(`/api/v1/admin/customers/${user._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Permanent deletion for token invalidation test" });

      // The unexpired access token MUST NOW BE REJECTED with 401 USER_NOT_FOUND
      const postRes = await request(app)
        .get("/api/v1/customers/me")
        .set("Authorization", `Bearer ${token}`);

      expect(postRes.status).toBe(401);
      expect(postRes.body.code).toBe("USER_NOT_FOUND");
    });
  });

  // =========================================================================
  // 6. GOOGLE SIGN-IN RECOVERY & CLEAN RE-REGISTRATION
  // =========================================================================
  describe("6. Google Sign-In Recovery & Clean Identity Re-registration", () => {
    it("allows user to cleanly re-register via Google Sign-In with fresh identity after permanent deletion", async () => {
      const email = `google-recovery-${Date.now()}@gmail.com`;
      const googleId = `google-sub-${Date.now()}`;

      const mockGooglePayload = {
        sub: googleId,
        email,
        emailVerified: true,
        firstName: "Original",
        lastName: "GoogleUser",
      };

      // 1. Initial Google Sign-in creates customer
      const spy1 = jest
        .spyOn(googleAuthService, "verifyIdToken")
        .mockResolvedValueOnce(mockGooglePayload);

      const res1 = await request(app)
        .post("/api/v1/auth/google")
        .send({ idToken: "mock.token.1" });

      expect(res1.status).toBe(200);
      expect(res1.body.success).toBe(true);
      const firstUserId = res1.body.data.user.id;
      expect(res1.body.data.user.email).toBe(email);
      spy1.mockRestore();

      // 2. Superadmin deactivates the customer
      const deactRes = await request(app)
        .delete(`/api/v1/admin/customers/${firstUserId}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Administrative deactivation of google account" });

      expect(deactRes.status).toBe(200);

      // Verify deactivated Google Sign-In is blocked with ACCOUNT_INACTIVE (not verification error)
      const spy2 = jest
        .spyOn(googleAuthService, "verifyIdToken")
        .mockResolvedValueOnce(mockGooglePayload);

      const res2 = await request(app)
        .post("/api/v1/auth/google")
        .send({ idToken: "mock.token.2" });

      expect(res2.status).toBe(403);
      expect(res2.body.code).toBe("ACCOUNT_INACTIVE");
      spy2.mockRestore();

      // 3. Superadmin permanently deletes the customer
      const permRes = await request(app)
        .delete(`/api/v1/admin/customers/${firstUserId}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "DPDP account deletion - freeing Google identity" });

      expect(permRes.status).toBe(200);

      // 4. Customer re-registers using Google Sign-In with the exact same email & sub
      const spy3 = jest
        .spyOn(googleAuthService, "verifyIdToken")
        .mockResolvedValueOnce({
          sub: googleId,
          email,
          emailVerified: true,
          firstName: "Fresh",
          lastName: "GoogleIdentity",
        });

      const res3 = await request(app)
        .post("/api/v1/auth/google")
        .send({ idToken: "mock.token.3" });

      expect(res3.status).toBe(200);
      expect(res3.body.success).toBe(true);
      const secondUserId = res3.body.data.user.id;

      // Brand-new customer identity with distinct ID
      expect(secondUserId.toString()).not.toBe(firstUserId.toString());
      expect(res3.body.data.user.email).toBe(email);

      const dbUser2 = await User.findById(secondUserId);
      expect(dbUser2).not.toBeNull();
      expect(dbUser2.isActive).toBe(true);
      expect(dbUser2.deletedAt).toBeFalsy();
      spy3.mockRestore();

      // Clean up second user
      await User.deleteOne({ _id: secondUserId });
      await Customer.deleteOne({ userId: secondUserId });
    });
  });
});
