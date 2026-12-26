import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Bike, Flame, LogIn, Store, User } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getDefaultHomeForRole, useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';

export function LoginPage() {
  const [searchParams] = useSearchParams();
  const requestedRole = searchParams.get('role')?.toUpperCase();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;

  const { login, isLoading } = useAuthStore();
  const addToast = useToastStore((s) => s.addToast);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const handleCredentialsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!email.trim() || !password) {
      setFormError('Please enter both your email and password.');
      return;
    }

    try {
      const user = await login({ email: email.trim(), password });
      addToast({ type: 'success', title: `Welcome back, ${user.name}` });
      navigate(from || getDefaultHomeForRole(user.role), { replace: true });
    } catch (err) {
      const apiErr = normalizeApiError(err);
      setFormError(apiErr.message);
    }
  };

  return (
    <div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-tomato-500 text-white shadow-sm">
            <Flame className="h-6 w-6" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-slate-900">
            {requestedRole === 'RESTAURANT'
              ? 'Restaurant Partner Sign In'
              : requestedRole === 'RIDER'
                ? 'Delivery Rider Sign In'
                : 'Sign in to Tomato'}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Sign in with your Customer, Restaurant, Rider, or Admin credentials.
          </p>
        </div>

        <Card>
          {formError && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-tomato-700"
            >
              {formError}
            </div>
          )}

          <form onSubmit={handleCredentialsSubmit} className="space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-xs font-semibold text-slate-700">
                Email address
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-xs font-semibold text-slate-700"
              >
                Password
              </label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              isLoading={isLoading}
              leftIcon={<LogIn className="h-4 w-4" />}
            >
              Sign In
            </Button>
          </form>

          <div className="mt-5 space-y-2 border-t border-slate-100 pt-4 text-center">
            <p className="text-xs text-slate-600">
              New customer?{' '}
              <Link to="/auth/register" className="font-semibold text-tomato-600 hover:underline">
                Create a Customer account
              </Link>
            </p>
            <div className="grid grid-cols-3 gap-2 pt-1">
              <Link
                to="/auth/login?role=CUSTOMER"
                className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 px-2 py-2 text-xs font-semibold text-slate-700 hover:border-tomato-300 hover:text-tomato-600 transition-colors"
              >
                <User className="h-3.5 w-3.5" /> Customer
              </Link>
              <Link
                to="/auth/login?role=RESTAURANT"
                className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 px-2 py-2 text-xs font-semibold text-slate-700 hover:border-tomato-300 hover:text-tomato-600 transition-colors"
              >
                <Store className="h-3.5 w-3.5" /> Restaurant
              </Link>
              <Link
                to="/auth/login?role=RIDER"
                className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 px-2 py-2 text-xs font-semibold text-slate-700 hover:border-tomato-300 hover:text-tomato-600 transition-colors"
              >
                <Bike className="h-3.5 w-3.5" /> Rider
              </Link>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
