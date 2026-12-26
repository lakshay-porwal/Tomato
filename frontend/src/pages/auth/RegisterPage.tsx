import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Flame, Info, UserPlus } from 'lucide-react';
import { normalizeApiError } from '../../api/client';
import { getDefaultHomeForRole, useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';

export function RegisterPage() {
  const navigate = useNavigate();
  const { register, isLoading } = useAuthStore();
  const addToast = useToastStore((s) => s.addToast);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      setFormError('Name must be between 2 and 100 characters.');
      return;
    }

    const byteLength = new TextEncoder().encode(password).length;
    if (password.length < 8 || byteLength > 72) {
      setFormError('Password must be between 8 characters and 72 UTF-8 bytes.');
      return;
    }

    try {
      const user = await register({
        name: trimmedName,
        email: email.trim().toLowerCase(),
        password,
      });
      addToast({
        type: 'success',
        title: 'Customer account created',
        description: `Welcome to Tomato, ${user.name}!`,
      });
      navigate(getDefaultHomeForRole(user.role), { replace: true });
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
            Create your customer account
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Sign up to browse menus, place orders, and track live deliveries.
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

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="reg-name" className="block text-xs font-semibold text-slate-700">
                Full name
              </label>
              <input
                id="reg-name"
                type="text"
                autoComplete="name"
                required
                minLength={2}
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Lakshay Sharma"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
              />
            </div>

            <div>
              <label htmlFor="reg-email" className="block text-xs font-semibold text-slate-700">
                Email address
              </label>
              <input
                id="reg-email"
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
              <label htmlFor="reg-password" className="block text-xs font-semibold text-slate-700">
                Password
              </label>
              <input
                id="reg-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              isLoading={isLoading}
              leftIcon={<UserPlus className="h-4 w-4" />}
            >
              Create Customer Account
            </Button>
          </form>

          <div className="mt-5 flex items-start gap-2 rounded-xl border border-slate-200 bg-cream-50 p-3 text-xs text-slate-600">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-tomato-500" />
            <p>
              Restaurant, Rider, and Admin accounts are provisioned by administrators (or via{' '}
              <code className="font-mono text-slate-800">npm run db:seed</code> in development)
              and use the{' '}
              <Link to="/auth/login" className="font-semibold text-tomato-600 hover:underline">
                Sign In
              </Link>{' '}
              page.
            </p>
          </div>

          <p className="mt-4 text-center text-sm text-slate-600">
            Already have an account?{' '}
            <Link to="/auth/login" className="font-semibold text-tomato-600 hover:underline">
              Sign in
            </Link>
          </p>
        </Card>
      </div>
    </div>
  );
}
