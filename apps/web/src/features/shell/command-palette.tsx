import { Building2, FolderKanban } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { useProjects } from '@/features/projects/api';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { navItems } from './nav-items';

/**
 * Predictable matching: word-prefix matches rank above substring matches;
 * no fuzzy subsequences ("pet" must not match "Projects").
 */
export function paletteFilter(
  value: string,
  search: string,
  keywords: string[] = [],
): number {
  const query = search.trim().toLowerCase();
  if (!query) return 1;
  const haystack = `${value} ${keywords.join(' ')}`.toLowerCase();
  if (haystack.split(/[\s/_-]+/).some((word) => word.startsWith(query))) return 1;
  return haystack.includes(query) ? 0.5 : 0;
}

/** ⌘K / Ctrl+K: jump to a page, project or workspace (navigation only for now). */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { workspace, workspaces, switchWorkspace } = useWorkspace();
  const projects = useProjects();
  const projectRows = projects.data?.pages.flatMap((page) => page.items) ?? [];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="overflow-hidden p-0" hideClose>
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search for a page, project or workspace and press Enter to open it.
        </DialogDescription>
        <Command label="Command palette" filter={paletteFilter}>
          <CommandInput placeholder="Jump to a page or project…" />
          <CommandList>
            <CommandEmpty>No results.</CommandEmpty>
            <CommandGroup heading="Pages">
              {navItems.map((item) => (
                <CommandItem
                  key={item.to}
                  value={item.label}
                  keywords={item.keywords}
                  onSelect={() => go(item.to)}
                >
                  <item.icon aria-hidden /> {item.label}
                </CommandItem>
              ))}
            </CommandGroup>
            {projectRows.length > 0 && (
              <CommandGroup heading="Projects">
                {projectRows.map((project) => (
                  <CommandItem
                    key={project.id}
                    value={`${project.name} ${project.slug}`}
                    onSelect={() => go(`/projects/${project.slug}`)}
                  >
                    <FolderKanban aria-hidden /> {project.name}
                    <span className="ml-auto font-mono text-xs text-muted-foreground">
                      {project.slug}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {workspaces.length > 1 && (
              <CommandGroup heading="Switch workspace">
                {workspaces
                  .filter((item) => item.id !== workspace.id)
                  .map((item) => (
                    <CommandItem
                      key={item.id}
                      value={`${item.name} ${item.id}`}
                      keywords={['workspace', 'switch']}
                      onSelect={() => {
                        switchWorkspace(item.id);
                        go('/projects');
                      }}
                    >
                      <Building2 aria-hidden /> {item.name}
                    </CommandItem>
                  ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
