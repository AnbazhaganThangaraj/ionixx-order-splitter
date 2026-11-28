import type { Request, Response } from 'express';
import type { OrderUseCases } from '../services/order.service';
import type { CreateOrderCommand, ListOrdersQuery } from '../types/order.commands';
import { getPartnerId } from '../utils/http';
import {
  createOrderSchema,
  listOrdersQuerySchema,
  orderIdParamSchema,
} from '../validators/order.validator';
import { parseOrThrow } from '../validators/parse';

/**
 * Thin HTTP adapter. Each handler does three things: read and validate the input,
 * call the service, send the response. Invalid input throws a ValidationError (400),
 * and Express 5 passes any thrown error to the error middleware automatically.
 *
 * The type annotations on the validated values (e.g. `CreateOrderCommand`) make
 * TypeScript check that the validator's output matches what the service expects.
 */
export class OrderController {
  constructor(private readonly service: OrderUseCases) {}

  /** POST /api/v1/orders */
  create = async (req: Request, res: Response): Promise<void> => {
    const partnerId = getPartnerId(res.locals); // set by the auth middleware
    const command: CreateOrderCommand = parseOrThrow(createOrderSchema, req.body);

    const order = await this.service.createOrder(partnerId, command);

    res.status(201).location(`${req.baseUrl}/${order.orderId}`).json(order);
  };

  /** GET /api/v1/orders?limit&offset&orderType */
  list = async (req: Request, res: Response): Promise<void> => {
    const partnerId = getPartnerId(res.locals);
    const query: ListOrdersQuery = parseOrThrow(listOrdersQuerySchema, req.query, 'query');

    const page = await this.service.listOrders(partnerId, query);

    res.status(200).json({
      data: page.items,
      pagination: { limit: query.limit, offset: query.offset, total: page.total },
    });
  };

  /** GET /api/v1/orders/:orderId */
  getById = async (req: Request, res: Response): Promise<void> => {
    const partnerId = getPartnerId(res.locals);
    const { orderId } = parseOrThrow(orderIdParamSchema, req.params, 'params');

    const order = await this.service.getOrder(partnerId, orderId);

    res.status(200).json(order);
  };
}
