import { z } from 'zod';
import {
  TEST_CASE_REVIEW_STATUSES,
  type TestCaseReviewStatus,
} from './test-case-review.contracts.js';
import type { DatasetRowView, TestParameterView } from './test-parameters.contracts.js';
import { paginationQuerySchema } from '../common/pagination.js';
import { PRIORITIES, tagsSchema } from '../requirements/requirement.contracts.js';
import {
  CustomFieldValues,
  customFieldFilterQuerySchema,
  customFieldValuesInputSchema,
} from '../customization/custom-field.contracts.js';

export const TEST_CASE_TYPES = [
  'functional',
  'regression',
  'smoke',
  'integration',
  'performance',
  'security',
  'usability',
  'exploratory',
] as const;
export type TestCaseType = (typeof TEST_CASE_TYPES)[number];

export const TEST_CASE_STATUSES = ['draft', 'active', 'deprecated'] as const;
export type TestCaseStatus = (typeof TEST_CASE_STATUSES)[number];

export const AUTOMATION_STATUSES = ['manual', 'candidate', 'automated'] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number];

// --- Suites ----------------------------------------------------------------

export const createSuiteSchema = z.object({
  projectId: z.string().min(1),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000).nullish(),
});
export type CreateSuiteInput = z.infer<typeof createSuiteSchema>;

export const updateSuiteSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).nullish(),
    position: z.number().int().min(0).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });
export type UpdateSuiteInput = z.infer<typeof updateSuiteSchema>;

export interface SuiteView {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  position: number;
  caseCount: number;
  createdAt: string;
  updatedAt: string;
}

// --- Sections --------------------------------------------------------------

export const createSectionSchema = z.object({
  suiteId: z.string().min(1),
  parentId: z.string().min(1).nullish(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullish(),
});
export type CreateSectionInput = z.infer<typeof createSectionSchema>;

export const updateSectionSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).nullish(),
    /**
     * Reparenting is allowed, but `null` (move to the root) has to be
     * distinguishable from "not provided", which is why this is nullish and the
     * service checks for `undefined` rather than falsiness.
     */
    parentId: z.string().min(1).nullish(),
    position: z.number().int().min(0).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>;

export interface SectionView {
  id: string;
  suiteId: string;
  parentId: string | null;
  name: string;
  description: string | null;
  position: number;
  children: SectionView[];
}

// --- Steps -----------------------------------------------------------------

/**
 * Steps are edited as a whole ordered list, not one by one. Positions are
 * derived from array order, so the client cannot produce gaps or duplicates and
 * there is no reordering endpoint to keep consistent.
 */
export const testStepSchema = z.object({
  action: z.string().trim().min(1).max(2000),
  expectedResult: z.string().trim().max(2000).nullish(),
  data: z.string().trim().max(2000).nullish(),
});
export type TestStepInput = z.infer<typeof testStepSchema>;

export const replaceStepsSchema = z.object({
  steps: z.array(testStepSchema).max(100),
  /** Optimistic lock (S7-F4): the case version the editor loaded. */
  version: z.number().int().min(1).optional(),
  changeReason: z.string().trim().min(1).max(500).optional(),
});
export type ReplaceStepsInput = z.infer<typeof replaceStepsSchema>;

export interface TestStepView {
  id: string;
  position: number;
  action: string;
  expectedResult: string | null;
  data: string | null;
}

// --- Cases -----------------------------------------------------------------

export const createTestCaseSchema = z.object({
  suiteId: z.string().min(1),
  sectionId: z.string().min(1).nullish(),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(20_000).nullish(),
  preconditions: z.string().trim().max(20_000).nullish(),
  expectedResult: z.string().trim().max(20_000).nullish(),
  type: z.enum(TEST_CASE_TYPES).default('functional'),
  priority: z.enum(PRIORITIES).default('medium'),
  automationStatus: z.enum(AUTOMATION_STATUSES).default('manual'),
  estimateMinutes: z.number().int().min(1).max(10_000).nullish(),
  tags: tagsSchema.default([]),
  steps: z.array(testStepSchema).max(100).default([]),
  customFields: customFieldValuesInputSchema.default({}),
});
export type CreateTestCaseInput = z.infer<typeof createTestCaseSchema>;

