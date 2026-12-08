import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { IS_PUBLIC_KEY } from '../auth/public.decorator';
import { ROUTE_ACCESS_KEY, type RouteAccess } from './authz.decorators';

export type RouteAccessKind = 'public' | RouteAccess | null;

export type InventoriedRoute = {
  method: string;
  /** Path without the global `api` prefix, e.g. `/projects/:slug`. */
  path: string;
  controller: string;
  handler: string;
  access: RouteAccessKind;
  /** Both `@Public` and an access decorator: ambiguous, treated as an error. */
  conflicting: boolean;
};

function joinPath(...parts: Array<string | undefined>): string {
  const joined = parts
    .flatMap((part) => (part ?? '').split('/'))
    .filter((segment) => segment.length > 0)
    .join('/');
  return `/${joined}`;
}

/**
 * Every HTTP route registered in the app with the access rule that guards
 * it. Used by the route inventory test and the tenant-isolation harness.
 */
export function listRoutes(app: INestApplication): InventoriedRoute[] {
  const discovery = app.get(DiscoveryService);
  const scanner = app.get(MetadataScanner);
  const reflector = app.get(Reflector);
  const routes: InventoriedRoute[] = [];

  for (const wrapper of discovery.getControllers()) {
    const { instance, metatype } = wrapper;
    if (!instance || !metatype) continue;
    const controllerPaths = ([] as string[]).concat(
      Reflect.getMetadata(PATH_METADATA, metatype) ?? '',
    );
    const prototype = Object.getPrototypeOf(instance) as object;

    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = (prototype as Record<string, unknown>)[name];
      if (typeof handler !== 'function') continue;
      const methodPath = Reflect.getMetadata(PATH_METADATA, handler) as
        string | string[] | undefined;
      if (methodPath === undefined) continue;
      const requestMethod = Reflect.getMetadata(METHOD_METADATA, handler) as
        RequestMethod | undefined;

      const targets = [handler, metatype];
      const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets);
      const access = reflector.getAllAndOverride<RouteAccess | undefined>(
        ROUTE_ACCESS_KEY,
        targets,
      );

      for (const base of controllerPaths) {
        for (const path of ([] as string[]).concat(methodPath)) {
          routes.push({
            method: RequestMethod[requestMethod ?? RequestMethod.GET],
            path: joinPath(base, path),
            controller: metatype.name,
            handler: name,
            access: isPublic ? 'public' : (access ?? null),
            conflicting: Boolean(isPublic && access),
          });
        }
      }
    }
  }
  return routes.sort((a, b) =>
    `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`),
  );
}
