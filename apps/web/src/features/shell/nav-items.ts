import {
  Activity,
  FolderKanban,
  KeyRound,
  ListChecks,
  type LucideIcon,
  Settings,
  Trash2,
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
    to: '/projects',
    label: 'Projects',
    icon: FolderKanban,
    keywords: ['apis', 'tools'],
  },
  { to: '/activity', label: 'Activity', icon: Activity, keywords: ['logs', 'calls'] },
  {
    to: '/api-keys',
    label: 'API keys',
    icon: KeyRound,
    keywords: ['agents', 'tokens'],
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
    keywords: ['members'],
  },
  {
    to: '/projects/trash',
    label: 'Trash',
    icon: Trash2,
    keywords: ['deleted', 'restore'],
    paletteOnly: true,
  },
];
