import { Router } from 'express';
import { z } from 'zod';
import {
  CreateCustomerBodySchema,
  CustomerSearchQuerySchema,
  UpdateCustomerBodySchema,
} from '@hisabai/shared';
import { requireRole } from '../middleware/requireRole.js';
import type { createCustomerService } from '../modules/khata/customerService.js';

const CustomerIdParamsSchema = z.object({
  id: z.string().uuid('Invalid customer id'),
});

export interface CustomersRouterDeps {
  customerService: ReturnType<typeof createCustomerService>;
}

export function createCustomersRouter({ customerService }: CustomersRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');

  router.post('/', memberRoles, async (req, res) => {
    const body = CreateCustomerBodySchema.parse(req.body);
    const customer = await customerService.create(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      body,
    );

    res.status(201).json({ customer });
  });

  router.get('/', memberRoles, async (req, res) => {
    const query = CustomerSearchQuerySchema.parse(req.query);
    const result = await customerService.searchPaginated(req.business!.id, {
      q: query.q,
      includeArchived: query.include_archived === 'true',
      filter: query.filter,
      limit: query.limit,
      offset: query.offset,
    });

    res.status(200).json(result);
  });

  router.get('/:id', memberRoles, async (req, res) => {
    const { id } = CustomerIdParamsSchema.parse(req.params);
    const customer = await customerService.getById(req.business!.id, id);

    res.status(200).json({ customer });
  });

  router.patch('/:id', memberRoles, async (req, res) => {
    const { id } = CustomerIdParamsSchema.parse(req.params);
    const body = UpdateCustomerBodySchema.parse(req.body);
    const customer = await customerService.update(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      id,
      body,
    );

    res.status(200).json({ customer });
  });

  return router;
}
