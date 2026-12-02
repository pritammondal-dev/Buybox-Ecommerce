const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");
const User = require("../src/models/User");
const Customer = require("../src/models/Customer");
const Address = require("../src/models/Address");
const Order = require("../src/models/Order");
const ReturnRequest = require("../src/models/ReturnRequest");
const Employee = require("../src/models/Employee");
const JobRole = require("../src/models/JobRole");
const AuditLog = require("../src/models/AuditLog");
const { ROLES } = require("../src/constants/auth.constants");
const { hashPassword } = require("../src/utils/password");
const {
  generateAccessToken,
  TOKEN_CONTEXTS,
  TOKEN_AUDIENCES,
} = require("../src/services/token.service");

describe("SUPERADMIN-CUSTOMER-DEACTIVATED-PAGE-01: Dedicated Deactivated Customers Management Page", () => {
  jest.setTimeout(60000);

  let superadminUser;
  let superadminToken;
  let ordinaryAdminUser;
  let ordinaryAdminToken;
  let unauthorizedCustomerToken;
  let createdSuperadmin = false;

  const TEST_URI = process.env.MONGODB_URI
    ? process.env.MONGODB_URI.replace("/buybox?", "/buybox_deact_page_test?")
    : "mongodb://127.0.0.1:27017/buybox_deact_page_test?replicaSet=rs0";

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_URI, { autoIndex: true });
    }

    const uniqueSuffix = Date.now();

    // 1. Super Administrator (Reuse existing or create)
    superadminUser = await User.findOne({ role: ROLES.SUPER_ADMIN, isActive: true });
    if (!superadminUser) {
      createdSuperadmin = true;
      superadminUser = await User.create({
        email: `superadmin-deact-${uniqueSuffix}@buybox.test`,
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
        employeeNumber: `EMP-DEACT-${uniqueSuffix.toString().slice(-4)}`,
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

    // 2. Ordinary Admin (Possesses customers:view and customers:delete, but not super_admin role)
    const adminJobRole = await JobRole.create({
      name: `Support_Role_${uniqueSuffix}`,
      slug: `support-role-${uniqueSuffix}`,
      tier: 1,
      isActive: true,
      permissions: ["customers.view", "customers:read", "customers.suspend"],
    });

    ordinaryAdminUser = await User.create({
      email: `admin-view-${uniqueSuffix}@buybox.test`,
      password: await hashPassword("AdminPass123!"),
      firstName: "Ordinary",
      lastName: "Viewer",
      role: ROLES.ADMIN,
      roles: [ROLES.ADMIN],
      isActive: true,
      isEmailVerified: true,
    });

    await Employee.create({
      userId: ordinaryAdminUser._id,
      jobRoleId: adminJobRole._id,
      jobTitle: "Customer Support Admin",
      department: "Customer Operations",
      employeeNumber: `EMP-VIEW-${uniqueSuffix.toString().slice(-4)}`,
      status: "active",
    });

    ordinaryAdminToken = generateAccessToken(
      {
        sub: ordinaryAdminUser._id.toString(),
        role: ROLES.ADMIN,
        roles: [ROLES.ADMIN],
        permissions: ["customers.view", "customers:read", "customers.suspend"],
        authVersion: 1,
        permissionVersion: 1,
      },
      {
        context: TOKEN_CONTEXTS.ADMINISTRATOR,
        audience: TOKEN_AUDIENCES.ADMINISTRATOR,
      }
    );

    // 3. Unauthorized Customer User
    const customerUser = await User.create({
      email: `unauthorized-cust-${uniqueSuffix}@buybox.test`,
      password: await hashPassword("CustomerSecret123!"),
      firstName: "Unauthorized",
      lastName: "Customer",
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      isActive: true,
      isEmailVerified: true,
    });

    unauthorizedCustomerToken = generateAccessToken(
      {
        sub: customerUser._id.toString(),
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
  });

  afterAll(async () => {
    if (createdSuperadmin && superadminUser?._id) {
      await User.deleteOne({ _id: superadminUser._id });
      await Employee.deleteOne({ userId: superadminUser._id });
    }
    if (ordinaryAdminUser?._id) {
      await User.deleteOne({ _id: ordinaryAdminUser._id });
      await Employee.deleteOne({ userId: ordinaryAdminUser._id });
    }
  });

  // Helper to provision active or deactivated customer
  const createTestCustomer = async ({ emailPrefix, isActive = true, isDeactivated = false }) => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const deletedAt = isDeactivated ? new Date() : null;

    const user = await User.create({
      email: `${emailPrefix}-${suffix}@buybox.test`,
      password: await hashPassword("CustomerSecret123!"),
      firstName: isDeactivated ? "Deactivated" : "Active",
      lastName: `Customer-${suffix}`,
      phone: `98${Math.floor(10000000 + Math.random() * 90000000)}`,
      role: ROLES.CUSTOMER,
      roles: [ROLES.CUSTOMER],
      isActive: isDeactivated ? false : isActive,
      deletedAt,
      isEmailVerified: true,
      authVersion: 1,
    });

    const customer = await Customer.create({
      userId: user._id,
      isActive: isDeactivated ? false : isActive,
      deletedAt,
    });

    if (isDeactivated) {
      await AuditLog.create({
        actorId: superadminUser._id,
        targetId: user._id,
        action: "customer.deleted",
        entityType: "customer",
        beforeState: { isActive: true, deletedAt: null },
        afterState: { isActive: false, deletedAt, reason: "DPDP account suspension" },
        reason: "DPDP account suspension",
      });
    }

    return { user, customer };
  };

  // =========================================================================
  // 1. QUERY FILTERING: ACTIVE VS DEACTIVATED SEPARATION
  // =========================================================================
  describe("1. Query Filtering: Active vs Deactivated Separation", () => {
    let activeCustomer;
    let deactivatedCustomer;

    beforeAll(async () => {
      activeCustomer = await createTestCustomer({
        emailPrefix: "query-active",
        isActive: true,
        isDeactivated: false,
      });
      deactivatedCustomer = await createTestCustomer({
        emailPrefix: "query-deact",
        isActive: false,
        isDeactivated: true,
      });
    });

    afterAll(async () => {
      await User.deleteMany({
        _id: { $in: [activeCustomer.user._id, deactivatedCustomer.user._id] },
      });
      await Customer.deleteMany({
        userId: { $in: [activeCustomer.user._id, deactivatedCustomer.user._id] },
      });
    });

    it("status=active query returns only active/non-deactivated customers and excludes deactivated", async () => {
      const res = await request(app)
        .get("/api/v1/admin/customers?status=active&limit=100")
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data.customers)).toBe(true);

      const returnedIds = res.body.data.customers.map((c) => c.id.toString());
      expect(returnedIds).toContain(activeCustomer.user._id.toString());
      expect(returnedIds).not.toContain(deactivatedCustomer.user._id.toString());

      // Every returned customer must have deletedAt === null
      res.body.data.customers.forEach((c) => {
        expect(c.deletedAt).toBeNull();
      });

      // Total counts provided
      expect(typeof res.body.data.activeCount).toBe("number");
      expect(typeof res.body.data.deactivatedCount).toBe("number");
      expect(res.body.data.activeCount).toBeGreaterThanOrEqual(1);
      expect(res.body.data.deactivatedCount).toBeGreaterThanOrEqual(1);
    });

    it("status=deactivated query returns only deactivated accounts and excludes active", async () => {
      const res = await request(app)
        .get("/api/v1/admin/customers?status=deactivated&limit=100")
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const returnedIds = res.body.data.customers.map((c) => c.id.toString());
      expect(returnedIds).toContain(deactivatedCustomer.user._id.toString());
      expect(returnedIds).not.toContain(activeCustomer.user._id.toString());

      // Every returned customer must have deletedAt !== null
      res.body.data.customers.forEach((c) => {
        expect(c.deletedAt).not.toBeNull();
        expect(c.deactivatedAt).not.toBeNull();
      });

      // Deactivation metadata populated
      const target = res.body.data.customers.find(
        (c) => c.id.toString() === deactivatedCustomer.user._id.toString()
      );
      expect(target).toBeDefined();
      expect(target.deactivatedBy).toBeDefined();
      expect(target.deactivatedBy.name).toBe("Super Admin");
      expect(target.deactivationReason).toBe("DPDP account suspension");
    });

    it("rejects invalid status filter with HTTP 400 and code INVALID_STATUS_FILTER", async () => {
      const res = await request(app)
        .get("/api/v1/admin/customers?status=unsupported_status_xyz")
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_STATUS_FILTER");
      expect(res.body.message).toMatch(/Permitted values are 'active', 'deactivated', or 'all'/i);
    });
  });

  // =========================================================================
  // 2. SEARCH & PAGINATION ACROSS BOTH VIEWS
  // =========================================================================
  describe("2. Search & Pagination Across Both Views", () => {
    let searchActiveCust;
    let searchDeactCust;

    beforeAll(async () => {
      const stamp = Date.now();
      searchActiveCust = await createTestCustomer({
        emailPrefix: `specific-search-term-${stamp}`,
        isActive: true,
        isDeactivated: false,
      });
      searchDeactCust = await createTestCustomer({
        emailPrefix: `specific-search-term-${stamp}`,
        isActive: false,
        isDeactivated: true,
      });
    });

    afterAll(async () => {
      await User.deleteMany({
        _id: { $in: [searchActiveCust.user._id, searchDeactCust.user._id] },
      });
      await Customer.deleteMany({
        userId: { $in: [searchActiveCust.user._id, searchDeactCust.user._id] },
      });
    });

    it("search within status=active filters matching active accounts only", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/customers?status=active&search=${searchActiveCust.user.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.customers.length).toBe(1);
      expect(res.body.data.customers[0].id.toString()).toBe(
        searchActiveCust.user._id.toString()
      );
    });

    it("search within status=deactivated filters matching deactivated accounts only", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/customers?status=deactivated&search=${searchDeactCust.user.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.customers.length).toBe(1);
      expect(res.body.data.customers[0].id.toString()).toBe(
        searchDeactCust.user._id.toString()
      );
    });

    it("pagination limit and page parameters work correctly on deactivated list", async () => {
      const res = await request(app)
        .get("/api/v1/admin/customers?status=deactivated&page=1&limit=1")
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.page).toBe(1);
      expect(res.body.data.limit).toBe(1);
      expect(res.body.data.customers.length).toBeLessThanOrEqual(1);
      expect(res.body.data.totalPages).toBeGreaterThanOrEqual(1);
    });
  });

  // =========================================================================
  // 3. AUTHORIZATION & RBAC ENFORCEMENT
  // =========================================================================
  describe("3. Authorization & RBAC Enforcement", () => {
    it("rejects unauthenticated requests to customer listing with 401", async () => {
      const res = await request(app).get("/api/v1/admin/customers?status=deactivated");
      expect(res.status).toBe(401);
    });

    it("rejects customer role token with 403 or 401 boundary check", async () => {
      const res = await request(app)
        .get("/api/v1/admin/customers?status=deactivated")
        .set("Authorization", `Bearer ${unauthorizedCustomerToken}`);

      expect([401, 403]).toContain(res.status);
    });

    it("allows ordinary admin with customers.view to inspect deactivated list", async () => {
      const res = await request(app)
        .get("/api/v1/admin/customers?status=deactivated")
        .set("Authorization", `Bearer ${ordinaryAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it("STRICTLY REJECTS ordinary admin attempting permanent deletion with 403 FORBIDDEN", async () => {
      const { user } = await createTestCustomer({
        emailPrefix: "rbac-test",
        isActive: false,
        isDeactivated: true,
      });

      const res = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}/permanent`)
        .set("Authorization", `Bearer ${ordinaryAdminToken}`)
        .send({ reason: "Unauthorized attempt by ordinary admin" });

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/Superadmin authority required/i);

      await User.deleteOne({ _id: user._id });
      await Customer.deleteOne({ userId: user._id });
    });
  });

  // =========================================================================
  // 4. LIFECYCLE TRANSITIONS: ACTIVE -> DEACTIVATED -> PERMANENTLY DELETED
  // =========================================================================
  describe("4. End-to-End Lifecycle Transitions & List Synchronization", () => {
    it("moves customer from Active to Deactivated upon deactivation, and purges entirely upon permanent deletion", async () => {
      // Step A: Create active customer
      const { user } = await createTestCustomer({
        emailPrefix: "lifecycle-sync",
        isActive: true,
        isDeactivated: false,
      });

      // Verify customer appears in Active list
      const activeRes1 = await request(app)
        .get(`/api/v1/admin/customers?status=active&search=${user.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);
      expect(activeRes1.body.data.customers.some((c) => c.id.toString() === user._id.toString())).toBe(true);

      // Verify customer does NOT appear in Deactivated list
      const deactRes1 = await request(app)
        .get(`/api/v1/admin/customers?status=deactivated&search=${user.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);
      expect(deactRes1.body.data.customers.some((c) => c.id.toString() === user._id.toString())).toBe(false);

      // Step B: Superadmin deactivates customer
      const deactAction = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Administrative deactivation for lifecycle test" });
      expect(deactAction.status).toBe(200);

      // Verify customer is NO LONGER in Active list
      const activeRes2 = await request(app)
        .get(`/api/v1/admin/customers?status=active&search=${user.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);
      expect(activeRes2.body.data.customers.some((c) => c.id.toString() === user._id.toString())).toBe(false);

      // Verify customer NOW APPEARS in Deactivated list with metadata
      const deactRes2 = await request(app)
        .get(`/api/v1/admin/customers?status=deactivated&search=${user.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);
      const foundInDeact = deactRes2.body.data.customers.find((c) => c.id.toString() === user._id.toString());
      expect(foundInDeact).toBeDefined();
      expect(foundInDeact.deactivatedAt).not.toBeNull();
      expect(foundInDeact.deactivationReason).toBe("Administrative deactivation for lifecycle test");

      // Step C: Superadmin permanently deletes customer
      const permAction = await request(app)
        .delete(`/api/v1/admin/customers/${user._id}/permanent`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Permanent deletion for lifecycle test" });
      expect(permAction.status).toBe(200);

      // Step D: Verify permanently deleted customer DOES NOT APPEAR IN EITHER LIST
      const activeRes3 = await request(app)
        .get(`/api/v1/admin/customers?status=active&search=${user.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);
      expect(activeRes3.body.data.customers.some((c) => c.id.toString() === user._id.toString())).toBe(false);

      const deactRes3 = await request(app)
        .get(`/api/v1/admin/customers?status=deactivated&search=${user.email}`)
        .set("Authorization", `Bearer ${superadminToken}`);
      expect(deactRes3.body.data.customers.some((c) => c.id.toString() === user._id.toString())).toBe(false);

      // Physical deletion verified
      expect(await User.findById(user._id)).toBeNull();
      expect(await Customer.findOne({ userId: user._id })).toBeNull();
    });
  });
});
