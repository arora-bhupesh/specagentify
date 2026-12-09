import type { ReactNode } from 'react';

type Schema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: unknown[];
  format?: string;
};

const MAX_DEPTH = 6;

function typeLabel(schema: Schema): string {
  const type = Array.isArray(schema.type)
    ? schema.type.join(' | ')
    : (schema.type ?? 'any');
  if (type === 'array' && schema.items) return `${typeLabel(schema.items)}[]`;
  return schema.format ? `${type} (${schema.format})` : type;
}

/**
 * Readable view of a JSON Schema: one row per property with type, required
 * and description. `renderDescription` lets a caller make top-level
 * descriptions editable.
 */
export function SchemaTree({
  schema,
  label,
  renderDescription,
}: {
  schema: unknown;
  label: string;
  renderDescription?: (name: string, description: string | undefined) => ReactNode;
}) {
  const root = (schema ?? {}) as Schema;
  const properties = Object.entries(root.properties ?? {});
  if (properties.length === 0) {
    return <p className="text-sm text-muted-foreground">No {label.toLowerCase()}.</p>;
  }
  return (
    <ul aria-label={label} className="divide-y rounded-md border">
      {properties.map(([name, child]) => (
        <Property
          key={name}
          name={name}
          schema={child}
          required={(root.required ?? []).includes(name)}
          depth={0}
          renderDescription={renderDescription}
        />
      ))}
    </ul>
  );
}

function Property({
  name,
  schema,
  required,
  depth,
  renderDescription,
}: {
  name: string;
  schema: Schema;
  required: boolean;
  depth: number;
  renderDescription?: (name: string, description: string | undefined) => ReactNode;
}) {
  const nested = schema.type === 'array' ? schema.items : schema;
  const children = Object.entries(nested?.properties ?? {});
  return (
    <li className="px-3 py-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono font-medium">{name}</span>
        <span className="font-mono text-xs text-muted-foreground">
          {typeLabel(schema)}
        </span>
        {required && (
          <span className="text-xs font-medium text-destructive">required</span>
        )}
        {schema.enum && (
          <span className="text-xs text-muted-foreground">
            one of {schema.enum.slice(0, 8).map(String).join(', ')}
            {schema.enum.length > 8 ? '…' : ''}
          </span>
        )}
      </div>
      {depth === 0 && renderDescription
        ? renderDescription(name, schema.description)
        : schema.description && (
            <p className="text-muted-foreground">{schema.description}</p>
          )}
      {children.length > 0 && depth < MAX_DEPTH && (
        <ul className="mt-2 border-l pl-3">
          {children.map(([childName, child]) => (
            <Property
              key={childName}
              name={childName}
              schema={child}
              required={(nested?.required ?? []).includes(childName)}
              depth={depth + 1}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
