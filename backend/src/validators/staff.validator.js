const { z } = require("zod");

const createStaffSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Valid email required"),
    password: z.string().min(8, "Password must be at least 8 characters").max(100),
    firstName: z.string().trim().min(1, "First name is required").max(50),
    lastName: z.string().trim().min(1, "Last name is required").max(50),
    phone: z.string().trim().max(30).optional().nullable(),
    role: z.enum(["admin", "editor", "manager", "support", "staff"]).optional().default("editor"),
    jobRoleId: z.string().optional().nullable(),
    jobTitle: z.string().trim().max(100).optional().nullable(),
    department: z.string().trim().max(100).optional().nullable(),
    managerId: z.string().optional().nullable(),
  })
  .strict();

const updateStaffSchema = z
  .object({
    firstName: z.string().trim().min(1).max(50).optional(),
    lastName: z.string().trim().min(1).max(50).optional(),
    phone: z.string().trim().max(30).optional().nullable(),
    role: z.enum(["super_admin", "admin", "editor", "manager", "support", "staff"]).optional(),
    jobRoleId: z.string().optional().nullable(),
    jobTitle: z.string().trim().max(100).nullable().optional(),
    department: z.string().trim().max(100).nullable().optional(),
    managerId: z.string().optional().nullable(),
    hiredAt: z.string().optional().nullable(),
    status: z.enum(["active", "suspended", "terminated", "deactivated"]).optional(),
  })
  .strict();

const deactivateStaffSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

const assignStaffTaskSchema = z
  .object({
    title: z.string().trim().min(2, "Task title must be at least 2 characters").max(200),
    description: z.string().trim().max(2000).optional().default(""),
    priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional().default("MEDIUM"),
    status: z.enum(["TODO", "IN_PROGRESS", "BLOCKED", "REVIEW", "COMPLETED", "CANCELLED"]).optional().default("TODO"),
    dueDate: z.string().optional().nullable(),
  })
  .strict();

const updateStaffTaskStatusSchema = z
  .object({
    status: z.enum(["TODO", "IN_PROGRESS", "BLOCKED", "REVIEW", "COMPLETED", "CANCELLED"]).optional(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();

const resetPasswordSchema = z
  .object({
    newPassword: z.string().min(8, "Password must be at least 8 characters").max(100),
  })
  .strict();

const listStaffQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  role: z.enum(["super_admin", "admin", "editor"]).optional(),
  status: z.enum(["active", "suspended", "terminated", "deactivated"]).optional(),
  search: z.string().trim().max(100).optional(),
});

module.exports = {
  createStaffSchema,
  updateStaffSchema,
  deactivateStaffSchema,
  assignStaffTaskSchema,
  updateStaffTaskStatusSchema,
  resetPasswordSchema,
  listStaffQuerySchema,
};
