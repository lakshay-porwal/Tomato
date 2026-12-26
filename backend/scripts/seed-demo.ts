import 'dotenv/config';
import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/config/db';

const DEMO_PASSWORD = process.env.DEMO_ACCOUNT_PASSWORD || 'DemoPass@123';

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to run demo seed script in NODE_ENV=production.');
    process.exit(1);
  }

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  const customer = await prisma.user.upsert({
    where: { email: 'demo.customer@tomato.local' },
    update: { name: 'Demo Customer', role: Role.CUSTOMER },
    create: {
      name: 'Demo Customer',
      email: 'demo.customer@tomato.local',
      password: passwordHash,
      role: Role.CUSTOMER,
    },
    select: { id: true, email: true, role: true },
  });

  const restaurantUser = await prisma.user.upsert({
    where: { email: 'demo.restaurant@tomato.local' },
    update: { name: 'Demo Restaurant Owner', role: Role.RESTAURANT },
    create: {
      name: 'Demo Restaurant Owner',
      email: 'demo.restaurant@tomato.local',
      password: passwordHash,
      role: Role.RESTAURANT,
    },
    select: { id: true, email: true, role: true },
  });

  const restaurant = await prisma.restaurant.upsert({
    where: { userId: restaurantUser.id },
    update: {},
    create: {
      userId: restaurantUser.id,
      name: 'Tomato Demo Kitchen',
      latitude: 25.2138,
      longitude: 75.8648,
    },
    select: { id: true, name: true },
  });

  const existingItemsCount = await prisma.menuItem.count({
    where: { restaurantId: restaurant.id },
  });

  if (existingItemsCount === 0) {
    await prisma.menuItem.createMany({
      data: [
        {
          restaurantId: restaurant.id,
          name: 'Classic Paneer Bowl',
          price: '249.00',
          isAvailable: true,
        },
        {
          restaurantId: restaurant.id,
          name: 'Woodfired Margherita',
          price: '299.00',
          isAvailable: true,
        },
        {
          restaurantId: restaurant.id,
          name: 'Masala Lemonade',
          price: '89.00',
          isAvailable: true,
        },
      ],
    });
  }

  const riderUser = await prisma.user.upsert({
    where: { email: 'demo.rider@tomato.local' },
    update: { name: 'Demo Rider', role: Role.RIDER },
    create: {
      name: 'Demo Rider',
      email: 'demo.rider@tomato.local',
      password: passwordHash,
      role: Role.RIDER,
    },
    select: { id: true, email: true, role: true },
  });

  const rider = await prisma.rider.upsert({
    where: { userId: riderUser.id },
    update: {},
    create: {
      userId: riderUser.id,
      capacity: 2,
      activeOrders: 0,
      isOnline: false,
    },
    select: { id: true, capacity: true },
  });

  const admin = await prisma.user.upsert({
    where: { email: 'demo.admin@tomato.local' },
    update: { name: 'Demo Admin', role: Role.ADMIN },
    create: {
      name: 'Demo Admin',
      email: 'demo.admin@tomato.local',
      password: passwordHash,
      role: Role.ADMIN,
    },
    select: { id: true, email: true, role: true },
  });

  console.log('Development demo accounts ready (existing records preserved):');
  console.log(`- CUSTOMER:   ${customer.email} (id=${customer.id})`);
  console.log(
    `- RESTAURANT: ${restaurantUser.email} (restaurant="${restaurant.name}", id=${restaurant.id})`,
  );
  console.log(`- RIDER:      ${riderUser.email} (riderId=${rider.id}, capacity=${rider.capacity})`);
  console.log(`- ADMIN:      ${admin.email} (id=${admin.id})`);
  console.log(`Password for newly created demo accounts: ${DEMO_PASSWORD}`);
}

main()
  .catch((error) => {
    console.error('Demo seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
