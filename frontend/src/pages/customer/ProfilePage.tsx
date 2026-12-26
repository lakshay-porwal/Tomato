import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { LogOut, Mail, MapPin, Shield, User } from 'lucide-react';
import { fetchCurrentUser } from '../../api/auth.api';
import { normalizeApiError } from '../../api/client';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { useWorkspaceStore } from '../../store/workspaceStore';
import type { SafeUser } from '../../types/api';
import { RoleBadge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Skeleton } from '../../components/ui/Skeleton';

export function ProfilePage() {
  const { user, logout } = useAuthStore();
  const deliveryLocation = useWorkspaceStore((s) => s.deliveryLocation);
  const addToast = useToastStore((s) => s.addToast);

  const [freshUser, setFreshUser] = useState<SafeUser | null>(user);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchCurrentUser()
      .then((profile) => {
        if (active) setFreshUser(profile);
      })
      .catch((err) => {
        if (active) setError(normalizeApiError(err).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogout = async () => {
    await logout();
    addToast({ type: 'info', title: 'Logged out' });
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
      <h1 className="font-display text-2xl font-extrabold text-slate-900">Your Profile</h1>

      {loading ? (
        <Skeleton className="h-48 w-full" />
      ) : error ? (
        <Card className="border-red-200 bg-red-50 text-sm text-tomato-700">{error}</Card>
      ) : (
        freshUser && (
          <Card className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-5">
              <div className="flex items-center gap-4">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-tomato-50 text-tomato-600">
                  <User className="h-7 w-7" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-xl font-bold text-slate-900">
                      {freshUser.name}
                    </h2>
                    <RoleBadge role={freshUser.role} />
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">{freshUser.email}</p>
                </div>
              </div>

              <Button
                variant="outline"
                onClick={handleLogout}
                leftIcon={<LogOut className="h-4 w-4 text-tomato-600" />}
              >
                Logout
              </Button>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl bg-cream-50 p-4 border border-slate-100">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                  <Mail className="h-4 w-4 text-tomato-500" /> Email
                </div>
                <p className="mt-1 text-sm font-semibold text-slate-900">{freshUser.email}</p>
              </div>
              <div className="rounded-xl bg-cream-50 p-4 border border-slate-100">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                  <Shield className="h-4 w-4 text-assistant-600" /> Account Role
                </div>
                <p className="mt-1 text-sm font-semibold text-slate-900">{freshUser.role}</p>
              </div>
            </div>

            {freshUser.role === 'CUSTOMER' && (
              <div className="rounded-xl bg-skyinfo-50/70 p-4 border border-skyinfo-100">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                    <MapPin className="h-4 w-4 text-skyinfo-600" /> Saved Delivery Coordinates
                  </div>
                  <Link to="/orders" className="text-xs font-semibold text-tomato-600 hover:underline">
                    View Orders →
                  </Link>
                </div>
                <p className="mt-1 font-mono text-xs text-slate-800">
                  {deliveryLocation
                    ? `${deliveryLocation.lat}, ${deliveryLocation.lng} (${deliveryLocation.label})`
                    : 'No GPS coordinates saved yet.'}
                </p>
              </div>
            )}
          </Card>
        )
      )}
    </div>
  );
}
