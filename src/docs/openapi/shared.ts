/** Building blocks shared by the OpenAPI paths and schemas. */

export const decimalString = (description: string, example: string): Record<string, unknown> => ({
  oneOf: [{ type: 'string', pattern: '^\\d+(\\.\\d+)?$' }, { type: 'number' }],
  description: `${description} Send as a decimal string (preferred) or a JSON number.`,
  example,
});

export const errorResponse = (description: string, code: string): Record<string, unknown> => ({
  description,
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/Error' },
      example: {
        error: { code, message: '...', details: [] },
        requestId: '6f1c8d2e-0b7a-4f3e-9c41-2d5e8a7b9c10',
      },
    },
  },
});

export const secured = [{ ApiKeyAuth: [] }];

/** Responses every authenticated /api/v1 operation can return. */
export const securedErrorResponses = {
  '401': errorResponse('Missing or invalid API key', 'UNAUTHORIZED'),
  '429': errorResponse(
    'Too many requests: too many failed authentication attempts from this IP (RATE_LIMITED) ' +
      'or the per-partner quota is used up ' +
      '(PARTNER_QUOTA_EXCEEDED); see Retry-After',
    'RATE_LIMITED',
  ),
  '500': errorResponse('Unexpected error (details are never exposed)', 'INTERNAL_ERROR'),
};
/** Response number formats: plain decimal strings; money always has exactly 2 decimals. */
export const DECIMAL = '^\\d+(\\.\\d+)?$';
export const MONEY = '^\\d+\\.\\d{2}$';
