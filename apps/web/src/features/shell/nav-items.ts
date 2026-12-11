import {
  Activity,
  FolderKanban,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  type LucideIcon,
  ScrollText,
  Plug,
  Settings,
  Shield,
  ShieldCheck,
  Trash2,
  Users,
  Workflow,
} from 'lucide-react';

export type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the command palette. */
  keywords?: string[];
  /** Hidden from the sidebar (palette only). */
  paletteOnly?: boolean;
};

/** Every section of the app; later stories fill the placeholders. */
export const navItems: NavItem[] = [
  {
    to: '/',
    label: 'Dashboard',
    icon: LayoutDashboard,
    keywords: ['home', 'overview', 'getting started'],
  },
  {
    to: '/projects',
    label: 'Projects',
    icon: FolderKanban,
    keywords: ['apis', 'tools'],
  },
  {
    to: '/connect',
    label: 'Connect',
    icon: Plug,
    keywords: ['mcp', 'claude', 'cursor', 'vs code', 'setup'],
  },
  { to: '/activity', label: 'Activity', icon: Activity, keywords: ['logs', 'calls'] },
  {
    to: '/api-keys',
    label: 'API keys',
    icon: KeyRound,
    keywords: ['agents', 'tokens'],
  },
  {
    to: '/policies',
    label: 'Policies',
    icon: Shield,
    keywords: ['guardrails', 'rules', 'guidance', 'block'],
  },
  {
    to: '/hooks',
    label: 'Hooks',
    icon: Workflow,
    keywords: ['transform', 'headers', 'response', 'errors', 'retry'],
  },
  {
    to: '/operations',
    label: 'Operations',
    icon: ListChecks,
    keywords: ['jobs', 'imports'],
  },
  {
    to: '/settings',
    label: 'Workspace settings',
    icon: Settings,
    keywords: ['mfa', 'export', 'delete workspace'],
  },
  {
    to: '/settings/members',
    label: 'Members',
    icon: Users,
    keywords: ['team', 'invite', 'roles', 'people'],
  },
  {
    to: '/settings/audit',
    label: 'Audit log',
    icon: ScrollText,
    keywords: ['history', 'who changed', 'security'],
  },
  {
    to: '/account/security',
    label: 'Account security',
    icon: ShieldCheck,
    keywords: ['mfa', '2fa', 'two-factor', 'sessions', 'sign out'],
    paletteOnly: true,
  },
  {
    to: '/projects/trash',
    label: 'Trash',
    icon: Trash2,
    keywords: ['deleted', 'restore'],
    paletteOnly: true,
  },
];
