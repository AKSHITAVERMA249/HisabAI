import { Router } from 'express';
import { z } from 'zod';
import {
  CreateFatSnfRateBodySchema,
  CreateMilkRateBodySchema,
  GenerateSettlementBodySchema,
  IsoDateOnlySchema,
  ListMilkRecordsQuerySchema,
  MonthKeySchema,
  RecordMilkEntryBodySchema,
  ReverseSettlementBodySchema,
  UpdateDairySettingsBodySchema,
} from '@hisabai/shared';
import { requireRole } from '../middleware/requireRole.js';
import { generateDairySettlementPdf } from '../modules/dairy/dairyPdfService.js';
import type { createDairyService } from '../modules/dairy/dairyService.js';

export interface DairyRouterDeps {
  dairyService: ReturnType<typeof createDairyService>;
}

const SettlementIdParamsSchema = z.object({
  id: z.string().uuid('Invalid settlement id'),
});

export function createDairyRouter({ dairyService }: DairyRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');
  const managerRoles = requireRole('owner', 'manager');

  router.get('/settings', memberRoles, async (req, res) => {
    const settings = await dairyService.getSettings(req.business!.id);
    res.json({ settings });
  });

  router.patch('/settings', managerRoles, async (req, res) => {
    const body = UpdateDairySettingsBodySchema.parse(req.body);
    const settings = await dairyService.updateSettings(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      body.allow_multiple_entries_per_session,
    );
    res.json({ settings });
  });

  router.get('/rates', memberRoles, async (req, res) => {
    const rates = await dairyService.listRates(req.business!.id);
    res.json({ rates });
  });

  router.post('/rates', managerRoles, async (req, res) => {
    const body = CreateMilkRateBodySchema.parse(req.body);
    const rate = await dairyService.setRate(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      {
        rate: body.rate,
        effectiveFrom: body.effective_from,
      },
    );
    res.status(201).json({ rate });
  });

  router.get('/rate-chart', memberRoles, async (req, res) => {
    const rates = await dairyService.listFatSnfRates(req.business!.id);
    res.json({ rates });
  });

  router.post('/rate-chart', managerRoles, async (req, res) => {
    const body = CreateFatSnfRateBodySchema.parse(req.body);
    const rate = await dairyService.addFatSnfRate(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      {
        minFat: body.min_fat,
        maxFat: body.max_fat,
        minSnf: body.min_snf,
        maxSnf: body.max_snf,
        rate: body.rate,
        effectiveFrom: body.effective_from,
      },
    );
    res.status(201).json({ rate });
  });

  router.get('/records', memberRoles, async (req, res) => {
    const query = ListMilkRecordsQuerySchema.parse(req.query);
    const records = await dairyService.listRecords(req.business!.id, {
      date: query.date,
      from: query.from,
      to: query.to,
      session: query.session,
      customerId: query.customer_id,
    });
    res.json({ records });
  });

  router.post('/records', memberRoles, async (req, res) => {
    const body = RecordMilkEntryBodySchema.parse(req.body);
    const result = await dairyService.recordMilk(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      {
        customerId: body.customer_id,
        recordDate: body.record_date,
        session: body.session,
        quantityLitres: body.quantity_litres,
        fat: body.fat,
        snf: body.snf,
        rate: body.rate,
        idempotencyKey: body.idempotency_key,
      },
    );
    res.status(result.deduplicated ? 200 : 201).json(result);
  });

  router.get('/summary', memberRoles, async (req, res) => {
    const date = req.query.date ? IsoDateOnlySchema.parse(req.query.date) : undefined;
    const summary = await dairyService.getDailyCollection(req.business!.id, date);
    res.json({ summary });
  });

  router.get('/monthly', memberRoles, async (req, res) => {
    const month = req.query.month ? MonthKeySchema.parse(req.query.month) : undefined;
    const report = await dairyService.getCustomerMonthlyTotals(req.business!.id, month);
    res.json(report);
  });

  router.get('/settlements', memberRoles, async (req, res) => {
    const customerId = req.query.customer_id
      ? z.string().uuid('Invalid customer_id').parse(req.query.customer_id)
      : undefined;
    const settlements = await dairyService.listSettlements(req.business!.id, customerId);
    res.json({ settlements });
  });

  router.post('/settlements', managerRoles, async (req, res) => {
    const body = GenerateSettlementBodySchema.parse(req.body);
    const result = await dairyService.generateSettlement(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      {
        customerId: body.customer_id,
        periodStart: body.period_start,
        periodEnd: body.period_end,
        deductions: body.deductions,
        idempotencyKey: body.idempotency_key,
      },
    );
    res.status(result.deduplicated ? 200 : 201).json(result);
  });

  router.post('/settlements/:id/reverse', managerRoles, async (req, res) => {
    const { id } = SettlementIdParamsSchema.parse(req.params);
    const body = ReverseSettlementBodySchema.parse(req.body);
    const settlement = await dairyService.reverseSettlement(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      {
        settlementId: id,
        reason: body.reason,
        idempotencyKey: body.idempotency_key,
      },
    );
    res.json({ settlement });
  });

  router.get('/settlements/:id/pdf', memberRoles, async (req, res) => {
    const { id } = SettlementIdParamsSchema.parse(req.params);
    const { settlement, records } = await dairyService.getSettlementWithRecords(
      req.business!.id,
      id,
    );
    const pdfBuffer = await generateDairySettlementPdf({
      businessName: req.business!.name,
      settlement,
      records,
    });
    res
      .status(200)
      .setHeader('Content-Type', 'application/pdf')
      .setHeader(
        'Content-Disposition',
        `attachment; filename="dairy-settlement-${settlement.id.slice(0, 8)}.pdf"`,
      )
      .send(pdfBuffer);
  });

  return router;
}
