import { Router } from 'express';
import {
  CreateReminderBodySchema,
  ReminderStatusSchema,
  UpdateReminderSettingsBodySchema,
} from '@hisabai/shared';
import { requireRole } from '../middleware/requireRole.js';
import type { createReminderService } from '../modules/reminders/reminderService.js';

export interface RemindersRouterDeps {
  reminderService: ReturnType<typeof createReminderService>;
}

export function createRemindersRouter({ reminderService }: RemindersRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');
  const managerRoles = requireRole('owner', 'manager');

  router.get('/settings', memberRoles, async (req, res) => {
    const settings = await reminderService.getSettings(req.business!.id);
    res.json({ settings });
  });

  router.patch('/settings', managerRoles, async (req, res) => {
    const body = UpdateReminderSettingsBodySchema.parse(req.body);
    const settings = await reminderService.updateSettings({
      businessId: req.business!.id,
      actorId: req.user!.id,
      autoRemindersEnabled: body.auto_reminders_enabled,
      intervalsDays: body.intervals_days,
      dedupWindowHours: body.dedup_window_hours,
    });
    res.json({ settings });
  });

  router.get('/', memberRoles, async (req, res) => {
    const status = req.query.status ? ReminderStatusSchema.parse(req.query.status) : undefined;
    const reminders = await reminderService.listReminders(req.business!.id, status);
    res.json({ reminders });
  });

  router.post('/', managerRoles, async (req, res) => {
    const body = CreateReminderBodySchema.parse(req.body);
    if (!body.scheduled_at && body.reminder_type === 'manual') {
      const dispatch = await reminderService.createAndSendManualReminder({
        businessId: req.business!.id,
        customerId: body.customer_id,
        actorId: req.user!.id,
        includePaymentLink: body.include_payment_link,
      });
      res.status(201).json({ reminder: dispatch.reminder, dispatch });
      return;
    }

    const reminder = await reminderService.createReminder({
      businessId: req.business!.id,
      customerId: body.customer_id,
      actorId: req.user!.id,
      reminderType: body.reminder_type,
      scheduledAt: body.scheduled_at,
      approveImmediately: !body.scheduled_at,
    });
    res.status(201).json({ reminder });
  });

  return router;
}

export function createInternalRemindersRouter({ reminderService }: RemindersRouterDeps): Router {
  const router = Router();

  router.post('/run', async (_req, res) => {
    const summary = await reminderService.runScheduledReminders();
    res.status(200).json({ ok: true, ...summary });
  });

  return router;
}
