export type Role = 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

export type PaymentMethod = 'ONLINE' | 'UPI' | 'COD';

export type OfferStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REJECTED';

export type DelayClassification =
  | 'RESTAURANT_DELAY'
  | 'HIGH_TRAFFIC'
  | 'RIDER_UNAVAILABLE'
  | 'PAYMENT_DELAY'
  | 'WEATHER'
  | 'UNKNOWN';

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
  };
}

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface AuthResponse {
  user: SafeUser;
  token: string;
  refreshToken?: string;
  expiresIn?: string;
  refreshExpiresIn?: string;
}

export interface MenuItemDto {
  id: string;
  name: string;
  price: string;
  isAvailable: boolean;
}

export interface RestaurantMenuResponse {
  restaurant: {
    id: string;
    name: string;
  };
  items: MenuItemDto[];
}

export interface OrderItemDto {
  id: string;
  menuItemId: string;
  name: string;
  quantity: number;
  unitPrice: string;
  subtotal: string;
}

export interface OrderPaymentDto {
  id: string;
  amount: string;
  status: PaymentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface OrderStatusHistoryDto {
  id: string;
  previousStatus: OrderStatus | null;
  newStatus: OrderStatus;
  changedBy: string | null;
  createdAt: string;
}

export interface OrderDto {
  id: string;
  customerId: string;
  restaurantId: string;
  riderId: string | null;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  total: string;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  estimatedEtaMinutes: number | null;
  createdAt: string;
  updatedAt: string;
  restaurant: {
    id: string;
    name: string;
  };
  rider: {
    id: string;
    userId: string;
    name: string;
  } | null;
  items: OrderItemDto[];
  payment: OrderPaymentDto | null;
  statusHistory: OrderStatusHistoryDto[];
}

export interface CreateOrderPayload {
  restaurant_id: string;
  items: Array<{
    menu_item_id: string;
    quantity: number;
  }>;
  delivery_lat?: number;
  delivery_lng?: number;
  payment_method?: PaymentMethod;
}

export interface RestaurantListItem {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  menuItemCount: number;
}

export interface RiderProfileDto {
  id: string;
  isOnline: boolean;
  activeOrders: number;
  capacity: number;
  lastSeen: string | null;
  location: Coordinates | null;
}

export interface AdminRiderSummary {
  id: string;
  name: string;
  email: string;
  isOnline: boolean;
  activeOrders: number;
  capacity: number;
  lastSeen: string | null;
}

export interface AdminDispatchOfferSummary {
  id: string;
  orderId: string;
  restaurantName: string;
  riderId: string;
  riderName: string;
  status: OfferStatus;
  expiresAt: string;
  createdAt: string;
}

export interface UpiConfirmResponse {
  paid: true;
  alreadyPaid?: boolean;
  orderId: string;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  upiId?: string;
}

export interface LiveOrderSyncEvent {
  type: 'order:created' | 'order:payment' | 'order:status' | 'order:offer';
  orderId: string;
  customerId: string;
  restaurantId: string;
  restaurantUserId: string;
  riderId: string | null;
  riderUserId: string | null;
  targetRiderId?: string | null;
  targetRiderUserId?: string | null;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  timestamp: string;
}

export interface RiderLocationDto {
  riderId: string;
  lat: number;
  lng: number;
  isOnline: true;
  lastSeen: string;
}

export interface RiderOfferSummary {
  offer_id: string;
  order_id: string;
}

export interface AcceptOfferResponse {
  offer: {
    id: string;
    orderId: string;
    riderId: string;
    status: OfferStatus;
  };
  order: {
    id: string;
    status: OrderStatus;
    total: string;
    riderId: string;
  };
}

export interface RejectOfferResponse {
  offer: {
    id: string;
    orderId: string;
    riderId: string;
    status: OfferStatus;
  };
  reofferScheduled: boolean;
}

export interface RiderOfflineResponse {
  riderId: string;
  isOnline: false;
  expiredOffersCount: number;
}

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface TrackingSnapshot {
  order_id: string;
  status: OrderStatus;
  location: Coordinates | null;
  eta_minutes: number | null;
}

export interface TrackingLocationEvent {
  lat: number;
  lng: number;
  eta_minutes: number | null;
}

export interface TrackingStatusEvent {
  status: OrderStatus;
}

export interface TrackingHeartbeatEvent {
  timestamp: string;
}

export interface SupportAskResponse {
  answer: string;
  source: 'ai' | 'fallback';
  toolsUsed: string[];
  order: {
    id: string;
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    total: string;
    riderAssigned: boolean;
    location: Coordinates | null;
    eta_minutes: number | null;
    delayReason: DelayClassification;
  };
}

export interface HealthResponse {
  success: boolean;
  service: string;
  status: string;
  dependencies?: {
    postgres: string;
    redis: string;
  };
}

export interface EvalActorsResponse {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}

export type OrderChatChannel = 'CUSTOMER_RESTAURANT' | 'CUSTOMER_RIDER' | 'ALL';

export interface OrderChatMessageDto {
  id: string;
  orderId: string;
  senderId: string;
  senderName: string;
  senderRole: Role;
  channel: OrderChatChannel;
  body: string;
  createdAt: string;
}

export interface RestaurantEarningsDto {
  restaurantId: string;
  restaurantName: string;
  totalEarnings: string;
  todayEarnings: string;
  weekEarnings: string;
  pendingSettlement: string;
  codPendingSettlement: string;
  deliveredOrdersCount: number;
  activeOrdersCount: number;
  cancelledOrdersCount: number;
  averageOrderValue: string;
  paymentBreakdown: {
    onlineOrUpiTotal: string;
    codTotal: string;
  };
  recentTransactions: Array<{
    id: string;
    customerName: string;
    itemCount: number;
    total: string;
    paymentMethod: PaymentMethod;
    paymentStatus: PaymentStatus;
    createdAt: string;
    deliveredAt: string;
  }>;
}

export interface RiderEarningsDto {
  riderId: string;
  payoutRule: string;
  totalEarnings: string;
  todayEarnings: string;
  weekEarnings: string;
  deliveredCount: number;
  activeDeliveriesCount: number;
  totalOrderValueDelivered: string;
  averagePayoutPerDelivery: string;
  codCashCollected: string;
  codCashPending: string;
  recentDeliveries: Array<{
    id: string;
    restaurantName: string;
    orderTotal: string;
    deliveryPayout: string;
    paymentMethod: PaymentMethod;
    deliveredAt: string;
  }>;
}
