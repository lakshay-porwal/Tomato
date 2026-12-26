import type { ReactNode } from 'react';
import type { OrderStatus, PaymentStatus, Role } from '../../types/api';

interface BadgeProps {
  children: ReactNode;
  tone?: 'tomato' | 'fresh' | 'sky' | 'purple' | 'amber' | 'slate' | 'red';
  className?: string;
}

const TONE_MAP: Record<NonNullable<BadgeProps['tone']>, string> = {
  tomato: 'bg-tomato-50 text-tomato-700 border-tomato-200',
  fresh: 'bg-fresh-50 text-fresh-700 border-fresh-100',
  sky: 'bg-skyinfo-50 text-skyinfo-700 border-skyinfo-100',
  purple: 'bg-assistant-50 text-assistant-700 border-assistant-100',
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  slate: 'bg-slate-100 text-slate-700 border-slate-200',
  red: 'bg-red-50 text-red-700 border-red-200',
};

export function Badge({ children, tone = 'slate', className = '' }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold tracking-tight ${TONE_MAP[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const toneMap: Record<OrderStatus, NonNullable<BadgeProps['tone']>> = {
    PLACED: 'sky',
    ACCEPTED: 'amber',
    READY: 'purple',
    PICKED_UP: 'tomato',
    DELIVERED: 'fresh',
    CANCELLED: 'red',
  };
  return <Badge tone={toneMap[status]}>{status.replace('_', ' ')}</Badge>;
}

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  const toneMap: Record<PaymentStatus, NonNullable<BadgeProps['tone']>> = {
    PENDING: 'amber',
    SUCCEEDED: 'fresh',
    FAILED: 'red',
  };
  return <Badge tone={toneMap[status]}>Payment: {status}</Badge>;
}

export function RoleBadge({ role }: { role: Role }) {
  const toneMap: Record<Role, NonNullable<BadgeProps['tone']>> = {
    CUSTOMER: 'tomato',
    RESTAURANT: 'amber',
    RIDER: 'sky',
    ADMIN: 'purple',
  };
  return <Badge tone={toneMap[role]}>{role}</Badge>;
}
