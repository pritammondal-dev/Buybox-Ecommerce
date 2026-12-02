const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");
const User = require("../src/models/User");
const Employee = require("../src/models/Employee");
const JobRole = require("../src/models/JobRole");
const { resolveAccountStatus, isValidDeletedAt } = require("../src/services/staff.service");
const { bootstrapSuperadmin } = require("../src/services/bootstrap.service");

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace("/buybox?", "/buybox_staff_status_test?")
  : "mongodb://127.0.0.1:27017/buybox_staff_status_test?replicaSet=rs0";

describe("STAFF-PROFILE-ACCESS-MANAGEMENT-05: Staff Directory Account Status Regression & Authority Suite", () => {
  let superadminToken;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI, { autoIndex: true });
    }

    await bootstrapSuperadmin();
    const superadmin = await User.findOne({ role: "super_admin" });
    const loginRes = await request(app)
      .post("/api/v1/administrator/auth/login")
      .send({
        email: superadmin.email,
        password: process.env.BOOTSTRAP_SUPERADMIN_PASSWORD || "admin123",
      });

    expect(loginRes.status).toBe(200);
    superadminToken = loginRes.body.data.accessToken;
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  describe("1. Unit Verification of Authoritative Account Status Resolver", () => {
    test("1. Active Platform Superadmin resolves to 'active'", () => {
      const user = { role: "super_admin", roles: ["super_admin"], isActive: true };
      const employee = { status: "active" };
      expect(resolveAccountStatus(user, employee)).toBe("active");
    });

    test("CRITICAL REGRESSION: Active Superadmin CANNOT be rendered as Deactivated merely because deletedAt or unrelated fields are present", () => {
      // Test with deletedAt as Date, string, or arbitrary object
      const userWithDate = {
        role: "super_admin",
        roles: ["super_admin"],
        isActive: true,
        deletedAt: new Date(),
        unrelatedMeta: "audit_tag",
      };
      const employee = { status: "active" };
      expect(resolveAccountStatus(userWithDate, employee)).toBe("active");

      // Test with lean document where deletedAt is undefined
      const userLean = {
        role: "super_admin",
        roles: ["super_admin"],
        isActive: true,
        deletedAt: undefined,
      };
      expect(resolveAccountStatus(userLean, employee)).toBe("active");

      // Test with deletedAt as null
      const userNull = {
        role: "super_admin",
        roles: ["super_admin"],
        isActive: true,
        deletedAt: null,
      };
      expect(resolveAccountStatus(userNull, employee)).toBe("active");
    });

    test("2. Active Admin resolves to 'active'", () => {
      const user = { role: "admin", isActive: true, deletedAt: undefined };
      const employee = { status: "active" };
      expect(resolveAccountStatus(user, employee)).toBe("active");
    });

    test("3. Active Editor resolves to 'active'", () => {
      const user = { role: "editor", isActive: true, deletedAt: null };
      const employee = { status: "active" };
      expect(resolveAccountStatus(user, employee)).toBe("active");
    });

    test("4. Suspended Editor resolves to 'suspended'", () => {
      // User inactive
      const user1 = { role: "editor", isActive: false, deletedAt: null };
      const employee1 = { status: "suspended" };
      expect(resolveAccountStatus(user1, employee1)).toBe("suspended");

      // Employee status suspended but user.isActive true
      const user2 = { role: "editor", isActive: true, deletedAt: null };
      const employee2 = { status: "suspended" };
      expect(resolveAccountStatus(user2, employee2)).toBe("suspended");
    });

    test("5. Terminated staff member resolves to 'terminated'", () => {
      const user = { role: "editor", isActive: false, deletedAt: null };
      const employee = { status: "terminated" };
      expect(resolveAccountStatus(user, employee)).toBe("terminated");
    });

    test("6. Permanently deactivated staff member resolves to 'deactivated'", () => {
      // Via valid deletion timestamp
      const user1 = { role: "editor", isActive: false, deletedAt: new Date() };
      const employee1 = { status: "deactivated" };
      expect(resolveAccountStatus(user1, employee1)).toBe("deactivated");

      // Via employee status deactivated
      const user2 = { role: "editor", isActive: false, deletedAt: null };
      const employee2 = { status: "deactivated" };
      expect(resolveAccountStatus(user2, employee2)).toBe("deactivated");
    });

    test("7. Staff member with missing optional lifecycle fields resolves safely", () => {
      // Employee is null/missing
      const user = { role: "admin", isActive: true, deletedAt: undefined };
      expect(resolveAccountStatus(user, null)).toBe("active");

      // User deletedAt is completely undefined (common in MongoDB lean records)
      const userNoDeletedAt = { role: "admin", isActive: true };
      expect(resolveAccountStatus(userNoDeletedAt, null)).toBe("active");
    });

    test("8. Conflicting User and Employee lifecycle fields obey strict precedence: Deactivated > Terminated > Suspended > Active", () => {
      // Conflict A: user.isActive is true, but employee.status is deactivated
      expect(resolveAccountStatus({ role: "editor", isActive: true, deletedAt: null }, { status: "deactivated" })).toBe("deactivated");

      // Conflict B: user.isActive is true, but deletedAt is populated
      expect(resolveAccountStatus({ role: "editor", isActive: true, deletedAt: new Date() }, { status: "active" })).toBe("deactivated");

      // Conflict C: user.isActive is false, but employee.status is active
      expect(resolveAccountStatus({ role: "editor", isActive: false, deletedAt: null }, { status: "active" })).toBe("suspended");

      // Conflict D: user.isActive is false, employee.status is terminated
      expect(resolveAccountStatus({ role: "editor", isActive: false, deletedAt: null }, { status: "terminated" })).toBe("terminated");

      // Conflict E: employee is terminated, but deletedAt is set -> Deactivated wins terminal precedence
      expect(resolveAccountStatus({ role: "editor", isActive: false, deletedAt: new Date() }, { status: "terminated" })).toBe("deactivated");
    });

    test("isValidDeletedAt correctly validates deletion dates and rejects non-dates", () => {
      expect(isValidDeletedAt(undefined)).toBe(false);
      expect(isValidDeletedAt(null)).toBe(false);
      expect(isValidDeletedAt("")).toBe(false);
      expect(isValidDeletedAt(0)).toBe(false);
      expect(isValidDeletedAt({})).toBe(false);
      expect(isValidDeletedAt("invalid-date-string")).toBe(false);
      expect(isValidDeletedAt(new Date())).toBe(true);
      expect(isValidDeletedAt("2026-11-15T07:14:48.554Z")).toBe(true);
      expect(isValidDeletedAt(Date.now())).toBe(true);
    });
  });

  describe("2. End-to-End API Integration Verification (Directory List vs Detail API)", () => {
    let activeAdminUser, suspendedEditorUser, deactivatedStaffUser, terminatedStaffUser;
    const testTag = Date.now().toString().slice(-6);

    beforeAll(async () => {
      // Setup isolated test users with realistic records
      activeAdminUser = await User.create({
        email: `active.admin.${testTag}@buybox.test`,
        password: "HashedPassword123!",
        firstName: "Active",
        lastName: "Admin",
        role: "admin",
        roles: ["admin"],
        isActive: true,
        // Notice: deletedAt is deliberately undefined to match raw Mongo records
      });
      await Employee.create({
        userId: activeAdminUser._id,
        employeeNumber: `EMP-ADM-${testTag}`,
        jobTitle: "Operations Administrator",
        department: "Operations",
        status: "active",
      });

      suspendedEditorUser = await User.create({
        email: `suspended.editor.${testTag}@buybox.test`,
        password: "HashedPassword123!",
        firstName: "Suspended",
        lastName: "Editor",
        role: "editor",
        roles: ["editor"],
        isActive: false,
        deletedAt: null,
      });
      await Employee.create({
        userId: suspendedEditorUser._id,
        employeeNumber: `EMP-EDT-${testTag}`,
        jobTitle: "Catalog Specialist",
        department: "Catalog & Content",
        status: "suspended",
      });

      deactivatedStaffUser = await User.create({
        email: `deactivated.staff.${testTag}@buybox.test`,
        password: "HashedPassword123!",
        firstName: "Deactivated",
        lastName: "Staff",
        role: "editor",
        roles: ["editor"],
        isActive: false,
        deletedAt: new Date(),
      });
      await Employee.create({
        userId: deactivatedStaffUser._id,
        employeeNumber: `EMP-DCT-${testTag}`,
        jobTitle: "Former Editor",
        department: "Catalog & Content",
        status: "deactivated",
      });

      terminatedStaffUser = await User.create({
        email: `terminated.staff.${testTag}@buybox.test`,
        password: "HashedPassword123!",
        firstName: "Terminated",
        lastName: "Staff",
        role: "editor",
        roles: ["editor"],
        isActive: false,
        deletedAt: null,
      });
      await Employee.create({
        userId: terminatedStaffUser._id,
        employeeNumber: `EMP-TRM-${testTag}`,
        jobTitle: "Discharged Staff",
        department: "Operations",
        status: "terminated",
      });
    });

    test("9. Directory API and Detail API return completely consistent statuses", async () => {
      // 1. Fetch Directory List
      const listRes = await request(app)
        .get("/api/v1/admin/staff?limit=50")
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(listRes.status).toBe(200);
      const staffList = listRes.body.data.staff;

      // Find our test users in list
      const adminInList = staffList.find((s) => s.email === activeAdminUser.email);
      const suspInList = staffList.find((s) => s.email === suspendedEditorUser.email);
      const deactInList = staffList.find((s) => s.email === deactivatedStaffUser.email);
      const termInList = staffList.find((s) => s.email === terminatedStaffUser.email);

      expect(adminInList).toBeDefined();
      expect(adminInList.accountStatus).toBe("active");
      expect(adminInList.isActive).toBe(true);
      expect(adminInList.isDeactivated).toBe(false);

      expect(suspInList).toBeDefined();
      expect(suspInList.accountStatus).toBe("suspended");
      expect(suspInList.isSuspended).toBe(true);

      expect(deactInList).toBeDefined();
      expect(deactInList.accountStatus).toBe("deactivated");
      expect(deactInList.isDeactivated).toBe(true);

      expect(termInList).toBeDefined();
      expect(termInList.accountStatus).toBe("terminated");
      expect(termInList.isTerminated).toBe(true);

      // 2. Fetch Detail API for each and assert identity
      const [adminDetailRes, suspDetailRes, deactDetailRes, termDetailRes] = await Promise.all([
        request(app).get(`/api/v1/admin/staff/${activeAdminUser._id}`).set("Authorization", `Bearer ${superadminToken}`),
        request(app).get(`/api/v1/admin/staff/${suspendedEditorUser._id}`).set("Authorization", `Bearer ${superadminToken}`),
        request(app).get(`/api/v1/admin/staff/${deactivatedStaffUser._id}`).set("Authorization", `Bearer ${superadminToken}`),
        request(app).get(`/api/v1/admin/staff/${terminatedStaffUser._id}`).set("Authorization", `Bearer ${superadminToken}`),
      ]);

      expect(adminDetailRes.status).toBe(200);
      expect(adminDetailRes.body.data.staff.accountStatus).toBe("active");
      expect(adminDetailRes.body.data.staff.accountStatus).toBe(adminInList.accountStatus);

      expect(suspDetailRes.status).toBe(200);
      expect(suspDetailRes.body.data.staff.accountStatus).toBe("suspended");
      expect(suspDetailRes.body.data.staff.accountStatus).toBe(suspInList.accountStatus);

      expect(deactDetailRes.status).toBe(200);
      expect(deactDetailRes.body.data.staff.accountStatus).toBe("deactivated");
      expect(deactDetailRes.body.data.staff.accountStatus).toBe(deactInList.accountStatus);

      expect(termDetailRes.status).toBe(200);
      expect(termDetailRes.body.data.staff.accountStatus).toBe("terminated");
      expect(termDetailRes.body.data.staff.accountStatus).toBe(termInList.accountStatus);
    });

    test("10. Multiple staff records receive independent, unpolluted status calculations", async () => {
      const listRes = await request(app)
        .get("/api/v1/admin/staff?limit=50")
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(listRes.status).toBe(200);
      const staffList = listRes.body.data.staff;

      // Ensure that there are multiple distinct statuses across rows (not all deactivated!)
      const statuses = new Set(staffList.map((s) => s.accountStatus));
      expect(statuses.has("active")).toBe(true);
      expect(statuses.has("suspended")).toBe(true);
      expect(statuses.has("deactivated")).toBe(true);

      // Verify Platform Superadmin is active
      const superadminInList = staffList.find((s) => s.role === "super_admin");
      expect(superadminInList).toBeDefined();
      expect(superadminInList.accountStatus).toBe("active");
      expect(superadminInList.isDeactivated).toBe(false);
    });

    test("Authoritative status filtering works accurately for active, suspended, terminated, and deactivated", async () => {
      const [activeList, suspendedList, deactivatedList, terminatedList] = await Promise.all([
        request(app).get("/api/v1/admin/staff?status=active").set("Authorization", `Bearer ${superadminToken}`),
        request(app).get("/api/v1/admin/staff?status=suspended").set("Authorization", `Bearer ${superadminToken}`),
        request(app).get("/api/v1/admin/staff?status=deactivated").set("Authorization", `Bearer ${superadminToken}`),
        request(app).get("/api/v1/admin/staff?status=terminated").set("Authorization", `Bearer ${superadminToken}`),
      ]);

      expect(activeList.status).toBe(200);
      expect(activeList.body.data.staff.every((s) => s.accountStatus === "active")).toBe(true);

      expect(suspendedList.status).toBe(200);
      expect(suspendedList.body.data.staff.every((s) => s.accountStatus === "suspended")).toBe(true);

      expect(deactivatedList.status).toBe(200);
      expect(deactivatedList.body.data.staff.every((s) => s.accountStatus === "deactivated")).toBe(true);

      expect(terminatedList.status).toBe(200);
      expect(terminatedList.body.data.staff.every((s) => s.accountStatus === "terminated")).toBe(true);
    });
  });
});

