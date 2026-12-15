import { Router } from 'express';
import { z } from 'zod';
import {
  AiSalesAnalysisQuerySchema,
  DailyReportQuerySchema,
  MonthlyReportQuerySchema,
  StatementPdfQuerySchema,
  StatementQuerySchema,
  TrendReportQuerySchema,
} from '@hisabai/shared';
import { AppError } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/requireRole.js';
import type { createSalesAnalysisService } from '../modules/insights/salesAnalysisService.js';
import type { createCustomerService } from '../modules/khata/customerService.js';
import type { createLedgerService } from '../modules/khata/ledgerService.js';
import {
  generateCustomerStatementPdf,
  generateDailyReportPdf,
  generateMonthlyReportPdf,
  generateOutstandingReportPdf,
} from '../modules/khata/reportPdfService.js';
import type { createSubscriptionService } from '../modules/subscriptions/subscriptionService.js';

const LedgerCustomerParamsSchema = z.object({
  customerId: z.string().uuid('Invalid customerId'),
});

export interface LedgerRouterDeps {
  ledgerService: ReturnType<typeof createLedgerService>;
  customerService?: ReturnType<typeof createCustomerService>;
  salesAnalysisService?: ReturnType<typeof createSalesAnalysisService>;
  subscriptionService?: ReturnType<typeof createSubscriptionService>;
}

export function createLedgerRouter({ ledgerService }: LedgerRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');

  // Registered before /:customerId so "summary" is never treated as a customerId.
  router.get('/summary', memberRoles, async (req, res) => {
    const summary = await ledgerService.getBusinessSummary(req.business!.id);
    res.status(200).json(summary);
  });

  router.get('/:customerId', memberRoles, async (req, res) => {
    const { customerId } = LedgerCustomerParamsSchema.parse(req.params);
    const range = StatementQuerySchema.parse(req.query);
    const statement = await ledgerService.getStatement(req.business!.id, customerId, range);

    res.status(200).json(statement);
  });

  return router;
}

export function createReportsRouter({
  ledgerService,
  customerService,
  salesAnalysisService,
  subscriptionService,
}: LedgerRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');

  router.get('/daily', memberRoles, async (req, res) => {
    const query = DailyReportQuerySchema.parse(req.query);
    const summary = await ledgerService.getDailySummary(req.business!.id, query.date);

    res.status(200).json(summary);
  });

  router.get('/monthly', memberRoles, async (req, res) => {
    const query = MonthlyReportQuerySchema.parse(req.query);
    const report = await ledgerService.getMonthlySummary(req.business!.id, query.month);

    res.status(200).json(report);
  });

  router.get('/trend', memberRoles, async (req, res) => {
    const query = TrendReportQuerySchema.parse(req.query);
    const trend = await ledgerService.getTrend(req.business!.id, query.granularity);

    res.status(200).json(trend);
  });

  router.get('/outstanding', memberRoles, async (req, res) => {
    const report = await ledgerService.getOutstandingReport(req.business!.id);

    res.status(200).json(report);
  });

  router.get('/ai-analysis', memberRoles, async (req, res) => {
    if (!salesAnalysisService) {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'AI sales analysis is not configured');
    }

    const query = AiSalesAnalysisQuerySchema.parse(req.query);
    if (subscriptionService) {
      const quota = await subscriptionService.consumeQuota(req.business!.id, 'ai_requests');
      if (quota.blocked100) {
        throw new AppError(
          429,
          'RATE_LIMITED',
          `Monthly AI analysis limit (${quota.limit}) reached for your current plan`,
        );
      }
    }

    const analysis = await salesAnalysisService.analyzeBusinessSales({
      businessId: req.business!.id,
      businessType: req.business!.business_type,
      period: query.period,
    });
    res.status(200).json(analysis);
  });

  router.get('/statement.pdf', memberRoles, async (req, res) => {
    const query = StatementPdfQuerySchema.parse(req.query);
    const statement = await ledgerService.getStatement(req.business!.id, query.customer_id, {
      from: query.from,
      to: query.to,
    });
    const customer = customerService
      ? await customerService.getById(req.business!.id, query.customer_id)
      : {
          id: query.customer_id,
          business_id: req.business!.id,
          name: 'Customer',
          name_normalized: 'customer',
          phone: null,
          archived_at: null,
          created_at: '',
          balance: statement.current_balance,
        };

    const pdf = await generateCustomerStatementPdf({
      businessName: req.business!.name,
      customer,
      statement,
    });

    const safeSlug =
      customer.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 30) || 'customer';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="hisabai-statement-${safeSlug}.pdf"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(pdf);
  });

  router.get('/daily.pdf', memberRoles, async (req, res) => {
    const query = DailyReportQuerySchema.parse(req.query);
    const report = await ledgerService.getDailySummary(req.business!.id, query.date);
    const pdf = await generateDailyReportPdf({
      businessName: req.business!.name,
      report,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="hisabai-daily-${report.date}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(pdf);
  });

  router.get('/monthly.pdf', memberRoles, async (req, res) => {
    const query = MonthlyReportQuerySchema.parse(req.query);
    const report = await ledgerService.getMonthlySummary(req.business!.id, query.month);
    const pdf = await generateMonthlyReportPdf({
      businessName: req.business!.name,
      report,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="hisabai-monthly-${report.month}.pdf"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(pdf);
  });

  router.get('/outstanding.pdf', memberRoles, async (req, res) => {
    const report = await ledgerService.getOutstandingReport(req.business!.id);
    const pdf = await generateOutstandingReportPdf({
      businessName: req.business!.name,
      report,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="hisabai-outstanding.pdf"');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(pdf);
  });

  return router;
}
