import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import { OrganizationRole } from '@prisma/client';
import { Permission } from '@qa-flow-hub/shared';
import { UnauthenticatedError } from '../errors';

/**
 * Everything about "who is asking" that the lower layers need.
 *
 * It travels in an AsyncLocalStorage rather than as a parameter threaded
 * through every call, for one specific reason: a parameter can be forgotten,
 * and forgetting it here means a repository query without an organization
 * filter. Reading it from the store means the repository cannot be built
 * without it — `requireOrganizationId()` throws instead of silently returning
 * everyone's data.
 */
export interface RequestContext {
  readonly requestId: string;
  readonly ipAddress?: string;
  readonly userAgent?: string;
  /** Filled in by the authentication guard. */
  userId?: string;
  /** The authenticated address, carried so audit lines read without a join. */
  email?: string;
  /** The session behind the access token, and whether it passed MFA. */
  sessionId?: string;
  mfaAuthenticated?: boolean;
  /** Filled in by the active-organization guard. */
  organizationId?: string;
  role?: OrganizationRole;
  /**
   * The roles the matched route declared with `@Roles`, stashed by the roles
   * guard so that the project-scoped check can apply *the same* list against
   * the role that project grants. Duplicating the list at every call site is
   * how the two layers would drift.
   */
  requiredRoles?: readonly OrganizationRole[];
  /** The permissions the matched route declared with `@RequirePermission`. */
  requiredPermissions?: readonly Permission[];
  /** Per-request memo of resolved effective permissions per project. */
  projectPermissions?: Map<string, ReadonlySet<Permission>>;
  /**
   * Per-request memo of resolved project roles. A single request may touch the
   * same project several times (loader, service, audit), and re-reading the
   * grant each time buys nothing: membership cannot change mid-request.
   */
  projectRoles?: Map<string, OrganizationRole>;
  /**
   * Set once the request passed a project-level authorization decision. The
   * `@ProjectScoped` contract interceptor refuses to answer a route that
   * declared requirements but never reached one.
   */
  projectAccessChecked?: boolean;
}

@Injectable()
export class TenantContextService {
  private readonly storage = new AsyncLocalStorage<RequestContext>();

  /** Runs `work` with `context` visible to everything it awaits. */
  run<T>(context: RequestContext, work: () => T): T {
    return this.storage.run(context, work);
  }

  get(): RequestContext | undefined {
    return this.storage.getStore();
  }

  /**
   * Runs `work` as the current request but for a different tenant — or for
   * none, when `organizationId` is null. Used by listeners whose data does not
   * belong to the request's organization (an account-level notification
   * written while an organization header was present). The request's own
   * context is untouched: the child store is a copy.
   */
  runForOrganization<T>(organizationId: string | null, work: () => T): T {
    const current = this.storage.getStore();
    const child: RequestContext = {
      requestId: current?.requestId ?? 'system',
      ...(current?.userId === undefined ? {} : { userId: current.userId }),
      ...(current?.email === undefined ? {} : { email: current.email }),
      ...(current?.ipAddress === undefined ? {} : { ipAddress: current.ipAddress }),
      ...(current?.userAgent === undefined ? {} : { userAgent: current.userAgent }),
      ...(organizationId === null
        ? {}
        : {
            organizationId,
            ...(current?.organizationId === organizationId && current.role !== undefined
              ? { role: current.role }
              : {}),
          }),
    };
    return this.storage.run(child, work);
  }

  /**
   * Runs background work of one organization with the authority of its owner
   * and no user (S8-F5 alert scan). The project checks of the services it
   * calls pass, audit entries carry no user, and nothing a request stored is
   * inherited. Only workers call this, never a request path.
   */
  runAsSystem<T>(organizationId: string, work: () => T): T {
    const child: RequestContext = {
      // The worker pass's correlation id when there is one (S8-F6): only the
      // id is inherited, never a user or a role.
      requestId: this.storage.getStore()?.requestId ?? 'system',
      organizationId,
      role: OrganizationRole.organization_owner,
    };
    return this.storage.run(child, work);
  }

