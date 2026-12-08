import { roleLabels } from '@specagentify/shared';
import { Building2, ChevronsUpDown, User } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useWorkspace } from '@/features/workspaces/workspace-context';

export function WorkspaceSwitcher() {
  const { workspace, workspaces, switchWorkspace } = useWorkspace();
  const navigate = useNavigate();
  const Icon = workspace.personal ? User : Building2;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className="w-full justify-between px-3"
          aria-label={`Workspace: ${workspace.name}. Switch workspace`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Icon aria-hidden />
            <span className="truncate">{workspace.name}</span>
          </span>
          <ChevronsUpDown className="opacity-50" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={workspace.id}
          onValueChange={(id) => {
            if (id === workspace.id) return;
            switchWorkspace(id);
            navigate('/projects');
          }}
        >
          {workspaces.map((item) => (
            <DropdownMenuRadioItem key={item.id} value={item.id}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{item.name}</span>
                <span className="text-xs text-muted-foreground">
                  {item.personal ? 'Personal · ' : ''}
                  {roleLabels[item.role]}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
