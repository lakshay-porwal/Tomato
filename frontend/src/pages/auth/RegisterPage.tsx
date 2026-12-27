import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Bike, Flame, LocateFixed, LogIn, Store, User, UserPlus } from 'lucide-react';
import type { PublicRegisterRole } from '../../api/auth.api';
import { normalizeApiError } from '../../api/client';
import { getDefaultHomeForRole, useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';

const ROLE_OPTIONS: Array<{
  role: PublicRegisterRole;
  label: string;
  title: string;
  subtitle: string;
  icon: typeof User;
}> = [
  {
    role: 'CUSTOMER',
    label: 'Customer',
    title: 'Create Customer Account',
    subtitle: 'Order from local kitchens and track your rider live.',
    icon: User,
  },
  {
    role: 'RESTAURANT',
    label: 'Restaurant',
    title: 'Create Restaurant Account',
    subtitle: 'Open your kitchen on Tomato, manage dishes, and fulfill orders.',
    icon: Store,
  },
  {
    role: 'RIDER',
    label: 'Rider',
    title: 'Create Rider Account',
    subtitle: 'Go online with live GPS, receive nearby delivery offers, and earn.',
    icon: Bike,
  },
];

function parseRequestedRole(raw: string | null): PublicRegisterRole {
  const upper = raw?.toUpperCase();
  if (upper === 'RESTAURANT' || upper === 'RIDER') return upper;
  return 'CUSTOMER';
}

export function RegisterPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeRole = parseRequestedRole(searchParams.get('role'));
  const roleMeta = ROLE_OPTIONS.find((item) => item.role === activeRole) ?? ROLE_OPTIONS[0];

  const navigate = useNavigate();
  const { register, isLoading } = useAuthStore();
  const addToast = useToastStore((s) => s.addToast);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [restaurantName, setRestaurantName] = useState('');
  const [latitude, setLatitude] = useState('25.2138');
  const [longitude, setLongitude] = useState('75.8648');
  const [capacity, setCapacity] = useState(2);
  const [locating, setLocating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const selectRole = (role: PublicRegisterRole) => {
    setFormError(null);
    setSearchParams({ role }, { replace: true });
  };

  const handleUseMyLocation = () => {
    if (!('geolocation' in navigator)) {
      addToast({ type: 'warning', title: 'Browser GPS is not available' });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setLatitude(pos.coords.latitude.toFixed(6));
        setLongitude(pos.coords.longitude.toFixed(6));
        addToast({ type: 'success', title: 'Kitchen coordinates updated from GPS' });
      },
      (err) => {
        setLocating(false);
        addToast({ type: 'error', title: 'Could not read GPS', description: err.message });
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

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

    let parsedLat: number | undefined;
    let parsedLng: number | undefined;
    const trimmedRestaurantName = restaurantName.trim();

    if (activeRole === 'RESTAURANT') {
      if (trimmedRestaurantName.length < 2) {
        setFormError('Restaurant name must be at least 2 characters.');
        return;
      }
      parsedLat = Number(latitude);
      parsedLng = Number(longitude);
      if (
        !Number.isFinite(parsedLat) ||
        parsedLat < -90 ||
        parsedLat > 90 ||
        !Number.isFinite(parsedLng) ||
        parsedLng < -180 ||
        parsedLng > 180
      ) {
        setFormError('Enter valid kitchen latitude (-90 to 90) and longitude (-180 to 180).');
        return;
      }
    }

    try {
      const user = await register({
        name: trimmedName,
        email: email.trim().toLowerCase(),
        password,
        role: activeRole,
        ...(activeRole === 'RESTAURANT'
          ? {
              restaurantName: trimmedRestaurantName,
              latitude: parsedLat,
              longitude: parsedLng,
            }
          : {}),
        ...(activeRole === 'RIDER' ? { capacity } : {}),
      });

      addToast({
        type: 'success',
        title: `${roleMeta.label} account created`,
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
          <h1 className="font-display text-2xl font-extrabold text-slate-900">{roleMeta.title}</h1>
          <p className="mt-1 text-sm text-slate-600">{roleMeta.subtitle}</p>
        </div>

        <Card>
          {/* Mode Switcher: Sign In vs Create Account */}
          <div className="mb-4 grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-xs font-bold">
            <Link
              to={`/auth/login?role=${activeRole}`}
              className="flex items-center justify-center gap-1.5 rounded-lg py-2 text-slate-600 hover:text-slate-900 transition-colors"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In
            </Link>
            <div className="flex items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-slate-900 shadow-sm">
              <UserPlus className="h-3.5 w-3.5 text-tomato-500" />
              Create Account
            </div>
          </div>

          {/* Account Role Selector */}
          <div className="mb-4">
            <p className="mb-1.5 text-xs font-semibold text-slate-600">Account type</p>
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

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="reg-name" className="block text-xs font-semibold text-slate-700">
                {activeRole === 'RESTAURANT' ? 'Owner / Contact name' : 'Full name'}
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

            {activeRole === 'RESTAURANT' && (
              <>
                <div>
                  <label
                    htmlFor="reg-restaurant-name"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Restaurant name
                  </label>
                  <input
                    id="reg-restaurant-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={restaurantName}
                    onChange={(e) => setRestaurantName(e.target.value)}
                    placeholder="Spice Junction Kitchen"
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700">
                      Kitchen coordinates
                    </span>
                    <button
                      type="button"
                      onClick={handleUseMyLocation}
                      disabled={locating}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-tomato-600 hover:underline disabled:opacity-60"
                    >
                      <LocateFixed className="h-3 w-3" />
                      {locating ? 'Locating...' : 'Use my GPS'}
                    </button>
                  </div>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    <input
                      id="reg-lat"
                      type="number"
                      step="any"
                      required
                      value={latitude}
                      onChange={(e) => setLatitude(e.target.value)}
                      placeholder="Latitude"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
                    />
                    <input
                      id="reg-lng"
                      type="number"
                      step="any"
                      required
                      value={longitude}
                      onChange={(e) => setLongitude(e.target.value)}
                      placeholder="Longitude"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-tomato-500 focus:ring-2 focus:ring-tomato-100"
                    />
                  </div>
                </div>
              </>
            )}

            {activeRole === 'RIDER' && (
              <div>
                <span className="block text-xs font-semibold text-slate-700">
                  Max simultaneous deliveries
                </span>
                <div className="mt-1.5 grid grid-cols-4 gap-2">
                  {[1, 2, 3, 4].map((cap) => (
                    <button
                      key={cap}
                      type="button"
                      onClick={() => setCapacity(cap)}
                      className={`rounded-xl border py-2 text-xs font-bold transition-all ${
                        capacity === cap
                          ? 'border-tomato-500 bg-tomato-50 text-tomato-700'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-tomato-300'
                      }`}
                    >
                      {cap} {cap === 1 ? 'order' : 'orders'}
                    </button>
                  ))}
                </div>
              </div>
            )}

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
              {roleMeta.title}
            </Button>
          </form>

          <p className="mt-5 border-t border-slate-100 pt-4 text-center text-xs text-slate-600">
            Already have a {roleMeta.label.toLowerCase()} account?{' '}
            <Link
              to={`/auth/login?role=${activeRole}`}
              className="font-semibold text-tomato-600 hover:underline"
            >
              Sign in
            </Link>
          </p>
        </Card>
      </div>
    </div>
  );
}
