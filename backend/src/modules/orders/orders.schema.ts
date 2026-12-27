import { OrderChatChannel, OrderStatus, PaymentMethod } from '@prisma/client';
import { z } from 'zod';

export const MAX_ORDER_ITEMS = 50;
export const MAX_ITEM_QUANTITY = 50;

export const createOrderItemSchema = z.object({
  menu_item_id: z.string().uuid('Invalid menu_item_id'),
  quantity: z
    .number({ invalid_type_error: 'Quantity must be a number' })
    .int('Quantity must be an integer')
    .min(1, 'Quantity must be at least 1')
    .max(MAX_ITEM_QUANTITY, `Quantity cannot exceed ${MAX_ITEM_QUANTITY} per item`),
});

export const createOrderSchema = z
  .object({
    restaurant_id: z.string().uuid('Invalid restaurant_id'),
    items: z
      .array(createOrderItemSchema)
      .min(1, 'Order must contain at least one item')
      .max(MAX_ORDER_ITEMS, `Order cannot contain more than ${MAX_ORDER_ITEMS} items`),
    delivery_lat: z
      .number({ invalid_type_error: 'delivery_lat must be a number' })
      .min(-90, 'delivery_lat must be between -90 and 90')
      .max(90, 'delivery_lat must be between -90 and 90')
      .optional(),
    delivery_lng: z
      .number({ invalid_type_error: 'delivery_lng must be a number' })
      .min(-180, 'delivery_lng must be between -180 and 180')
      .max(180, 'delivery_lng must be between -180 and 180')
      .optional(),
    payment_method: z
      .nativeEnum(PaymentMethod, {
        errorMap: () => ({ message: 'payment_method must be ONLINE, UPI, or COD' }),
      })
      .optional(),
  })
  .superRefine((data, ctx) => {
    const hasLat = data.delivery_lat !== undefined;
    const hasLng = data.delivery_lng !== undefined;
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasLat ? 'delivery_lng' : 'delivery_lat'],
        message: 'delivery_lat and delivery_lng must both be provided together',
      });
    }
  });

export const orderIdParamSchema = z.object({
  id: z.string().uuid('Invalid order ID'),
});

export const updateOrderStatusSchema = z.object({
  status: z.nativeEnum(OrderStatus, {
    errorMap: () => ({ message: 'Invalid target order status' }),
  }),
});

export const orderChatQuerySchema = z.object({
  channel: z.nativeEnum(OrderChatChannel).optional(),
});

export const createOrderMessageSchema = z.object({
  body: z.string().trim().min(1, 'Message cannot be empty').max(1000, 'Message is too long'),
  channel: z.nativeEnum(OrderChatChannel).default(OrderChatChannel.ALL),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;
export type CreateOrderMessageInput = z.infer<typeof createOrderMessageSchema>;
