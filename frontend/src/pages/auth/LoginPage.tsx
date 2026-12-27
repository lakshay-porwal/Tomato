import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Bike, Flame, LogIn, Store, User, UserPlus } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import type { PublicRegisterRole } from '../../api/auth.api';
import { getDefaultHomeForRole, useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';

const ROLE_OPTIONS: Array<{
  role: PublicRegisterRole;
  label: string;
  title: string;
  subtitle: string;
  newAccountPrompt: string;
  newAccountCta: string;
  icon: typeof User;
}> = [
  {
    role: 'CUSTOMER',
    label: 'Customer',
    title: 'Customer Sign In',
    subtitle: 'Sign in to browse menus, place orders, and track live deliveries.',
    newAccountPrompt: 'New customer?',
    newAccountCta: 'Create Customer account',
    icon: User,
  },
  {
    role: 'RESTAURANT',
    label: 'Restaurant',
    title: 'Restaurant Partner Sign In',
    subtitle: 'Sign in to manage your kitchen menu, incoming orders, and earnings.',
    newAccountPrompt: 'New restaurant partner?',
    newAccountCta: 'Create Restaurant account',
    icon: Store,
  },
  {
    role: 'RIDER',
    label: 'Rider',
    title: 'Delivery Rider Sign In',
    subtitle: 'Sign in to go online, accept delivery offers, and track earnings.',
    newAccountPrompt: 'New delivery rider?',
    newAccountCta: 'Create Rider account',
    icon: Bike,
  },
];

function parseRequestedRole(raw: string | null): PublicRegisterRole {
  const upper = raw?.toUpperCase();
  if (upper === 'RESTAURANT' || upper === 'RIDER') return upper;
  return 'CUSTOMER';
}

export function LoginPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeRole = parseRequestedRole(searchParams.get('role'));
  const roleMeta = ROLE_OPTIONS.find((item) => item.role === activeRole) ?? ROLE_OPTIONS[0];

  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;

  const { login, isLoading } = useAuthStore();
  const addToast = useToastStore((s) => s.addToast);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const selectRole = (role: PublicRegisterRole) => {
    setSearchParams({ role }, { replace: true });
  };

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
          <h1 className="font-display text-2xl font-extrabold text-slate-900">{roleMeta.title}</h1>
          <p className="mt-1 text-sm text-slate-600">{roleMeta.subtitle}</p>
        </div>

        <Card>
          {/* Mode Switcher: Sign In vs Create Account */}
          <div className="mb-4 grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-xs font-bold">
            <div className="flex items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-slate-900 shadow-sm">
              <LogIn className="h-3.5 w-3.5 text-tomato-500" />
              Sign In
            </div>
            <Link
              to={`/auth/register?role=${activeRole}`}
              className="flex items-center justify-center gap-1.5 rounded-lg py-2 text-slate-600 hover:text-slate-900 transition-colors"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Create Account
            </Link>
          </div>

          {/* Role Selector */}
          <div className="mb-4">
            <p className="mb-1.5 text-xs font-semibold text-slate-600">Select portal role</p>
            <div className="grid grid-cols-3 gap-2">
              {ROLE_OPTIONS.map((option) => {
                const Icon = option.icon;
                const isActive = option.role === activeRole;
                return (
                  <button
                    key={option.role}
                    type="button"
                    onClick={() => selectRole(option.role)}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-semibold transition-all ${
                      isActive
                        ? 'border-tomato-500 bg-tomato-50 text-tomato-700 shadow-sm'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-tomato-300 hover:text-tomato-600'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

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
              Sign In as {roleMeta.label}
            </Button>
          </form>

          <div className="mt-5 border-t border-slate-100 pt-4 text-center">
            <p className="text-xs text-slate-600">
              {roleMeta.newAccountPrompt}{' '}
              <Link
                to={`/auth/register?role=${activeRole}`}
                className="font-semibold text-tomato-600 hover:underline"
              >
                {roleMeta.newAccountCta}
              </Link>
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}
