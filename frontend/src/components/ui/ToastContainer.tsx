import { AlertCircle, CheckCircle2, Info, X, AlertTriangle } from 'lucide-react';
import { useToastStore, type ToastType } from '../../store/toastStore';

const STYLE_MAP: Record<
  ToastType,
  { wrapper: string; icon: typeof Info; iconColor: string }
> = {
  success: {
    wrapper: 'border-fresh-100 bg-white text-slate-900',
    icon: CheckCircle2,
    iconColor: 'text-fresh-600',
  },
  error: {
    wrapper: 'border-red-200 bg-white text-slate-900',
    icon: AlertCircle,
    iconColor: 'text-tomato-600',
  },
  warning: {
    wrapper: 'border-amber-200 bg-white text-slate-900',
    icon: AlertTriangle,
    iconColor: 'text-amber-600',
  },
  info: {
    wrapper: 'border-skyinfo-100 bg-white text-slate-900',
    icon: Info,
    iconColor: 'text-skyinfo-600',
  },
};

export function ToastContainer() {
  const { toasts, dismissToast } = useToastStore();

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-3 top-16 z-50 flex w-[calc(100%-1.5rem)] max-w-sm flex-col gap-2 sm:right-5 sm:top-20"
    >
      {toasts.map((toast) => {
        const config = STYLE_MAP[toast.type];
        const Icon = config.icon;
        return (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-start gap-3 rounded-2xl border p-3.5 shadow-card transition-all ${config.wrapper}`}
          >
            <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${config.iconColor}`} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-900">{toast.title}</p>
              {toast.description && (
                <p className="mt-0.5 text-xs text-slate-600 break-words">{toast.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Dismiss notification"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
