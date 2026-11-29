/**
 * Business-rule failures, free of HTTP concerns. The HTTP layer decides how each
 * one is presented (src/errors/domain-error.mapper.ts).
 */
export abstract class DomainError extends Error {}

export class OrderNotFoundError extends DomainError {
  constructor(public readonly orderId: string) {
    super(`Order ${orderId} not found`);
    this.name = 'OrderNotFoundError';
  }
}

/** The order would not trade anything: every line rounds down to zero shares. */
export class OrderNotExecutableError extends DomainError {
  constructor(
    public readonly quantityPrecision: number,
    public readonly lineProblems: readonly { readonly index: number; readonly message: string }[],
  ) {
    super(
      'Order would not trade anything: no stock receives enough of totalAmount to buy the ' +
        `smallest allowed quantity (${quantityPrecision} decimal places). Increase totalAmount.`,
    );
    this.name = 'OrderNotExecutableError';
  }
}

/** The in-memory order store has reached its configured size (MAX_STORED_ORDERS). */
export class StorageFullError extends DomainError {
  constructor(public readonly maxOrders: number) {
    super(
      `Order storage is full (${maxOrders} orders, MAX_STORED_ORDERS). Orders are kept in ` +
        'memory until the service restarts; no new orders can be accepted until then.',
    );
    this.name = 'StorageFullError';
  }
}
