import { CheckCircle2, Clock, PackageCheck, Truck, UtensilsCrossed, XCircle } from 'lucide-react';
import type { OrderStatus, OrderStatusHistoryDto } from '../../types/api';
import { formatDateTime } from '../../utils/format';

const STEPS: Array<{
  status: OrderStatus;
  label: string;
  description: string;
  icon: typeof Clock;
}> = [
  {
    status: 'PLACED',
    label: 'Order Placed',
    description: 'Order recorded and awaiting payment confirmation',
    icon: Clock,
  },
  {
    status: 'ACCEPTED',
    label: 'Kitchen Accepted',
    description: 'Restaurant confirmed and started preparing your meal',
    icon: UtensilsCrossed,
  },
  {
    status: 'READY',
    label: 'Ready for Pickup',
    description: 'Packed and dispatching to a nearby rider',
    icon: PackageCheck,
  },
  {
    status: 'PICKED_UP',
    label: 'Out for Delivery',
    description: 'Rider picked up your order and is on the way',
    icon: Truck,
  },
  {
    status: 'DELIVERED',
    label: 'Delivered',
    description: 'Enjoy your meal!',
    icon: CheckCircle2,
  },
];

const ORDER_INDEX: Record<OrderStatus, number> = {
  PLACED: 0,
  ACCEPTED: 1,
  READY: 2,
  PICKED_UP: 3,
  DELIVERED: 4,
  CANCELLED: -1,
};

interface OrderStatusTimelineProps {
  currentStatus: OrderStatus;
  statusHistory?: OrderStatusHistoryDto[];
}

export function OrderStatusTimeline({ currentStatus, statusHistory = [] }: OrderStatusTimelineProps) {
  const currentIdx = ORDER_INDEX[currentStatus];
  const historyMap = new Map<OrderStatus, OrderStatusHistoryDto>();
  for (const entry of statusHistory) {
    historyMap.set(entry.newStatus, entry);
  }

  if (currentStatus === 'CANCELLED') {
    const cancelEntry = historyMap.get('CANCELLED');
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50/70 p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-100 text-red-600">
            <XCircle className="h-5 w-5" />
          </div>
          <div>
            <p className="font-display text-sm font-bold text-red-900">Order Cancelled</p>
            <p className="text-xs text-red-700">
              {cancelEntry
                ? `Cancelled at ${formatDateTime(cancelEntry.createdAt)}`
                : 'This order was cancelled.'}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <ol className="space-y-4">
      {STEPS.map((step, index) => {
        const isCompleted = index <= currentIdx;
        const isCurrent = index === currentIdx;
        const Icon = step.icon;
        const historyItem = historyMap.get(step.status);

        return (
          <li key={step.status} className="relative flex items-start gap-3.5">
            {index < STEPS.length - 1 && (
              <span
                aria-hidden="true"
                className={`absolute left-4 top-9 h-8 w-0.5 ${
                  index < currentIdx ? 'bg-fresh-500' : 'bg-slate-200'
                }`}
              />
            )}
            <div
              className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors ${
                isCurrent
                  ? 'border-tomato-500 bg-tomato-500 text-white ring-4 ring-tomato-100'
                  : isCompleted
                    ? 'border-fresh-500 bg-fresh-500 text-white'
                    : 'border-slate-200 bg-white text-slate-400'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p
                  className={`text-sm font-semibold ${
                    isCompleted ? 'text-slate-900' : 'text-slate-400'
                  }`}
                >
                  {step.label}
                </p>
                {historyItem && (
                  <span className="text-xs font-medium text-slate-500">
                    {formatDateTime(historyItem.createdAt)}
                  </span>
                )}
              </div>
              <p className={`text-xs ${isCompleted ? 'text-slate-600' : 'text-slate-400'}`}>
                {step.description}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