  /**
   * Called by the authentication guard once the access token is verified.
   * Mutating the store rather than re-running it keeps the whole request in a
   * single asynchronous context.
   */
  setUser(userId: string, email: string): void {
    const store = this.storage.getStore();
    if (store !== undefined) {
      store.userId = userId;
      store.email = email;
    }
  }

  /** Called by the authentication guard with the verified session row. */
  setSession(sessionId: string, mfaAuthenticated: boolean): void {
    const store = this.storage.getStore();
    if (store !== undefined) {
      store.sessionId = sessionId;
      store.mfaAuthenticated = mfaAuthenticated;
    }
  }

  get sessionId(): string | undefined {
    return this.storage.getStore()?.sessionId;
  }

  get mfaAuthenticated(): boolean {
    return this.storage.getStore()?.mfaAuthenticated === true;
  }

  /** Called by the active-organization guard once membership is verified. */
  setOrganization(organizationId: string, role: OrganizationRole): void {
    const store = this.storage.getStore();
    if (store !== undefined) {
      store.organizationId = organizationId;
      store.role = role;
    }
  }

  get requestId(): string | undefined {
    return this.storage.getStore()?.requestId;
  }

  get userId(): string | undefined {
    return this.storage.getStore()?.userId;
  }

  get email(): string | undefined {
    return this.storage.getStore()?.email;
  }

  get organizationId(): string | undefined {
    return this.storage.getStore()?.organizationId;
  }

  get role(): OrganizationRole | undefined {
    return this.storage.getStore()?.role;
  }

  /** Called by the roles guard with whatever `@Roles` declared for the route. */
  setRequiredRoles(roles: readonly OrganizationRole[]): void {
    const store = this.storage.getStore();
    if (store !== undefined) {
      store.requiredRoles = roles;
    }
  }

  get requiredRoles(): readonly OrganizationRole[] {
    return this.storage.getStore()?.requiredRoles ?? [];
  }

  setRequiredPermissions(permissions: readonly Permission[]): void {
    const store = this.storage.getStore();
    if (store !== undefined) {
      store.requiredPermissions = permissions;
    }
  }

  get requiredPermissions(): readonly Permission[] {
    return this.storage.getStore()?.requiredPermissions ?? [];
  }

  cachedProjectPermissions(projectId: string): ReadonlySet<Permission> | undefined {
    return this.storage.getStore()?.projectPermissions?.get(projectId);
  }

  rememberProjectPermissions(projectId: string, permissions: ReadonlySet<Permission>): void {
    const store = this.storage.getStore();
    if (store === undefined) {
      return;
    }
    store.projectPermissions ??= new Map();
    store.projectPermissions.set(projectId, permissions);
  }

  markProjectAccessChecked(): void {
    const store = this.storage.getStore();
    if (store !== undefined) {
      store.projectAccessChecked = true;
    }
  }

  cachedProjectRole(projectId: string): OrganizationRole | undefined {
    return this.storage.getStore()?.projectRoles?.get(projectId);
  }

  rememberProjectRole(projectId: string, role: OrganizationRole): void {
    const store = this.storage.getStore();
    if (store === undefined) {
      return;
    }
    store.projectRoles ??= new Map();
    store.projectRoles.set(projectId, role);
  }

  /**
   * The organization every tenant-scoped query must filter by.
   *
   * Throwing is the point. A repository that reaches this method outside a
   * request — or inside a request that never resolved an organization — has a
   * bug, and the correct outcome is a 401, never an unfiltered query.
   */
  requireOrganizationId(): string {
    const organizationId = this.storage.getStore()?.organizationId;
    if (organizationId === undefined) {
      throw new UnauthenticatedError('No active organization in the request context');
    }
    return organizationId;
  }

  /**
   * The organization role the active-organization guard resolved.
   *
   * Throwing rather than defaulting: a project check that ran without an
   * organization role has no baseline to narrow, and guessing `viewer` would
   * turn a wiring bug into a silent authorization decision.
   */
  requireRole(): OrganizationRole {
    const role = this.storage.getStore()?.role;
    if (role === undefined) {
      throw new UnauthenticatedError('No organization role in the request context');
    }
    return role;
  }

  requireUserId(): string {
    const userId = this.storage.getStore()?.userId;
    if (userId === undefined) {
      throw new UnauthenticatedError('No authenticated user in the request context');
    }
    return userId;
  }
}
