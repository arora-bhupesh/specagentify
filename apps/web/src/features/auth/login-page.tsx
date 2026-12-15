import { zodResolver } from '@hookform/resolvers/zod';
import { loginSchema, type LoginInput } from '@specagentify/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Navigate } from 'react-router-dom';
import { pendingConsentId } from '@/features/connected-apps/consent-page';
import { pendingInviteToken } from '@/features/members/invite-page';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/features/auth/auth-context';
import { getSupabaseClient } from '@/lib/supabase';

/** Where a finished sign-in continues: a pending invite or app consent first. */
function afterSignIn(): string {
  if (pendingInviteToken()) return '/invite';
  if (pendingConsentId()) return '/oauth/consent';
  return '/';
}

export function LoginPage() {
  const { user, authDisabled } = useAuth();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
  });

  if (authDisabled) {
    return <Navigate to={afterSignIn()} replace />;
  }

  if (user) {
    return <Navigate to={afterSignIn()} replace />;
  }

  const onSubmit = handleSubmit(async (values) => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      toast.error('Supabase is not configured');
      return;
    }

    const result =
      mode === 'signin'
        ? await supabase.auth.signInWithPassword(values)
        : await supabase.auth.signUp(values);

    if (result.error) {
      toast.error(result.error.message);
      return;
    }
    toast.success(mode === 'signin' ? 'Signed in' : 'Check your email to confirm');
  });

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{mode === 'signin' ? 'Sign in' : 'Create account'}</CardTitle>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={onSubmit}>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                {...register('email')}
              />
              {errors.email && (
                <p className="text-sm text-red-600">{errors.email.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                {...register('password')}
              />
              {errors.password && (
                <p className="text-sm text-red-600">{errors.password.message}</p>
              )}
            </div>
            <Button type="submit" className="w-full" disabled={isSubmitting}>
              {mode === 'signin' ? 'Sign in' : 'Sign up'}
            </Button>
          </form>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            {mode === 'signin' ? (
              <>
                No account?{' '}
                <button
                  type="button"
                  className="underline"
                  onClick={() => setMode('signup')}
                >
                  Sign up
                </button>
              </>
            ) : (
              <>
                Have an account?{' '}
                <button
                  type="button"
                  className="underline"
                  onClick={() => setMode('signin')}
                >
                  Sign in
                </button>
              </>
            )}
          </p>
          <p className="mt-2 text-center text-sm">
            <Link className="underline" to="/">
              Home
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
