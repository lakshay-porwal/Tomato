export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live Backend API',
    version: '1.0.0',
    description:
      'Production-grade real-time food delivery backend featuring JWT auth, transactional order state machine, idempotency, HMAC payment webhooks, Redis GEO rider tracking, BullMQ outbox dispatch, SSE live tracking with Haversine ETA, and grounded AI support.',
  },
  servers: [
    {
      url: '/',
      description: 'Current server',
    },
  ],
  tags: [
    { name: 'Health', description: 'Service liveness endpoint' },
    { name: 'Auth', description: 'User registration, login, profile, and logout' },
    { name: 'Orders', description: 'Order creation, retrieval, and atomic state transitions' },
    { name: 'Tracking', description: 'Real-time Server-Sent Events (SSE) tracking & ETA' },
    { name: 'Riders', description: 'Rider GPS ingestion, pending offers, and atomic offer acceptance' },
    { name: 'Payments', description: 'Payment provider webhook ingestion with HMAC verification' },
    { name: 'Support', description: 'Grounded AI customer support with tool calling' },
    { name: 'Evaluation', description: 'AccioJob evaluation actor seeding (gated by ENABLE_EVAL_ENDPOINTS)' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Readable error message' },
            },
          },
        },
      },
      SafeUser: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string', example: 'Lakshay' },
          email: { type: 'string', format: 'email', example: 'lakshay@example.com' },
          role: { type: 'string', enum: ['CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN'] },
        },
      },
      Order: {
        type: 'object',
        required: ['id', 'status', 'total'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          customerId: { type: 'string', format: 'uuid' },
          restaurantId: { type: 'string', format: 'uuid' },
          riderId: { type: 'string', format: 'uuid', nullable: true },
          status: {
            type: 'string',
            enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
          },
          paymentStatus: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
          total: { type: 'string', example: '400.00' },
          deliveryLatitude: { type: 'number', nullable: true, example: 25.2318 },
          deliveryLongitude: { type: 'number', nullable: true, example: 75.8648 },
          estimatedEtaMinutes: { type: 'integer', nullable: true, example: 8 },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          restaurant: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              name: { type: 'string' },
            },
          },
          rider: {
            type: 'object',
            nullable: true,
            properties: {
              id: { type: 'string', format: 'uuid' },
              userId: { type: 'string', format: 'uuid' },
              name: { type: 'string' },
            },
          },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                menuItemId: { type: 'string', format: 'uuid' },
                name: { type: 'string' },
                quantity: { type: 'integer' },
                unitPrice: { type: 'string', example: '200.00' },
                subtotal: { type: 'string', example: '400.00' },
              },
            },
          },
          payment: {
            type: 'object',
            nullable: true,
            properties: {
              id: { type: 'string', format: 'uuid' },
              amount: { type: 'string', example: '400.00' },
              status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
            },
          },
        },
      },
    },
    responses: {
      RateLimitExceeded: {
        description: 'Rate limit exceeded (HTTP 429)',
        headers: {
          'RateLimit-Limit': { schema: { type: 'integer' } },
          'RateLimit-Remaining': { schema: { type: 'integer' } },
          'RateLimit-Reset': { schema: { type: 'integer' } },
          'Retry-After': { schema: { type: 'integer' } },
        },
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
            example: {
              error: {
                code: 'RATE_LIMIT_EXCEEDED',
                message: 'Too many requests. Please try again later.',
              },
            },
          },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'Health check',
        responses: {
          '200': {
            description: 'Service is healthy',
            content: {
              'application/json': {
                example: { success: true, service: 'tomato-live', status: 'healthy' },
              },
            },
          },
        },
      },
    },
    '/ready': {
      get: {
        tags: ['Health'],
        summary: 'Readiness check (PostgreSQL & Redis)',
        responses: {
          '200': {
            description: 'Service and backing dependencies are ready',
            content: {
              'application/json': {
                example: {
                  success: true,
                  service: 'tomato-live',
                  status: 'ready',
                  dependencies: { postgres: 'up', redis: 'up' },
                },
              },
            },
          },
          '503': {
            description: 'PostgreSQL or Redis unavailable',
            content: {
              'application/json': {
                example: { success: false, service: 'tomato-live', status: 'degraded' },
              },
            },
          },
        },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a CUSTOMER, RESTAURANT, or RIDER account',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string', minLength: 2, maxLength: 100 },
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8, maxLength: 72 },
                  role: { type: 'string', enum: ['CUSTOMER', 'RESTAURANT', 'RIDER'], default: 'CUSTOMER' },
                  restaurant_name: { type: 'string' },
                  latitude: { type: 'number' },
                  longitude: { type: 'number' },
                  capacity: { type: 'integer' },
                },
              },
              example: {
                name: 'Lakshay',
                email: 'lakshay@example.com',
                password: 'StrongPassword123',
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Customer created with JWT token',
            content: {
              'application/json': {
                example: {
                  user: {
                    id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
                    name: 'Lakshay',
                    email: 'lakshay@example.com',
                    role: 'CUSTOMER',
                  },
                  token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
                },
              },
            },
          },
          '400': { description: 'Validation error', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '409': { description: 'Email already exists', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '429': { $ref: '#/components/responses/RateLimitExceeded' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate user and obtain JWT',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 1 },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Login succeeded',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    user: { $ref: '#/components/schemas/SafeUser' },
                    token: { type: 'string' },
                  },
                },
              },
            },
          },
          '401': { description: 'Invalid credentials', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '429': { $ref: '#/components/responses/RateLimitExceeded' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get authenticated user profile',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'Current user profile',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { user: { $ref: '#/components/schemas/SafeUser' } } },
              },
            },
          },
          '401': { description: 'Missing, invalid, or expired JWT', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '429': { $ref: '#/components/responses/RateLimitExceeded' },
        },
      },
    },
    '/api/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke cached session in Redis and acknowledge client logout',
        responses: {
          '200': {
            description: 'Logout acknowledged',
            content: {
              'application/json': {
                example: {
                  message:
                    'Logged out. Cached session revoked in Redis; remove tokens on the client for stateless JWT clients.',
                },
              },
            },
          },
        },
      },
    },
    '/api/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate 7-day refresh token for a fresh 1-day access token',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['refresh_token'],
                properties: {
                  refresh_token: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Fresh access & refresh tokens issued' },
          '401': { description: 'Invalid or expired refresh token' },
        },
      },
    },
    '/api/orders': {
      get: {
        tags: ['Orders'],
        summary: 'List role-scoped orders for the authenticated user',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Array of orders ordered newest first' },
        },
      },
      post: {
        tags: ['Orders'],
        summary: 'Create an order idempotently (Role: CUSTOMER)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 255 },
            description: 'Unique idempotency key for safe retries',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurant_id', 'items'],
                properties: {
                  restaurant_id: { type: 'string', format: 'uuid' },
                  items: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 50,
                    items: {
                      type: 'object',
                      required: ['menu_item_id', 'quantity'],
                      properties: {
                        menu_item_id: { type: 'string', format: 'uuid' },
                        quantity: { type: 'integer', minimum: 1, maximum: 50 },
                      },
                    },
                  },
                  delivery_lat: { type: 'number', minimum: -90, maximum: 90, example: 25.2318 },
                  delivery_lng: { type: 'number', minimum: -180, maximum: 180, example: 75.8648 },
                  payment_method: { type: 'string', enum: ['ONLINE', 'UPI', 'COD'], default: 'ONLINE' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Order created',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { order: { $ref: '#/components/schemas/Order' } } },
              },
            },
          },
          '200': { description: 'Idempotent replay returning original order' },
          '400': { description: 'Validation error or missing Idempotency-Key', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '403': { description: 'Only CUSTOMER allowed', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '409': { description: 'Idempotency-Key reused with different request', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '429': { $ref: '#/components/responses/RateLimitExceeded' },
        },
      },
    },
    '/api/orders/stream': {
      get: {
        tags: ['Tracking'],
        summary: 'Real-time SSE stream of role-scoped order and offer updates',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'SSE event stream (ready, order_update, heartbeat)' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        tags: ['Orders'],
        summary: 'Retrieve order details (owner CUSTOMER, RESTAURANT, assigned RIDER, or ADMIN)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: 'Order details',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { order: { $ref: '#/components/schemas/Order' } } },
              },
            },
          },
          '403': { description: 'Ownership or role check failed', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '404': { description: 'Order not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '429': { $ref: '#/components/responses/RateLimitExceeded' },
        },
      },
    },
    '/api/orders/{id}/status': {
      patch: {
        tags: ['Orders'],
        summary: 'Transition order status atomically (PATCH or POST)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: {
                    type: 'string',
                    enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Order status updated',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { order: { $ref: '#/components/schemas/Order' } } },
              },
            },
          },
          '403': { description: 'Insufficient role or ownership', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '409': { description: 'Illegal transition, payment not succeeded, or rider not assigned', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
      post: {
        tags: ['Orders'],
        summary: 'Transition order status atomically (POST alias)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: {
                    type: 'string',
                    enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Order status updated' },
          '409': { description: 'Invalid transition', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Tracking'],
        summary: 'Live order tracking via Server-Sent Events (Role: owning CUSTOMER)',
        description:
          'Streams `text/event-stream` with `Cache-Control: no-cache` and `Connection: keep-alive` backed by Redis Pub/Sub (`order:tracking:<orderId>`). Emits `snapshot` on connect/reconnect, `location` (`{"lat":25.21,"lng":75.86,"eta_minutes":8}`), `status` (`{"status":"PICKED_UP"}`), and `heartbeat` events. Automatically closes after `DELIVERED` or `CANCELLED`.',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'Last-Event-ID', in: 'header', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: 'SSE event stream',
            content: {
              'text/event-stream': {
                example:
                  'retry: 3000\n\nid: 1734848000000\nevent: snapshot\ndata: {"order_id":"uuid","status":"READY","location":{"lat":25.21,"lng":75.86},"eta_minutes":8}\n\nevent: location\ndata: {"lat":25.21,"lng":75.86,"eta_minutes":8}\n\nevent: status\ndata: {"status":"PICKED_UP"}\n\n',
              },
            },
          },
          '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '403': { description: 'Customer does not own order', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        summary: 'Update rider GPS coordinates in Redis GEO (Role: owning RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['lat', 'lng'],
                properties: {
                  lat: { type: 'number', minimum: -90, maximum: 90, example: 25.2138 },
                  lng: { type: 'number', minimum: -180, maximum: 180, example: 75.8648 },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Location ingested into Redis GEO and heartbeat updated' },
          '400': { description: 'Invalid coordinates', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '403': { description: 'Rider does not own profile', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '429': { $ref: '#/components/responses/RateLimitExceeded' },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'],
        summary: 'List active pending dispatch offers for rider (Role: owning RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: 'Pending offers',
            content: {
              'application/json': {
                example: {
                  offers: [
                    {
                      offer_id: 'offer_uuid',
                      order_id: 'order_uuid',
                    },
                  ],
                },
              },
            },
          },
          '403': { description: 'Forbidden', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'],
        summary: 'Atomically accept a dispatch offer (Role: owning RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Offer accepted, rider assigned, and activeOrders incremented' },
          '409': { description: 'Offer expired/not pending, rider offline, or rider at capacity', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/reject': {
      post: {
        tags: ['Riders'],
        summary: 'Atomically reject a pending dispatch offer and trigger re-dispatch (Role: owning RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Offer rejected and re-dispatch scheduled if order remains READY' },
          '409': { description: 'Offer already resolved or expired', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/riders/{id}/offline': {
      post: {
        tags: ['Riders'],
        summary: 'Go offline, expire pending offers, and re-dispatch unassigned orders (Role: owning RIDER)',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { description: 'Rider marked offline and active pending offers expired/re-dispatched' },
          '403': { description: 'Forbidden', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        tags: ['Payments'],
        summary: 'Mock payment provider webhook with raw-body HMAC-SHA256 verification',
        parameters: [
          {
            name: 'X-Signature',
            in: 'header',
            required: true,
            schema: { type: 'string', example: 't=1734848000,v1=<hex_hmac_sha256>' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              example: {
                id: 'evt_123',
                type: 'payment.succeeded',
                data: {
                  order_id: 'order_uuid',
                  amount: 400,
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Webhook processed or duplicate safely acknowledged' },
          '400': { description: 'Invalid payload or amount mismatch', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '401': { description: 'Invalid or expired X-Signature', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/support/ask': {
      post: {
        tags: ['Support'],
        summary: 'Ask AI customer support about an order (Role: owning CUSTOMER)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['order_id', 'question'],
                properties: {
                  order_id: { type: 'string', format: 'uuid' },
                  question: { type: 'string', minLength: 1, maxLength: 1000 },
                },
              },
              example: {
                order_id: 'order_uuid',
                question: 'Where is my order?',
              },
            },
          },
        },
        responses: {
          '200': { description: 'Grounded AI or deterministic fallback answer with verified order data' },
          '403': { description: 'Order belongs to another user', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '404': { description: 'Order not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          '429': { $ref: '#/components/responses/RateLimitExceeded' },
        },
      },
    },
    '/api/payments/upi/confirm': {
      post: {
        tags: ['Payments'],
        summary: 'Confirm interactive UPI payment for a customer order',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'UPI payment confirmed and order marked SUCCEEDED' },
        },
      },
    },
    '/api/restaurants': {
      get: {
        tags: ['Orders'],
        summary: 'List all restaurants with available menu item counts',
        responses: {
          '200': { description: 'List of restaurants' },
        },
      },
    },
    '/api/restaurants/me': {
      get: {
        tags: ['Orders'],
        summary: 'Get authenticated restaurant owner profile',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Authenticated restaurant profile' },
        },
      },
    },
    '/api/riders/me': {
      get: {
        tags: ['Riders'],
        summary: 'Get authenticated rider profile and Redis GEO location',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Authenticated rider profile' },
        },
      },
    },
    '/api/restaurants/{id}/menu': {
      get: {
        tags: ['Orders'],
        summary: 'List available menu items for a restaurant',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': {
            description: 'Available menu items',
          },
          '404': {
            description: 'Restaurant not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        tags: ['Evaluation'],
        summary: 'Bulk seed evaluation riders, restaurants, and customers (requires ENABLE_EVAL_ENDPOINTS=true)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              example: {
                riders: 100,
                restaurants: 10,
                customers: 100,
                near: { lat: 25.2138, lng: 75.8648 },
                rider_capacity: 2,
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Evaluation actors created',
            content: {
              'application/json': {
                example: {
                  riders: [{ id: 'rider_uuid', token: 'valid_jwt', capacity: 2 }],
                  restaurants: [{ id: 'restaurant_uuid', token: 'valid_jwt' }],
                  customers: [{ id: 'customer_uuid', token: 'valid_jwt' }],
                },
              },
            },
          },
          '404': { description: 'Evaluation endpoints disabled' },
        },
      },
    },
  },
};
