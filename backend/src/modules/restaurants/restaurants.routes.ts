import { Prisma, Role } from '@prisma/client';
import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/db';
import { authenticate } from '../../middleware/auth';
import { AppError } from '../../middleware/error';
import { allow } from '../../middleware/roles';
import { getRestaurantEarningsForUser } from './restaurants.earnings.service';

const restaurantIdParamSchema = z.object({
  id: z.string().uuid('Invalid restaurant ID'),
});

const menuItemIdParamSchema = z.object({
  itemId: z.string().uuid('Invalid menu item ID'),
});

const createMenuItemSchema = z.object({
  name: z.string().trim().min(2, 'Dish name must be at least 2 characters').max(120),
  price: z.coerce.number().positive('Price must be positive').max(100000),
  isAvailable: z.boolean().optional().default(true),
});

const updateMenuItemSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    price: z.coerce.number().positive().max(100000).optional(),
    isAvailable: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field (name, price, or isAvailable) must be provided',
  });

export const restaurantsRouter = Router();

restaurantsRouter.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const restaurants = await prisma.restaurant.findMany({
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        latitude: true,
        longitude: true,
        _count: {
          select: {
            menuItems: {
              where: { isAvailable: true },
            },
          },
        },
      },
    });

    res.status(200).json({
      restaurants: restaurants.map((r) => ({
        id: r.id,
        name: r.name,
        latitude: r.latitude,
        longitude: r.longitude,
        menuItemCount: r._count.menuItems,
      })),
    });
  } catch (error) {
    next(error);
  }
});

restaurantsRouter.get(
  '/me',
  authenticate,
  allow(Role.RESTAURANT),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const restaurant = await prisma.restaurant.findUnique({
        where: { userId: req.user.id },
        select: {
          id: true,
          name: true,
          latitude: true,
          longitude: true,
          _count: {
            select: {
              menuItems: {
                where: { isAvailable: true },
              },
            },
          },
        },
      });

      if (!restaurant) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant profile not found');
      }

      res.status(200).json({
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          latitude: restaurant.latitude,
          longitude: restaurant.longitude,
          menuItemCount: restaurant._count.menuItems,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

restaurantsRouter.get(
  '/me/earnings',
  authenticate,
  allow(Role.RESTAURANT),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const earnings = await getRestaurantEarningsForUser(req.user.id);
      res.status(200).json({ earnings });
    } catch (error) {
      next(error);
    }
  },
);

restaurantsRouter.get(
  '/me/menu',
  authenticate,
  allow(Role.RESTAURANT),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const restaurant = await prisma.restaurant.findUnique({
        where: { userId: req.user.id },
        select: {
          id: true,
          name: true,
          menuItems: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              name: true,
              price: true,
              isAvailable: true,
            },
          },
        },
      });

      if (!restaurant) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant profile not found');
      }

      res.status(200).json({
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
        },
        items: restaurant.menuItems.map((item) => ({
          id: item.id,
          name: item.name,
          price: item.price.toFixed(2),
          isAvailable: item.isAvailable,
        })),
      });
    } catch (error) {
      next(error);
    }
  },
);

restaurantsRouter.post(
  '/me/menu',
  authenticate,
  allow(Role.RESTAURANT),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const input = createMenuItemSchema.parse(req.body);
      const restaurant = await prisma.restaurant.findUnique({
        where: { userId: req.user.id },
        select: { id: true },
      });

      if (!restaurant) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant profile not found');
      }

      const created = await prisma.menuItem.create({
        data: {
          restaurantId: restaurant.id,
          name: input.name,
          price: input.price.toFixed(2),
          isAvailable: input.isAvailable,
        },
        select: {
          id: true,
          name: true,
          price: true,
          isAvailable: true,
        },
      });

      res.status(201).json({
        item: {
          id: created.id,
          name: created.name,
          price: created.price.toFixed(2),
          isAvailable: created.isAvailable,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

restaurantsRouter.patch(
  '/me/menu/:itemId',
  authenticate,
  allow(Role.RESTAURANT),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const { itemId } = menuItemIdParamSchema.parse(req.params);
      const input = updateMenuItemSchema.parse(req.body);

      const restaurant = await prisma.restaurant.findUnique({
        where: { userId: req.user.id },
        select: { id: true },
      });

      if (!restaurant) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant profile not found');
      }

      const existing = await prisma.menuItem.findUnique({
        where: { id: itemId },
        select: { id: true, restaurantId: true },
      });

      if (!existing) {
        throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
      }

      if (existing.restaurantId !== restaurant.id) {
        throw new AppError(403, 'FORBIDDEN', 'You can only update your own menu items');
      }

      const updated = await prisma.menuItem.update({
        where: { id: itemId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.price !== undefined ? { price: input.price.toFixed(2) } : {}),
          ...(input.isAvailable !== undefined ? { isAvailable: input.isAvailable } : {}),
        },
        select: {
          id: true,
          name: true,
          price: true,
          isAvailable: true,
        },
      });

      res.status(200).json({
        item: {
          id: updated.id,
          name: updated.name,
          price: updated.price.toFixed(2),
          isAvailable: updated.isAvailable,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

restaurantsRouter.delete(
  '/me/menu/:itemId',
  authenticate,
  allow(Role.RESTAURANT),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }

      const { itemId } = menuItemIdParamSchema.parse(req.params);
      const restaurant = await prisma.restaurant.findUnique({
        where: { userId: req.user.id },
        select: { id: true },
      });

      if (!restaurant) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant profile not found');
      }

      const existing = await prisma.menuItem.findUnique({
        where: { id: itemId },
        select: { id: true, restaurantId: true },
      });

      if (!existing) {
        throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
      }

      if (existing.restaurantId !== restaurant.id) {
        throw new AppError(403, 'FORBIDDEN', 'You can only delete your own menu items');
      }

      try {
        await prisma.menuItem.delete({ where: { id: itemId } });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
          throw new AppError(
            409,
            'MENU_ITEM_IN_USE',
            'This dish has existing orders; mark it Unavailable instead of deleting.',
          );
        }
        throw err;
      }

      res.status(200).json({ deleted: true, id: itemId });
    } catch (error) {
      next(error);
    }
  },
);

restaurantsRouter.get('/:id/menu', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = restaurantIdParamSchema.parse(req.params);

    const restaurant = await prisma.restaurant.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        menuItems: {
          where: { isAvailable: true },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            name: true,
            price: true,
            isAvailable: true,
          },
        },
      },
    });

    if (!restaurant) {
      throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
    }

    res.status(200).json({
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
      },
      items: restaurant.menuItems.map((item) => ({
        id: item.id,
        name: item.name,
        price: item.price.toFixed(2),
        isAvailable: item.isAvailable,
      })),
    });
  } catch (error) {
    next(error);
  }
});
