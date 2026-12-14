import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  AdminAiQuerySchema,
  AdminAuditLogsQuerySchema,
  AdminPaginationQuerySchema,
  AdminTenantsQuerySchema,
  AdminWhatsAppQuerySchema,
  CreateSupportGrantBodySchema,
  DisableUserBodySchema,
  TenantStatusActionBodySchema,
  type OperationalAlertSummary,
  type PlatformAdminRole,
} from '@hisabai/shared';
import type { createAdminService } from '../modules/admin/adminService.js';

const UuidIdParamSchema = z.object({
  id: z.string().uuid('Invalid id'),
});

const TenantLedgerQuerySchema = AdminPaginationQuerySchema.extend({
  customer_id: z.string().uuid().optional(),
});

export interface AdminRouterDeps {
  adminService: ReturnType<typeof createAdminService>;
  requirePlatformAdmin: (...roles: PlatformAdminRole[]) => RequestHandler;
  evaluateAlerts?: (windowHours?: number) => Promise<OperationalAlertSummary>;
}

export function createAdminRouter({
  adminService,
  requirePlatformAdmin,
  evaluateAlerts,
}: AdminRouterDeps): Router {
  const router = Router();
  const anyAdmin = requirePlatformAdmin('super_admin', 'support');
  const superAdminOnly = requirePlatformAdmin('super_admin');

  router.get('/me', anyAdmin, (req, res) => {
    res.status(200).json({
      admin: req.platformAdmin,
      user: req.user,
    });
  });

  router.get('/overview', anyAdmin, async (_req, res) => {
    const overview = await adminService.getOverview();
    res.status(200).json(overview);
  });

  if (evaluateAlerts) {
    router.get('/alerts', anyAdmin, async (req, res) => {
      const windowHours = req.query.window_hours
        ? z.coerce.number().int().min(1).max(168).parse(req.query.window_hours)
        : 24;
      const summary = await evaluateAlerts(windowHours);
      res.status(200).json(summary);
    });
  }

  router.get('/tenants', anyAdmin, async (req, res) => {
    const query = AdminTenantsQuerySchema.parse(req.query);
    const result = await adminService.listTenants(query);
    res.status(200).json(result);
  });

  router.post('/tenants/:id/suspend', superAdminOnly, async (req, res) => {
    const { id } = UuidIdParamSchema.parse(req.params);
    const body = TenantStatusActionBodySchema.parse(req.body ?? {});
    const result = await adminService.setTenantStatus({
      businessId: id,
      targetStatus: 'suspended',
      actorUserId: req.user!.id,
      adminId: req.platformAdmin!.id,
      reason: body.reason,
    });
    res.status(200).json(result);
  });

  router.post('/tenants/:id/activate', superAdminOnly, async (req, res) => {
    const { id } = UuidIdParamSchema.parse(req.params);
    const body = TenantStatusActionBodySchema.parse(req.body ?? {});
    const result = await adminService.setTenantStatus({
      businessId: id,
      targetStatus: 'active',
      actorUserId: req.user!.id,
      adminId: req.platformAdmin!.id,
      reason: body.reason,
    });
    res.status(200).json(result);
  });

  router.get('/tenants/:id/customers', anyAdmin, async (req, res) => {
    const { id } = UuidIdParamSchema.parse(req.params);
    const query = AdminPaginationQuerySchema.parse(req.query);
    const result = await adminService.inspectTenantCustomers({
      admin: req.platformAdmin!,
      actorUserId: req.user!.id,
      businessId: id,
      q: query.q,
      limit: query.limit,
      offset: query.offset,
    });
    res.status(200).json(result);
  });

  router.get('/tenants/:id/ledger', anyAdmin, async (req, res) => {
    const { id } = UuidIdParamSchema.parse(req.params);
    const query = TenantLedgerQuerySchema.parse(req.query);
    const result = await adminService.inspectTenantLedger({
      admin: req.platformAdmin!,
      actorUserId: req.user!.id,
      businessId: id,
      customerId: query.customer_id,
      limit: query.limit,
      offset: query.offset,
    });
    res.status(200).json(result);
  });

  router.get('/users', anyAdmin, async (req, res) => {
    const query = AdminPaginationQuerySchema.parse(req.query);
    const result = await adminService.listUsers(query);
    res.status(200).json(result);
  });

  router.post('/users/:id/disable', superAdminOnly, async (req, res) => {
    const { id } = UuidIdParamSchema.parse(req.params);
    const body = DisableUserBodySchema.parse(req.body);
    const result = await adminService.setUserDisabled({
      targetUserId: id,
      disabled: true,
      actorUserId: req.user!.id,
      adminId: req.platformAdmin!.id,
      reason: body.reason,
    });
    res.status(200).json(result);
  });

  router.post('/users/:id/enable', superAdminOnly, async (req, res) => {
    const { id } = UuidIdParamSchema.parse(req.params);
    const body = TenantStatusActionBodySchema.parse(req.body ?? {});
    const result = await adminService.setUserDisabled({
      targetUserId: id,
      disabled: false,
      actorUserId: req.user!.id,
      adminId: req.platformAdmin!.id,
      reason: body.reason ?? 'Re-enabled by super_admin',
    });
    res.status(200).json(result);
  });

  router.get('/ai', anyAdmin, async (req, res) => {
    const query = AdminAiQuerySchema.parse(req.query);
    const result = await adminService.getAiMonitoring(query);
    res.status(200).json(result);
  });

  router.get('/whatsapp', anyAdmin, async (req, res) => {
    const query = AdminWhatsAppQuerySchema.parse(req.query);
    const result = await adminService.getWhatsAppMonitoring(query);
    res.status(200).json(result);
  });

  router.get('/audit-logs', anyAdmin, async (req, res) => {
    const query = AdminAuditLogsQuerySchema.parse(req.query);
    const result = await adminService.listAuditLogs(query);
    res.status(200).json(result);
  });

  router.get('/admins', anyAdmin, async (_req, res) => {
    const result = await adminService.listPlatformAdmins();
    res.status(200).json(result);
  });

  router.get('/grants', anyAdmin, async (req, res) => {
    const result = await adminService.listGrants(req.platformAdmin!);
    res.status(200).json(result);
  });

  router.post('/grants', superAdminOnly, async (req, res) => {
    const body = CreateSupportGrantBodySchema.parse(req.body);
    const result = await adminService.createGrant({
      grantorAdmin: req.platformAdmin!,
      actorUserId: req.user!.id,
      targetAdminId: body.admin_id,
      businessId: body.business_id,
      reason: body.reason,
      durationMinutes: body.duration_minutes,
    });
    res.status(201).json(result);
  });

  router.post('/grants/:id/revoke', superAdminOnly, async (req, res) => {
    const { id } = UuidIdParamSchema.parse(req.params);
    const result = await adminService.revokeGrant({
      grantId: id,
      grantorAdmin: req.platformAdmin!,
      actorUserId: req.user!.id,
    });
    res.status(200).json(result);
  });

  return router;
}
