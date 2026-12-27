import {
  Activity,
  Bike,
  ClipboardList,
  History,
  IndianRupee,
  LayoutDashboard,
  Package,
  Radio,
  Store,
  User,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import type { DashboardNavItem } from './DashboardLayout';

export const RESTAURANT_NAV_ITEMS: DashboardNavItem[] = [
  {
    to: '/restaurant/dashboard',
    label: 'Overview',
    icon: <LayoutDashboard className="h-4 w-4" />,
  },
  {
    to: '/restaurant/orders',
    label: 'Orders',
    icon: <ClipboardList className="h-4 w-4" />,
  },
  {
    to: '/restaurant/menu',
    label: 'Menu',
    icon: <UtensilsCrossed className="h-4 w-4" />,
  },
  {
    to: '/restaurant/earnings',
    label: 'Earnings',
    icon: <IndianRupee className="h-4 w-4" />,
  },
  {
    to: '/restaurant/profile',
    label: 'Profile',
    icon: <User className="h-4 w-4" />,
  },
];

export const RIDER_NAV_ITEMS: DashboardNavItem[] = [
  {
    to: '/rider/dashboard',
    label: 'Overview',
    icon: <LayoutDashboard className="h-4 w-4" />,
  },
  {
    to: '/rider/offers',
    label: 'Offers',
    icon: <Radio className="h-4 w-4" />,
  },
  {
    to: '/rider/deliveries',
    label: 'Deliveries',
    icon: <Bike className="h-4 w-4" />,
  },
  {
    to: '/rider/history',
    label: 'History',
    icon: <History className="h-4 w-4" />,
  },
  {
    to: '/rider/earnings',
    label: 'Earnings',
    icon: <Wallet className="h-4 w-4" />,
  },
  {
    to: '/rider/profile',
    label: 'Profile',
    icon: <User className="h-4 w-4" />,
  },
];

export const ADMIN_NAV_ITEMS: DashboardNavItem[] = [
  {
    to: '/admin/dashboard',
    label: 'Overview',
    icon: <LayoutDashboard className="h-4 w-4" />,
  },
  {
    to: '/admin/orders',
    label: 'Orders',
    icon: <Package className="h-4 w-4" />,
  },
  {
    to: '/admin/riders',
    label: 'Riders',
    icon: <Bike className="h-4 w-4" />,
  },
  {
    to: '/admin/restaurants',
    label: 'Restaurants',
    icon: <Store className="h-4 w-4" />,
  },
  {
    to: '/admin/dispatch',
    label: 'Dispatch',
    icon: <Activity className="h-4 w-4" />,
  },
];
