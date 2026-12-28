import { describe, expect, it } from 'vitest';
import {
  PROJECT_CREATOR_ROLES,
  canCreateProjects,
  organizationCapabilities,
  changePasswordSchema,
  emailSchema,
  loginSchema,
  passwordSchema,
  registerSchema,
} from './auth.contracts.js';

describe('emailSchema', () => {
  it('normalises case and surrounding whitespace', () => {
    // The database unique index is case-sensitive, so normalising here is what
    // stops "Ada@x.test" and "ada@x.test" becoming two accounts.
    expect(emailSchema.parse('  Ada@Example.TEST ')).toBe('ada@example.test');
  });

  it.each(['not-an-email', '@example.test', 'ada@', ''])('rejects %j', (value) => {
    expect(emailSchema.safeParse(value).success).toBe(false);
  });
});

describe('passwordSchema', () => {
  it('accepts a long password with mixed characters', () => {
    expect(passwordSchema.safeParse('Str0ngPassword!').success).toBe(true);
  });

  it.each([
    ['too short', 'Sh0rt!'],
    ['no uppercase', 'nouppercase1here'],
    ['no lowercase', 'NOLOWERCASE1HERE'],
    ['no digit', 'NoDigitsInHere!!'],
    ['over the maximum', `A1${'a'.repeat(200)}`],
  ])('rejects a password with %s', (_reason, value) => {
    expect(passwordSchema.safeParse(value).success).toBe(false);
  });
});

describe('registerSchema', () => {
  it('keeps a supported sign-up language and drops anything else', () => {
    const base = { email: 'ada@example.test', password: 'Str0ngPassword!', fullName: 'Ada' };
    expect(registerSchema.parse({ ...base, locale: 'es' }).locale).toBe('es');
    expect(registerSchema.parse({ ...base, locale: 'en' }).locale).toBe('en');
    expect(registerSchema.parse(base).locale).toBeUndefined();
    for (const locale of ['pt', 'ES', 42, null]) {
      const parsed = registerSchema.safeParse({ ...base, locale });
      expect(parsed.success && parsed.data.locale).toBeUndefined();
    }
  });

  it('drops unknown fields, which is the mass-assignment defence', () => {
    const parsed = registerSchema.parse({
      email: 'ada@example.test',
      password: 'Str0ngPassword!',
      fullName: 'Ada',
      isActive: false,
      role: 'organization_owner',
    });

    expect(parsed).toEqual({
      email: 'ada@example.test',
      password: 'Str0ngPassword!',
      fullName: 'Ada',
    });
  });
});

describe('loginSchema', () => {
  it('does not apply the password policy', () => {
    // A stored password may predate a policy change, and rejecting it here
    // would lock the user out with a message that also leaks the policy.
    expect(loginSchema.safeParse({ email: 'ada@example.test', password: 'old' }).success).toBe(
      true,
    );
  });
});

describe('changePasswordSchema', () => {
  it('refuses a new password identical to the current one', () => {
    const result = changePasswordSchema.safeParse({
      currentPassword: 'Str0ngPassword!',
      newPassword: 'Str0ngPassword!',
    });

    expect(result.success).toBe(false);
  });
});

describe('canCreateProjects', () => {
  it('allows exactly the roles of PROJECT_CREATOR_ROLES', () => {
    expect(PROJECT_CREATOR_ROLES).toEqual(['organization_owner', 'organization_admin']);
    expect(canCreateProjects('organization_owner')).toBe(true);
    expect(canCreateProjects('organization_admin')).toBe(true);
    for (const role of ['project_manager', 'qa_lead', 'tester', 'viewer'] as const) {
      expect(canCreateProjects(role)).toBe(false);
    }
  });
});

describe('organizationCapabilities', () => {
  it('derives every capability from ORGANIZATION_CAPABILITY_ROLES', () => {
    expect(organizationCapabilities('organization_owner')).toEqual({
      createProjects: true,
      manageOrganization: true,
      manageMembers: true,
      readBilling: true,
      manageBilling: true,
      readAuditLog: true,
      inspectNotifications: true,
      seeEveryProject: true,
    });
    const admin = organizationCapabilities('organization_admin');
    expect(admin.manageBilling).toBe(false);
    expect(admin.manageOrganization).toBe(false);
    expect(admin.manageMembers).toBe(true);
    expect(Object.values(organizationCapabilities('tester')).some(Boolean)).toBe(false);
  });
});
