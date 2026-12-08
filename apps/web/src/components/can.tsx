import { type Permission, permissionDeniedReason } from '@specagentify/shared';
import { cloneElement, type ReactElement } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { usePermission } from '@/features/workspaces/workspace-context';

type CanProps = {
  permission: Permission;
  /**
   * A single interactive element (usually a Button). When the role lacks the
   * permission it stays visible but is disabled, with a tooltip explaining
   * who can do it (03 UX principle 10) — never hidden-then-403.
   */
  children: ReactElement<{
    disabled?: boolean;
    'aria-disabled'?: boolean;
    onClick?: unknown;
    'aria-describedby'?: string;
  }>;
};

export function Can({ permission, children }: CanProps) {
  const allowed = usePermission(permission);
  if (allowed) return children;

  const reason = permissionDeniedReason(permission);
  // aria-disabled (not `disabled`) keeps the control focusable so keyboard
  // and screen-reader users can reach the explanation.
  const disabledChild = cloneElement(children, {
    'aria-disabled': true,
    disabled: undefined,
    onClick: (event: { preventDefault: () => void }) => event.preventDefault(),
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>{disabledChild}</TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}
