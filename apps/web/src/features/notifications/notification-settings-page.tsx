import type { NotificationType } from '@specagentify/shared';
import { Bell } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useNotificationPreferences, useSetEmailPreference } from './api';

/** Account → Notifications (S21): email per alert type; in-app is always on. */
export function NotificationSettingsPage() {
  const preferences = useNotificationPreferences();
  const setEmail = useSetEmailPreference();
  const [saving, setSaving] = useState<NotificationType | null>(null);

  const toggle = async (type: NotificationType, label: string, email: boolean) => {
    setSaving(type);
    try {
      await setEmail.mutateAsync({ type, email });
    } catch {
      toast.error(`Couldn’t change emails for “${label}”`);
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notifications"
        description="Alerts always show under the bell in the sidebar. Choose which ones also reach you by email."
      />
      <Card className="max-w-3xl">
        <CardHeader>
          <CardTitle as="h2" className="flex items-center gap-2 text-base">
            <Bell aria-hidden /> Email alerts
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {preferences.isPending ? (
            <div role="status" aria-label="Loading notification settings">
              <Skeleton className="h-24 w-full" />
            </div>
          ) : preferences.isError ? (
            <ErrorState
              error={preferences.error}
              onRetry={() => void preferences.refetch()}
            />
          ) : (
            <>
              {!preferences.data.emailAvailable && (
                <p className="rounded-md border border-warning/40 bg-warning/10 p-3">
                  This server can’t send email, so alerts only show in the app.
                </p>
              )}
              <ul className="divide-y rounded-md border">
                {preferences.data.items.map((item) => {
                  const id = `email-${item.type}`;
                  return (
                    <li
                      key={item.type}
                      className="flex items-center justify-between gap-4 p-3"
                    >
                      <div>
                        <label htmlFor={id} className="font-medium">
                          {item.label}
                        </label>
                        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                          {item.description}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground" aria-hidden>
                          Email
                        </span>
                        <Switch
                          id={id}
                          aria-describedby={`${id}-hint`}
                          checked={item.email}
                          disabled={
                            !preferences.data.emailAvailable || saving === item.type
                          }
                          onCheckedChange={(checked) =>
                            void toggle(item.type, item.label, checked)
                          }
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="text-xs text-muted-foreground">
                These choices apply in every workspace you belong to.
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