export const updateTestCaseSchema = z
  .object({
    title: z.string().trim().min(3).max(200).optional(),
    description: z.string().trim().max(20_000).nullish(),
    preconditions: z.string().trim().max(20_000).nullish(),
    expectedResult: z.string().trim().max(20_000).nullish(),
    type: z.enum(TEST_CASE_TYPES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    status: z.enum(TEST_CASE_STATUSES).optional(),
    automationStatus: z.enum(AUTOMATION_STATUSES).optional(),
    estimateMinutes: z.number().int().min(1).max(10_000).nullish(),
    tags: tagsSchema.optional(),
    sectionId: z.string().min(1).nullish(),
    /**
     * Sent together with the fields when an editor saves both at once, so one
     * save is one version. Omitted, the steps are left alone.
     */
    steps: z.array(testStepSchema).max(100).optional(),
    /** Patch semantics: only the listed fields change, `null` clears one. */
    customFields: customFieldValuesInputSchema.optional(),
    /** Optimistic lock (S7-F4): the case version the editor loaded. */
    version: z.number().int().min(1).optional(),
    /** Stored on the version a content change creates. */
    changeReason: z.string().trim().min(1).max(500).optional(),
  })
  .refine(
    (value) =>
      Object.keys(value).filter((key) => key !== 'version' && key !== 'changeReason').length > 0,
    {
      message: 'Provide at least one field to update',
    },
  );
export type UpdateTestCaseInput = z.infer<typeof updateTestCaseSchema>;

export const duplicateTestCaseSchema = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  sectionId: z.string().min(1).nullish(),
});
export type DuplicateTestCaseInput = z.infer<typeof duplicateTestCaseSchema>;

export const listTestCasesQuerySchema = paginationQuerySchema
  .extend({
    projectId: z.string().min(1),
    suiteId: z.string().min(1).optional(),
    sectionId: z.string().min(1).optional(),
    status: z.enum(TEST_CASE_STATUSES).optional(),
    reviewStatus: z.enum(TEST_CASE_REVIEW_STATUSES).optional(),
    type: z.enum(TEST_CASE_TYPES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    automationStatus: z.enum(AUTOMATION_STATUSES).optional(),
    tag: z.string().trim().toLowerCase().min(1).max(32).optional(),
    search: z.string().trim().min(1).max(120).optional(),
    /**
     * Query strings have no booleans. Kept as a literal union instead of a
     * transform so the schema's input and output types stay identical, which is
     * what lets the same schema be reused on the client.
     */
    includeArchived: z.enum(['true', 'false']).default('false'),
  })
  .merge(customFieldFilterQuerySchema);
export type ListTestCasesQuery = z.infer<typeof listTestCasesQuerySchema>;

export interface TestCaseView {
  id: string;
  projectId: string;
  suiteId: string;
  sectionId: string | null;
  key: string;
  title: string;
  description: string | null;
  preconditions: string | null;
  expectedResult: string | null;
  type: TestCaseType;
  priority: (typeof PRIORITIES)[number];
  status: TestCaseStatus;
  automationStatus: AutomationStatus;
  estimateMinutes: number | null;
  tags: string[];
  version: number;
  /** S7-F10: review state and the last approved version (kept when outdated). */
  reviewStatus: TestCaseReviewStatus;
  approvedVersion: number | null;
  customFields: CustomFieldValues;
  archivedAt: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TestCaseDetailView extends TestCaseView {
  steps: TestStepView[];
  /** Parameters and dataset rows (S7-F3); empty for a plain case. */
  parameters: TestParameterView[];
  dataset: DatasetRowView[];
}
