import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { openApiSpec } from '../src/docs/openapi';

describe('OpenAPI / Swagger Documentation & Health Endpoint', () => {
  it('serves GET /health with expected service status', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      service: 'tomato-live',
      status: 'healthy',
    });
  });

  it('serves OpenAPI JSON specification at GET /docs/openapi.json documenting all required endpoints', async () => {
    const res = await request(app).get('/docs/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');

    const documentedPaths = Object.keys(res.body.paths);
    expect(documentedPaths).toEqual(
      expect.arrayContaining([
        '/health',
        '/api/auth/register',
        '/api/auth/login',
        '/api/auth/refresh',
        '/api/auth/me',
        '/api/auth/logout',
        '/api/orders',
        '/api/orders/{id}',
        '/api/orders/{id}/status',
        '/api/orders/{id}/track',
        '/api/riders/{id}/location',
        '/api/riders/{id}/offers',
        '/api/riders/{id}/offers/{offerId}/accept',
        '/api/payments/webhook',
        '/api/support/ask',
        '/api/eval/actors',
      ]),
    );
    expect(openApiSpec.components.securitySchemes.bearerAuth).toBeDefined();
  });

  it('serves Swagger UI HTML at GET /docs/', async () => {
    const res = await request(app).get('/docs/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('Swagger UI');
  });
});
