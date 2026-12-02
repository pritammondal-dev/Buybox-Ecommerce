const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../src/app");
const User = require("../src/models/User");
const Employee = require("../src/models/Employee");
const Role = require("../src/models/Role");
const JobRole = require("../src/models/JobRole");
const Permission = require("../src/models/Permission");
const RolePermission = require("../src/models/RolePermission");
const EmployeeRole = require("../src/models/EmployeeRole");
const EmployeePermissionGrant = require("../src/models/EmployeePermissionGrant");
const EmployeePermissionRestriction = require("../src/models/EmployeePermissionRestriction");
const Task = require("../src/models/Task");
const RefreshToken = require("../src/models/RefreshToken");
const AuditLog = require("../src/models/AuditLog");
const { bootstrapSuperadmin } = require("../src/services/bootstrap.service");
const { getEffectivePermissions } = require("../src/services/authorization.service");
const { PERMISSIONS } = require("../src/constants/permissions.constants");
const { ROLES } = require("../src/constants/auth.constants");

const TEST_MONGODB_URI = process.env.MONGODB_URI
  ? process.env.MONGODB_URI.replace("/buybox?", "/buybox_staff_profile_test?")
  : "mongodb://127.0.0.1:27017/buybox_staff_profile_test?replicaSet=rs0";

