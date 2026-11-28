import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import type { AppConfig } from '../config/app.config';
import { buildOpenApiDocument } from '../docs/openapi';

/**
 * API documentation, mounted at /docs (public, no API key):
 *   GET /docs               Swagger UI
 *   GET /docs/openapi.json  the OpenAPI 3.1 document
 * The document is built once at startup from code constants (src/docs/openapi.ts).
 */
export const createDocsRouter = (config: AppConfig): Router => {
  const document = buildOpenApiDocument(config);
  const router = Router();

  router.get('/openapi.json', (_req, res) => {
    res.json(document);
  });
  router.use('/', swaggerUi.serve, swaggerUi.setup(document));

  return router;
};
