import { isAppPath, type NotificationView } from '@specagentify/shared';
import { Bell, CheckCheck, Settings } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  useLatestNotifications,
  useMarkAllRead,
  useMarkRead,
  useUnreadCount,
} from './api';

function countLabel(count: number): string {
  return count > 99 ? '99+' : String(count);
}

/** The bell in the sidebar (S21): unread count and the latest alerts. */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const unread = useUnreadCount();
  const latest = useLatestNotifications(open);
  const markRead = useMarkRead();
  const markAllRead = useMarkAllRead();
  const navigate = useNavigate();
  const count = unread.data ?? 0;

  const openNotification = (item: NotificationView) => {
    if (!item.readAt) markRead.mutate(item.id);
    // Only app paths: a stored link is never followed off-site.
    if (isAppPath(item.link)) void navigate(item.link);
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="w-full justify-between px-2"
          aria-label={
            count > 0 ? `Notifications, ${countLabel(count)} unread` : 'Notifications'
          }
        >
          <span className="flex items-center gap-2 text-sm">
            <Bell aria-hidden /> Notifications
          </span>
          {count > 0 && (
            <span
              aria-hidden
              className="rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-5 text-primary-foreground"
            >
              {countLabel(count)}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="right"
        className="w-96 max-w-[calc(100vw-2rem)]"
      >
        <div className="flex items-center justify-between gap-2 px-2 py-1.5">
          <DropdownMenuLabel className="p-0">Notifications</DropdownMenuLabel>
          <Button
            variant="ghost"
            size="sm"
            disabled={count === 0 || markAllRead.isPending}
            onClick={() => markAllRead.mutate()}
          >
            <CheckCheck aria-hidden /> Mark all read
          </Button>
        </div>
        <DropdownMenuSeparator />
        <div className="max-h-96 overflow-y-auto">
          {latest.isPending ? (
            <div
              role="status"
              aria-label="Loading notifications"
              className="space-y-2 p-2"
            >
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : latest.isError ? (
            <p role="alert" className="p-3 text-sm text-muted-foreground">
              Couldn’t load notifications.{' '}
              <button
                type="button"
                className="underline"
                onClick={() => void latest.refetch()}
              >
                Try again
              </button>
            </p>
          ) : latest.data.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">
              You’re all caught up. Alerts about broken connections, expiring keys and
              error spikes show up here.
            </p>
          ) : (
            latest.data.map((item) => (
              <DropdownMenuItem
                key={item.id}
                className="flex-col items-start gap-0.5 py-2"
                onSelect={() => openNotification(item)}
              >
                <span className="flex w-full items-start gap-2">
                  <span
                    aria-hidden
                    className={cn(
                      'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                      item.readAt ? 'bg-transparent' : 'bg-primary',
                    )}
                  />
                  <span className={cn('text-sm', !item.readAt && 'font-medium')}>
                    {!item.readAt && <span className="sr-only">Unread: </span>}
                    {item.title}
                  </span>
                </span>
                <span className="pl-4 text-xs text-muted-foreground">{item.body}</span>
                <span className="pl-4 text-xs text-muted-foreground">
                  {formatRelative(item.createdAt)}
                </span>
              </DropdownMenuItem>
            ))
          )}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/account/notifications">
            <Settings aria-hidden /> Notification settings
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