describe("Staff Profile Dashboard, Work Management & Immediate Access Revocation Suite", () => {
  jest.setTimeout(60000);

  let superadminUser;
  let superadminToken;

  let managerJobRole;
  let specialistJobRole;

  let managerUser;
  let managerEmployee;
  let managerToken;

  let specialistUser;
  let specialistEmployee;
  let specialistToken;
  let specialistRefreshToken;

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_MONGODB_URI, { autoIndex: true });
    }

    await Promise.all([
      User.init(),
      Employee.init(),
      Role.init(),
      JobRole.init(),
      Permission.init(),
      RolePermission.init(),
      EmployeeRole.init(),
      EmployeePermissionGrant.init(),
      EmployeePermissionRestriction.init(),
      Task.init(),
      RefreshToken.init(),
      AuditLog.init(),
    ]);

    await bootstrapSuperadmin();

    // Log in as Superadmin
    const superadminLogin = await request(app)
      .post("/api/v1/administrator/auth/login")
      .send({
        email: "admin123@example.com",
        password: "admin123",
      });

    expect(superadminLogin.status).toBe(200);
    superadminToken = superadminLogin.body.data.accessToken;
    superadminUser = superadminLogin.body.data.user;

    const unique = Date.now();

    // Create Tier 4 Specialist JobRole
    specialistJobRole = await JobRole.create({
      name: `Catalog Specialist ${unique}`,
      slug: `catalog_specialist_${unique}`,
      tier: 4,
      permissions: [
        PERMISSIONS.PRODUCTS_READ,
        PERMISSIONS.PRODUCTS_UPDATE,
        PERMISSIONS.STAFF_VIEW,
      ],
      managementScope: [],
      isActive: true,
    });

    // Create Tier 2 Operations Manager JobRole with managementScope covering Tier 4 Specialist
    managerJobRole = await JobRole.create({
      name: `Operations Manager ${unique}`,
      slug: `ops_manager_${unique}`,
      tier: 2,
      permissions: [
        PERMISSIONS.STAFF_VIEW,
        PERMISSIONS.STAFF_EDIT,
        PERMISSIONS.STAFF_SUSPEND,
        PERMISSIONS.STAFF_DEACTIVATE,
        PERMISSIONS.TASKS_VIEW,
        PERMISSIONS.TASKS_CREATE,
        PERMISSIONS.TASKS_EDIT,
        PERMISSIONS.PRODUCTS_READ,
      ],
      managementScope: [specialistJobRole._id],
      isActive: true,
    });

    // Create Manager Account via Staff API
    const managerRes = await request(app)
      .post("/api/v1/admin/staff")
      .set("Authorization", `Bearer ${superadminToken}`)
      .send({
        firstName: "Morgan",
        lastName: "Manager",
        email: `manager_${unique}@buybox.test`,
        password: "ManagerPassword123!",
        role: "admin",
        department: "Operations",
        jobTitle: "Operations Manager",
        jobRoleId: managerJobRole._id.toString(),
      });

    expect(managerRes.status).toBe(201);
    managerUser = managerRes.body.data.staff;
    managerEmployee = managerRes.body.data.staff.employee;

    // Log in as Manager
    const managerLogin = await request(app)
      .post("/api/v1/administrator/auth/login")
      .send({
        email: managerUser.email,
        password: "ManagerPassword123!",
      });

    expect(managerLogin.status).toBe(200);
    managerToken = managerLogin.body.data.accessToken;

    // Create Specialist Account reporting to Manager
    const specialistRes = await request(app)
      .post("/api/v1/admin/staff")
      .set("Authorization", `Bearer ${superadminToken}`)
      .send({
        firstName: "Sam",
        lastName: "Specialist",
        email: `specialist_${unique}@buybox.test`,
        password: "SpecialistPassword123!",
        role: "editor",
        department: "Catalog",
        jobTitle: "Catalog Specialist",
        jobRoleId: specialistJobRole._id.toString(),
        managerId: managerUser._id || managerUser.id,
      });

    expect(specialistRes.status).toBe(201);
    specialistUser = specialistRes.body.data.staff;
    specialistEmployee = specialistRes.body.data.staff.employee;

    // Log in as Specialist to obtain active tokens and session records
    const specialistLogin = await request(app)
      .post("/api/v1/administrator/auth/login")
      .set("User-Agent", "Jest-Test-Client/1.0 (Node.js)")
      .send({
        email: specialistUser.email,
        password: "SpecialistPassword123!",
      });

    expect(specialistLogin.status).toBe(200);
    specialistToken = specialistLogin.body.data.accessToken;

    // Extract cookie or refresh token
    const cookies = specialistLogin.headers["set-cookie"] || [];
    const sessionCookie = cookies.find((c) => c.startsWith("bb_administrator_session="));
    if (sessionCookie) {
      specialistRefreshToken = sessionCookie.split(";")[0].replace("bb_administrator_session=", "");
    }
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  // --------------------------------------------------------------------------
  // 1. Staff Profile Loading & Enriched Metadata
  // --------------------------------------------------------------------------
  describe("1. Staff Profile Dashboard & Enriched Metadata", () => {
    test("GET /api/v1/admin/staff/:id returns complete database-backed profile", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const staff = res.body.data.staff;
      expect(staff).toBeDefined();
      expect(staff.email).toBe(specialistUser.email);
      expect(staff.firstName).toBe("Sam");
      expect(staff.lastName).toBe("Specialist");
      expect(staff.isActive).toBe(true);
      expect(staff.role).toBe("editor");

      // Employee details
      expect(staff.employee).toBeDefined();
      expect(staff.employee.employeeNumber).toMatch(/^EMP-EDITOR-/);
      expect(staff.employee.department).toBe("Catalog");
      expect(staff.employee.status).toBe("active");

      // JobRole & Tier details
      expect(staff.employee.jobRole).toBeDefined();
      expect(staff.employee.jobRole.name).toBe(specialistJobRole.name);
      expect(staff.employee.jobRole.tier).toBe(4);

      // Effective permissions
      expect(Array.isArray(staff.permissions)).toBe(true);
      expect(staff.permissions).toContain(PERMISSIONS.PRODUCTS_READ);

      // Active sessions
      expect(Array.isArray(staff.sessions)).toBe(true);
      expect(staff.sessions.length).toBeGreaterThanOrEqual(1);

      // Work management stats
      expect(staff.taskCounts).toBeDefined();
      expect(typeof staff.taskCounts.total).toBe("number");
    });

    test("GET /api/v1/admin/staff/:id resolves by Employee ID as well as User ID", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/staff/${specialistEmployee.id || specialistEmployee._id}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.staff.email).toBe(specialistUser.email);
    });

    test("GET /api/v1/admin/staff/:id/sessions returns real RefreshToken sessions", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/sessions`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.sessions).toBeDefined();
      expect(Array.isArray(res.body.data.sessions)).toBe(true);
      expect(res.body.data.sessions.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data.status).toBe("active");
    });
  });

  // --------------------------------------------------------------------------
  // 2. Staff Profile Editing
  // --------------------------------------------------------------------------
  describe("2. Staff Profile Editing & Field Updates", () => {
    test("Superadmin updates staff telephone, department, and job title", async () => {
      const testPhone = `+9199${Date.now().toString().slice(-8)}`;
      const res = await request(app)
        .patch(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({
          firstName: "Samuel",
          phone: testPhone,
          jobTitle: "Senior Catalog Specialist",
          department: "Catalog & Media",
        });

      expect(res.status).toBe(200);
      expect(res.body.data.staff.firstName).toBe("Samuel");
      expect(res.body.data.staff.phone).toBe(testPhone);
      expect(res.body.data.staff.employee.jobTitle).toBe("Senior Catalog Specialist");
      expect(res.body.data.staff.employee.department).toBe("Catalog & Media");
    });

    test("Lower-tier specialist cannot update manager profile", async () => {
      const res = await request(app)
        .patch(`/api/v1/admin/staff/${managerUser.id || managerUser._id}`)
        .set("Authorization", `Bearer ${specialistToken}`)
        .send({
          jobTitle: "Demoted Manager",
        });

      expect(res.status).toBe(403);
    });
  });

  // --------------------------------------------------------------------------
  // 3. Work Management & Task Assignment
  // --------------------------------------------------------------------------
  describe("3. Work Management & Task Assignment", () => {
    let createdTaskId;

    test("Authorized manager assigns a new task to subordinate specialist", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/tasks`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({
          title: "Audit Winter Apparel Inventory Attributes",
          description: "Verify that all 50 winter outerwear items have size and color attributes configured.",
          priority: "HIGH",
          status: "TODO",
          dueDate: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.task.title).toBe("Audit Winter Apparel Inventory Attributes");
      expect(res.body.data.task.priority).toBe("HIGH");
      expect(res.body.data.task.status).toBe("TODO");

      createdTaskId = res.body.data.task._id;
    });

    test("GET /api/v1/admin/staff/:id/tasks lists assigned tasks for staff member", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/tasks`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.tasks).toBeDefined();
      expect(res.body.data.total).toBeGreaterThanOrEqual(1);

      const task = res.body.data.tasks.find((t) => (t._id || t.id).toString() === createdTaskId.toString());
      expect(task).toBeDefined();
      expect(task.title).toBe("Audit Winter Apparel Inventory Attributes");
    });

    test("PATCH /api/v1/admin/staff/:id/tasks/:taskId transitions status with audit notes", async () => {
      const res = await request(app)
        .patch(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/tasks/${createdTaskId}`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({
          status: "IN_PROGRESS",
          note: "Commenced review of SKU inventory specifications",
        });

      expect(res.status).toBe(200);
      expect(res.body.data.task.status).toBe("IN_PROGRESS");
    });
  });

  // --------------------------------------------------------------------------
  // 4. Hierarchy & Deactivation Safeguards
  // --------------------------------------------------------------------------
  describe("4. Organizational Hierarchy & Deactivation Safeguards", () => {
    test("Self-deactivation is strictly prohibited", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${superadminUser.id || superadminUser._id}/deactivate`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Self-deactivation test" });

      expect([400, 403]).toContain(res.status);
      expect(res.body.code).toBe("CANNOT_DEACTIVATE_SELF");
    });

    test("Superadmin account cannot be deactivated by anyone", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${superadminUser.id || superadminUser._id}/deactivate`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ reason: "Unauthorized attempt" });

      expect([400, 403]).toContain(res.status);
    });

    test("Specialist (Tier 4) cannot deactivate Manager (Tier 2)", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${managerUser.id || managerUser._id}/deactivate`)
        .set("Authorization", `Bearer ${specialistToken}`)
        .send({ reason: "Unauthorized rebellion attempt" });

      expect(res.status).toBe(403);
    });
  });

  // --------------------------------------------------------------------------
  // 5. CRITICAL REQUIREMENT — Immediate Access Revocation
  // --------------------------------------------------------------------------
  describe("5. CRITICAL REQUIREMENT — Immediate Access Revocation Verification", () => {
    test("Pre-condition: Specialist has valid, working access before deactivation", async () => {
      const preCheck = await request(app)
        .get("/api/v1/admin/staff")
        .set("Authorization", `Bearer ${specialistToken}`);

      expect(preCheck.status).toBe(200);

      // Verify effective permissions exist
      const effectivePerms = await getEffectivePermissions(specialistUser._id || specialistUser.id);
      expect(effectivePerms.length).toBeGreaterThan(0);
    });

    test("Higher-tier Manager deactivates subordinate Specialist with immediate revocation", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/deactivate`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({ reason: "Formal contract offboarding" });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.employee.status).toBe("deactivated");
    });

    test("IMMEDIATE EFFECT: Previously issued JWT access token is REJECTED on very next request", async () => {
      const res = await request(app)
        .get("/api/v1/admin/staff")
        .set("Authorization", `Bearer ${specialistToken}`);

      // Must be rejected with 401 Unauthorized (USER_INACTIVE or AUTH_VERSION_MISMATCH)
      expect(res.status).toBe(401);
      expect(["USER_INACTIVE", "AUTH_VERSION_MISMATCH"]).toContain(res.body.code);
    });

    test("IMMEDIATE EFFECT: Refresh tokens are invalidated and rotation is blocked", async () => {
      const res = await request(app)
        .post("/api/v1/administrator/auth/refresh")
        .set("Cookie", [`bb_administrator_session=${specialistRefreshToken}`]);

      expect([401, 403]).toContain(res.status);
    });

    test("IMMEDIATE EFFECT: Login with valid credentials is permanently blocked", async () => {
      const res = await request(app)
        .post("/api/v1/administrator/auth/login")
        .send({
          email: specialistUser.email,
          password: "SpecialistPassword123!",
        });

      expect([401, 403]).toContain(res.status);
      expect(["ACCOUNT_INACTIVE", "STAFF_SUSPENDED", "USER_INACTIVE"]).toContain(res.body.code);
    });

    test("IMMEDIATE EFFECT: getEffectivePermissions immediately returns empty array []", async () => {
      const perms = await getEffectivePermissions(specialistUser._id || specialistUser.id);
      expect(perms).toEqual([]);
    });

    test("IMMEDIATE EFFECT: Database records reflect deactivated state and revoked sessions", async () => {
      const targetUserId = specialistUser._id || specialistUser.id;
      const [userDoc, employeeDoc, activeTokens] = await Promise.all([
        User.findById(targetUserId),
        Employee.findOne({ userId: targetUserId }),
        RefreshToken.find({ userId: targetUserId, revokedAt: null }),
      ]);

      expect(userDoc.isActive).toBe(false);
      expect(userDoc.deletedAt).toBeDefined();
      expect(userDoc.deletedAt).not.toBeNull();
      expect(employeeDoc.status).toBe("deactivated");
      expect(activeTokens.length).toBe(0);
    });

    test("Assigning tasks to deactivated staff is rejected", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/tasks`)
        .set("Authorization", `Bearer ${managerToken}`)
        .send({
          title: "Impossible Task for Deactivated Staff",
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("STAFF_INACTIVE");
    });
  });

  // --------------------------------------------------------------------------
  // 6. Reactivation & Fresh Session Requirement
  // --------------------------------------------------------------------------
  describe("6. Staff Reactivation & Fresh Session Requirement", () => {
    test("Authorized Manager reactivates Specialist staff account", async () => {
      const res = await request(app)
        .post(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/reactivate`)
        .set("Authorization", `Bearer ${managerToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.employee.status).toBe("active");

      const userDoc = await User.findById(specialistUser._id || specialistUser.id);
      expect(userDoc.isActive).toBe(true);
      expect(userDoc.deletedAt).toBeNull();
    });

    test("SECURITY SAFEGUARD: Old token issued PRIOR to deactivation STILL cannot be reused", async () => {
      const res = await request(app)
        .get("/api/v1/admin/staff")
        .set("Authorization", `Bearer ${specialistToken}`);

      // Must be rejected with 401 AUTH_VERSION_MISMATCH because authVersion incremented on reactivation
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("AUTH_VERSION_MISMATCH");
    });

    test("Specialist can now log in freshly to obtain new token with full access", async () => {
      const loginRes = await request(app)
        .post("/api/v1/administrator/auth/login")
        .send({
          email: specialistUser.email,
          password: "SpecialistPassword123!",
        });

      expect(loginRes.status).toBe(200);
      const newAccessToken = loginRes.body.data.accessToken;
      expect(newAccessToken).toBeDefined();

      // Fresh token successfully accesses protected route
      const accessRes = await request(app)
        .get("/api/v1/admin/staff")
        .set("Authorization", `Bearer ${newAccessToken}`);

      expect(accessRes.status).toBe(200);
    });
  });

  // --------------------------------------------------------------------------
  // 7. Authoritative Profile Retrieval & Status Integrity (STAFF-PROFILE-ACCESS-MANAGEMENT-03)
  // --------------------------------------------------------------------------
  describe("7. Authoritative Profile Retrieval & Status Integrity (STAFF-PROFILE-ACCESS-MANAGEMENT-03)", () => {
    test("Staff profile workspace endpoint returns authoritative accountStatus and fields", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      const staff = res.body.data.staff;
      expect(staff).toBeDefined();
      expect(staff.email).toBe(specialistUser.email);
      expect(staff.accountStatus).toBe("active");
      expect(staff.isActive).toBe(true);
      expect(staff.isDeactivated).toBe(false);
      expect(staff.isSuspended).toBe(false);
      expect(staff.authVersion).toBeDefined();
      expect(staff.permissions).toBeInstanceOf(Array);
      expect(staff.employee).toBeDefined();
      expect(staff.employee.employeeNumber).toBeDefined();
    });

    test("Dual identity mapping: querying by Employee ID returns identical profile", async () => {
      const empId = specialistEmployee.id || specialistEmployee._id;
      const res = await request(app)
        .get(`/api/v1/admin/staff/${empId}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      const staff = res.body.data.staff;
      expect(staff.id.toString()).toBe((specialistUser._id || specialistUser.id).toString());
      expect(staff.accountStatus).toBe("active");
    });

    test("Populates custom permission grants and restrictions with slug, name, and module", async () => {
      const perm = await Permission.findOneAndUpdate(
        { slug: "inventory:special_grant" },
        {
          $setOnInsert: {
            name: "Special Inventory Grant",
            slug: "inventory:special_grant",
            module: "inventory",
            description: "Test grant permission",
            isSystem: false,
            isActive: true,
          },
        },
        { upsert: true, new: true }
      );

      await EmployeePermissionGrant.create({
        employeeId: specialistEmployee._id || specialistEmployee.id,
        permissionId: perm._id,
        grantedBy: superadminUser._id || superadminUser.id,
        reason: "Temporary audit assignment",
      });

      const res = await request(app)
        .get(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      const staff = res.body.data.staff;
      expect(staff.customGrants.length).toBeGreaterThan(0);
      const grant = staff.customGrants.find((g) => g.permission === "inventory:special_grant");
      expect(grant).toBeDefined();
      expect(grant.permissionName).toBe("Special Inventory Grant");
      expect(grant.module).toBe("inventory");
      expect(grant.reason).toBe("Temporary audit assignment");
    });

    test("Authoritative status precedence: Suspension returns accountStatus 'suspended'", async () => {
      await request(app)
        .post(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/suspend`)
        .set("Authorization", `Bearer ${superadminToken}`);

      const res = await request(app)
        .get(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      const staff = res.body.data.staff;
      expect(staff.accountStatus).toBe("suspended");
      expect(staff.isSuspended).toBe(true);
      expect(staff.isActive).toBe(false);
      expect(staff.isDeactivated).toBe(false);

      // Reactivate for subsequent tests
      await request(app)
        .post(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/reactivate`)
        .set("Authorization", `Bearer ${superadminToken}`);
    });

    test("Authoritative status precedence: Deactivation returns accountStatus 'deactivated'", async () => {
      await request(app)
        .post(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}/deactivate`)
        .set("Authorization", `Bearer ${superadminToken}`)
        .send({ reason: "Final testing verification" });

      const res = await request(app)
        .get(`/api/v1/admin/staff/${specialistUser.id || specialistUser._id}`)
        .set("Authorization", `Bearer ${superadminToken}`);

      expect(res.status).toBe(200);
      const staff = res.body.data.staff;
      expect(staff.accountStatus).toBe("deactivated");
      expect(staff.isDeactivated).toBe(true);
      expect(staff.isSuspended).toBe(false);
      expect(staff.isActive).toBe(false);
    });
  });
});
