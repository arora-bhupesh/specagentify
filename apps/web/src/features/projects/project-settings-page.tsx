import type { ProjectDetail } from '@specagentify/shared';
import { useEffect } from 'react';
import { useLocation, useOutletContext } from 'react-router-dom';
import { DangerZone } from './danger-zone';
import { EnvironmentsSection } from './environments-section';
import { GeneralSettingsForm } from './general-settings-form';

export function ProjectSettingsPage() {
  const project = useOutletContext<ProjectDetail>();
  const { hash } = useLocation();

  useEffect(() => {
    if (hash)
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [hash]);

  return (
    <div className="max-w-3xl space-y-6">
      <GeneralSettingsForm key={project.id} project={project} />
      <EnvironmentsSection project={project} />
      <DangerZone project={project} />
    </div>
  );
}
