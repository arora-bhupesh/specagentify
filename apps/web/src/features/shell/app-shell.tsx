import { Menu, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { MfaGate } from '@/features/members/mfa-gate';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/auth-context';
import { NotificationBell } from '@/features/notifications/notification-bell';
import { cn } from '@/lib/utils';
import { CommandPalette } from './command-palette';
import { navItems } from './nav-items';
import { UserMenu } from './user-menu';
import { WorkspaceSwitcher } from './workspace-switcher';

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

function openPalette() {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'k', metaKey: isMac, ctrlKey: !isMac }),
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col gap-4 p-3">
      <div className="px-2 pt-1 text-sm font-semibold tracking-tight">SpecAgentify</div>
      <WorkspaceSwitcher />
      <Button
        variant="outline"
        className="justify-between text-muted-foreground"
        onClick={openPalette}
      >
        <span className="flex items-center gap-2">
          <Search aria-hidden /> Search
        </span>
        <kbd className="rounded border bg-muted px-1.5 font-mono text-[10px]">
          {isMac ? '⌘' : 'Ctrl'} K
        </kbd>
      </Button>
      <nav aria-label="Main" className="flex-1">
        <ul className="space-y-1">
          {navItems
            .filter((item) => !item.paletteOnly)
            .map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.to === '/'}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4',
                      isActive
                        ? 'bg-accent font-medium text-accent-foreground'
                        : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                    )
                  }
                >
                  <item.icon aria-hidden /> {item.label}
                </NavLink>
              </li>
            ))}
        </ul>
      </nav>
      <NotificationBell />
      <UserMenu />
    </div>
  );
}

/** Authenticated layout: sidebar (drawer on mobile), main outlet, ⌘K. */
export function AppShell() {
  const { authDisabled } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setMobileOpen(false), [location.pathname]);

  return (
    <div className="flex min-h-screen">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 border-r bg-muted/20 md:block">
        <Sidebar />
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div
            aria-hidden
            className="absolute inset-0 bg-black/50"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="absolute inset-y-0 left-0 w-64 border-r bg-background">
            <Button
              variant="ghost"
              size="icon"
              className="absolute right-2 top-2"
              aria-label="Close navigation"
              onClick={() => setMobileOpen(false)}
            >
              <X aria-hidden />
            </Button>
            <Sidebar onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b px-4 py-2 md:hidden">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Open navigation"
            onClick={() => setMobileOpen(true)}
          >
            <Menu aria-hidden />
          </Button>
          <span className="text-sm font-semibold">SpecAgentify</span>
        </header>
        {authDisabled && (
          <div className="border-b border-warning/40 bg-warning/10 px-4 py-1.5 text-xs">
            Authentication is disabled (local development). Every request runs as the
            dev user.
          </div>
        )}
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-6xl flex-1 p-4 md:p-8"
        >
          <MfaGate>
            <Outlet />
          </MfaGate>
        </main>
      </div>
      <CommandPalette />
    </div>
  );
}
