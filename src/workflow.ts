export const WORKFLOW_PLAN_VERSION = 1 as const;
const WORKFLOW_PLAN_V2_VERSION = 2 as const;
export const WORKFLOW_PLAN_V3_VERSION = 3 as const;

export type CheckoutStepV1 = Readonly<{
  kind: 'checkout';
}>;

export type RunStepV1 = Readonly<{
  kind: 'run';
  command: string;
}>;

export type WorkflowStepV1 = CheckoutStepV1 | RunStepV1;

export type JobPlanV1 = Readonly<{
  steps: readonly WorkflowStepV1[];
}>;

export type WorkflowPlanV1 = Readonly<{
  version: typeof WORKFLOW_PLAN_VERSION;
  jobs: Readonly<Record<string, JobPlanV1>>;
}>;

export type WorkflowTriggerV2 = 'candidate' | 'landed' | 'cleanup';

export type NamedWorkflowPlanV2 = Readonly<{
  trigger: WorkflowTriggerV2;
  jobs: Readonly<Record<string, JobPlanV1>>;
}>;

export type WorkflowPlanV2 = Readonly<{
  version: 2;
  workflows: Readonly<Record<string, NamedWorkflowPlanV2>>;
}>;

export type WorkflowTriggerV3 = WorkflowTriggerV2;
export type CandidateActivationV3 = 'eager' | 'ready';

export type ExecutionDefaultsV3 = Readonly<{
  env?: Readonly<Record<string, string>>;
  workingDirectory?: string;
}>;

export type CheckoutStepV3 = Readonly<{ kind: 'checkout' }> & ExecutionDefaultsV3;
export type RunStepV3 = Readonly<{ kind: 'run'; command: string }> & ExecutionDefaultsV3;
export type WorkflowStepV3 = CheckoutStepV3 | RunStepV3;

export type JobPlanV3 = Readonly<{
  image: string;
  steps: readonly WorkflowStepV3[];
  needs?: readonly string[];
  resourceClass?: string;
}> & ExecutionDefaultsV3;

export type NamedWorkflowPlanV3 = Readonly<{
  triggers: readonly WorkflowTriggerV3[];
  activation?: CandidateActivationV3;
  jobs: Readonly<Record<string, JobPlanV3>>;
}>;

export type WorkflowPlanV3 = Readonly<{
  version: typeof WORKFLOW_PLAN_V3_VERSION;
  workflows: Readonly<Record<string, NamedWorkflowPlanV3>>;
}>;

export type WorkflowSchedulingGraphV3 = Readonly<{
  version: typeof WORKFLOW_PLAN_V3_VERSION;
  workflows: Readonly<Record<string, Readonly<{
    triggers: readonly WorkflowTriggerV3[];
    activation?: CandidateActivationV3;
    jobs: Readonly<Record<string, Readonly<{
      needs: readonly string[];
      resourceClass: string;
    }>>>;
  }>>>;
}>;

export type WorkflowPlan = WorkflowPlanV1 | WorkflowPlanV2 | WorkflowPlanV3;

export class WorkflowValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowValidationError';
  }
}

export function checkout(): CheckoutStepV1 {
  return Object.freeze({ kind: 'checkout' });
}

export function run(command: string): RunStepV1 {
  if (typeof command !== 'string' || !command.trim()) {
    throw new WorkflowValidationError('run command must not be empty');
  }
  return Object.freeze({ kind: 'run', command });
}

export function job(steps: readonly WorkflowStepV1[]): JobPlanV1 {
  return parseJob({ steps }, 'job');
}

/** Build the legacy single-candidate-workflow V1 plan. */
export function workflow(jobs: Readonly<Record<string, JobPlanV1>>): WorkflowPlanV1 {
  return parseWorkflowPlanV1({ version: WORKFLOW_PLAN_VERSION, jobs });
}

export function checkoutV3(options: ExecutionDefaultsV3 = {}): CheckoutStepV3 {
  const value = asDataRecord(options, 'checkout');
  assertExactKeys(value, [], 'checkout', EXECUTION_DEFAULT_KEYS);
  return Object.freeze({ kind: 'checkout', ...parseExecutionDefaults(value, 'checkout') });
}

export function runV3(command: string, options: ExecutionDefaultsV3 = {}): RunStepV3 {
  const value = asDataRecord(options, 'run');
  assertExactKeys(value, [], 'run', EXECUTION_DEFAULT_KEYS);
  return Object.freeze({
    kind: 'run',
    command: parseNonblankString(command, 'run.command'),
    ...parseExecutionDefaults(value, 'run'),
  });
}

export function jobV3(definition: JobPlanV3): JobPlanV3 {
  return parseJobV3(definition, 'job');
}

export function namedWorkflowV3(definition: NamedWorkflowPlanV3): NamedWorkflowPlanV3 {
  return parseNamedWorkflowV3(definition, 'workflow');
}

export function workflowV3(workflows: WorkflowPlanV3['workflows']): WorkflowPlanV3 {
  return parseWorkflowPlanV3({ version: WORKFLOW_PLAN_V3_VERSION, workflows });
}

/** Strict data parser for the public workflow contract. */
export function parseWorkflowPlan(input: unknown): WorkflowPlan {
  const value = asRecord(input, 'workflow');
  const version = Object.getOwnPropertyDescriptor(value, 'version')?.value;
  if (version === WORKFLOW_PLAN_VERSION) return parseWorkflowPlanV1(value);
  if (version === WORKFLOW_PLAN_V2_VERSION) return parseWorkflowPlanV2(value);
  if (version === WORKFLOW_PLAN_V3_VERSION) return parseWorkflowPlanV3(value);
  throw new WorkflowValidationError(
    `workflow version must be ${WORKFLOW_PLAN_VERSION}, ${WORKFLOW_PLAN_V2_VERSION}, or ${WORKFLOW_PLAN_V3_VERSION}`,
  );
}

export function canonicalWorkflowPlan(input: unknown): string {
  return canonicalJson(parseWorkflowPlan(input));
}

export async function workflowPlanDigest(input: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalWorkflowPlan(input));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Project a validated V3 plan onto the fields used for static scheduling. */
export function extractWorkflowSchedulingGraph(input: unknown): WorkflowSchedulingGraphV3 {
  const { version, workflows } = parseWorkflowPlanV3(input);
  const graph = Object.entries(workflows).map(([name, workflow]) => {
    const jobs = Object.fromEntries(Object.entries(workflow.jobs).map(([jobName, { needs, resourceClass }]) => [
      jobName, Object.freeze({ needs, resourceClass }),
    ]));
    return [name, Object.freeze({
      triggers: workflow.triggers,
      ...(workflow.activation === undefined ? {} : { activation: workflow.activation }),
      jobs: Object.freeze(jobs),
    })] as const;
  });
  return Object.freeze({
    version,
    workflows: Object.freeze(Object.fromEntries(graph)),
  });
}

function parseWorkflowPlanV1(value: Record<string, unknown>): WorkflowPlanV1 {
  assertExactKeys(value, ['version', 'jobs'], 'workflow');
  if (value.version !== WORKFLOW_PLAN_VERSION) {
    throw new WorkflowValidationError(`workflow version must be ${WORKFLOW_PLAN_VERSION}`);
  }
  const jobs = parseJobs(value.jobs, 'workflow.jobs', 'workflow must contain at least one job');
  return Object.freeze({
    version: WORKFLOW_PLAN_VERSION,
    jobs,
  });
}

function parseWorkflowPlanV2(value: Record<string, unknown>): WorkflowPlanV2 {
  assertExactKeys(value, ['version', 'workflows'], 'workflow');
  if (value.version !== WORKFLOW_PLAN_V2_VERSION) {
    throw new WorkflowValidationError(`workflow version must be ${WORKFLOW_PLAN_V2_VERSION}`);
  }

  const workflowsInput = asRecord(value.workflows, 'workflow.workflows');
  const names = Object.keys(workflowsInput);
  if (!names.length) throw new WorkflowValidationError('workflow must contain at least one named workflow');

  const workflows: Record<string, NamedWorkflowPlanV2> = {};
  for (const rawName of names) {
    const name = normalizeWorkflowName(rawName);
    if (Object.hasOwn(workflows, name)) {
      throw new WorkflowValidationError(`duplicate workflow ${JSON.stringify(name)} after normalization`);
    }
    const label = `workflow.workflows[${JSON.stringify(rawName)}]`;
    const workflow = asRecord(workflowsInput[rawName], label);
    assertExactKeys(workflow, ['trigger', 'jobs'], label);
    Object.defineProperty(workflows, name, {
      value: Object.freeze({
        trigger: parseTrigger(workflow.trigger, `${label}.trigger`),
        jobs: parseJobs(workflow.jobs, `${label}.jobs`, undefined, true),
      }),
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }

  return Object.freeze({
    version: WORKFLOW_PLAN_V2_VERSION,
    workflows: Object.freeze(workflows),
  });
}

function parseJobs(
  input: unknown,
  label: string,
  emptyMessage = `${label} must contain at least one job`,
  requireTransportSafeName = false,
): Readonly<Record<string, JobPlanV1>> {
  const jobsInput = asRecord(input, label);
  const names = Object.keys(jobsInput);
  if (!names.length) throw new WorkflowValidationError(emptyMessage);

  const jobs: Record<string, JobPlanV1> = {};
  for (const rawName of names) {
    const name = requireTransportSafeName
      ? normalizeV2JobName(rawName)
      : normalizeName(rawName, 'workflow job name');
    if (Object.hasOwn(jobs, name)) {
      throw new WorkflowValidationError(`duplicate workflow job ${JSON.stringify(name)} after normalization`);
    }
    Object.defineProperty(jobs, name, {
      value: parseJob(jobsInput[rawName], `${label}[${JSON.stringify(rawName)}]`),
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  return Object.freeze(jobs);
}

function parseTrigger(input: unknown, label: string): WorkflowTriggerV2 {
  if (input === 'candidate' || input === 'landed' || input === 'cleanup') return input;
  throw new WorkflowValidationError(`${label} must be one of "candidate", "landed", or "cleanup"`);
}

const EXECUTION_DEFAULT_KEYS = ['env', 'workingDirectory'] as const;

function parseWorkflowPlanV3(input: unknown) {
  const value = asDataRecord(input, 'workflow');
  assertExactKeys(value, ['version', 'workflows'], 'workflow');
  if (value.version !== WORKFLOW_PLAN_V3_VERSION) {
    throw new WorkflowValidationError(`workflow version must be ${WORKFLOW_PLAN_V3_VERSION}`);
  }
  return Object.freeze({
    version: WORKFLOW_PLAN_V3_VERSION,
    workflows: parseNamedMap(value.workflows, 'workflow.workflows', 'workflow name', parseNamedWorkflowV3),
  });
}

function parseNamedWorkflowV3(input: unknown, label: string): Omit<NamedWorkflowPlanV3, 'jobs'> & {
  readonly jobs: Readonly<Record<string, ReturnType<typeof parseJobV3>>>;
} {
  const value = asDataRecord(input, label);
  assertExactKeys(value, ['triggers', 'jobs'], label, ['activation']);
  const triggers = parseDataArray(value.triggers, `${label}.triggers`, parseTrigger);
  if (triggers.length === 0) throw new WorkflowValidationError(`${label}.triggers must not be empty`);
  const orderedTriggers = sortedUnique(triggers, `${label}.triggers`);

  const jobs = parseNamedMap(value.jobs, `${label}.jobs`, 'workflow job name', parseJobV3);
  validateDependencies(jobs, `${label}.jobs`);

  if (!triggers.includes('candidate')) {
    if (Object.hasOwn(value, 'activation')) {
      throw new WorkflowValidationError(`${label}.activation requires a candidate trigger`);
    }
    return Object.freeze({ triggers: orderedTriggers, jobs });
  }

  const activation = Object.hasOwn(value, 'activation') ? value.activation : 'eager';
  if (activation !== 'eager' && activation !== 'ready') {
    throw new WorkflowValidationError(`${label}.activation must be "eager" or "ready"`);
  }
  return Object.freeze({ triggers: orderedTriggers, activation, jobs });
}

function parseJobV3(input: unknown, label: string) {
  const value = asDataRecord(input, label);
  assertExactKeys(value, ['image', 'steps'], label, ['needs', 'resourceClass', ...EXECUTION_DEFAULT_KEYS]);
  const image = parseNonblankString(value.image, `${label}.image`);
  if (/\s/u.test(image)) throw new WorkflowValidationError(`${label}.image must not contain whitespace`);

  const resourceClass = Object.hasOwn(value, 'resourceClass') ? value.resourceClass : 'standard';
  if (typeof resourceClass !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(resourceClass)) {
    throw new WorkflowValidationError(`${label}.resourceClass must be a lowercase identifier with optional hyphens`);
  }

  const steps = parseDataArray(value.steps, `${label}.steps`, parseStepV3);
  if (steps.length === 0) throw new WorkflowValidationError(`${label}.steps must not be empty`);

  const needs = Object.hasOwn(value, 'needs')
    ? parseDataArray(value.needs, `${label}.needs`, parseIdentity)
    : [];
  return Object.freeze({
    image,
    steps: Object.freeze(steps),
    needs: sortedUnique(needs, `${label}.needs`),
    resourceClass,
    ...parseExecutionDefaults(value, label),
  });
}

function parseStepV3(input: unknown, label: string): WorkflowStepV3 {
  const value = asDataRecord(input, label);
  if (value.kind === 'checkout') {
    assertExactKeys(value, ['kind'], label, EXECUTION_DEFAULT_KEYS);
    return Object.freeze({ kind: 'checkout', ...parseExecutionDefaults(value, label) });
  }
  if (value.kind === 'run') {
    assertExactKeys(value, ['kind', 'command'], label, EXECUTION_DEFAULT_KEYS);
    return Object.freeze({
      kind: 'run',
      command: parseNonblankString(value.command, `${label}.command`),
      ...parseExecutionDefaults(value, label),
    });
  }
  throw new WorkflowValidationError(`${label}.kind is not supported`);
}

function parseExecutionDefaults(value: Record<string, unknown>, label: string): ExecutionDefaultsV3 {
  const result: { env?: Readonly<Record<string, string>>; workingDirectory?: string } = {};
  if (Object.hasOwn(value, 'env')) {
    const envLabel = `${label}.env`;
    const env = asDataRecord(value.env, envLabel);
    const entries = Object.entries(env).map(([key, entry]) => {
      if (!key || /[=\0]/u.test(key) || !isWellFormedUtf16(key)) {
        throw new WorkflowValidationError(`${envLabel} contains an invalid environment variable name`);
      }
      return [key, parseDataString(entry, `${envLabel}[${JSON.stringify(key)}]`)] as const;
    });
    if (entries.length > 0) result.env = Object.freeze(Object.fromEntries(entries));
  }
  if (Object.hasOwn(value, 'workingDirectory')) {
    result.workingDirectory = parseNonblankString(value.workingDirectory, `${label}.workingDirectory`);
  }
  return result;
}

function parseDataString(input: unknown, label: string): string {
  if (typeof input !== 'string' || input.includes('\0') || !isWellFormedUtf16(input)) {
    throw new WorkflowValidationError(`${label} must be a well-formed string without NUL`);
  }
  return input;
}

function parseNonblankString(input: unknown, label: string): string {
  const value = parseDataString(input, label);
  if (!value.trim()) throw new WorkflowValidationError(`${label} must not be empty`);
  return value;
}

function parseIdentity(input: unknown, label: string): string {
  return normalizeName(parseDataString(input, label), label);
}

function parseNamedMap<T>(
  input: unknown,
  label: string,
  identityLabel: string,
  parseEntry: (value: unknown, label: string) => T,
): Readonly<Record<string, T>> {
  const value = asDataRecord(input, label);
  const rawNames = Object.keys(value);
  if (rawNames.length === 0) throw new WorkflowValidationError(`${label} must not be empty`);

  const entries = new Map<string, T>();
  for (const rawName of rawNames) {
    const name = parseIdentity(rawName, identityLabel);
    if (entries.has(name)) throw new WorkflowValidationError(`${label} contains duplicate name ${JSON.stringify(name)}`);
    entries.set(name, parseEntry(value[rawName], `${label}[${JSON.stringify(rawName)}]`));
  }
  const orderedNames = [...entries.keys()].sort();
  return Object.freeze(Object.fromEntries(orderedNames.map((name) => [name, entries.get(name)!])));
}

function parseDataArray<T>(input: unknown, label: string, parseEntry: (value: unknown, label: string) => T): T[] {
  if (!Array.isArray(input)) throw new WorkflowValidationError(`${label} must be an array`);
  if (Reflect.ownKeys(input).length !== input.length + 1) {
    throw new WorkflowValidationError(`${label} must be a dense array without extra properties`);
  }
  return Array.from({ length: input.length }, (_, index) => {
    const entryLabel = `${label}[${index}]`;
    const property = Object.getOwnPropertyDescriptor(input, index);
    if (!property?.enumerable || !Object.hasOwn(property, 'value')) {
      throw new WorkflowValidationError(`${entryLabel} must be a data entry`);
    }
    return parseEntry(property.value, entryLabel);
  });
}

function sortedUnique<T extends string>(values: T[], label: string): readonly T[] {
  if (new Set(values).size !== values.length) throw new WorkflowValidationError(`${label} contains duplicate entries`);
  return Object.freeze(values.sort());
}

function validateDependencies(jobs: Readonly<Record<string, { needs: readonly string[] }>>, label: string): void {
  const remaining = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const ready: string[] = [];

  for (const [name, { needs }] of Object.entries(jobs)) {
    remaining.set(name, needs.length);
    if (needs.length === 0) ready.push(name);
    for (const dependency of needs) {
      if (!Object.hasOwn(jobs, dependency)) {
        throw new WorkflowValidationError(`${label}[${JSON.stringify(name)}] needs unknown job ${JSON.stringify(dependency)}`);
      }
      const names = dependents.get(dependency);
      if (names) names.push(name);
      else dependents.set(dependency, [name]);
    }
  }

  // Processing a prerequisite releases any dependent with no outstanding edges.
  for (const name of ready) {
    for (const dependent of dependents.get(name) ?? []) {
      const count = remaining.get(dependent)! - 1;
      remaining.set(dependent, count);
      if (count === 0) ready.push(dependent);
    }
  }
  if (ready.length !== remaining.size) throw new WorkflowValidationError(`${label} contains a dependency cycle`);
}

function parseJob(input: unknown, label: string): JobPlanV1 {
  const value = asRecord(input, label);
  assertExactKeys(value, ['steps'], label);
  if (!Array.isArray(value.steps) || !value.steps.length) {
    throw new WorkflowValidationError(`${label}.steps must contain at least one step`);
  }

  const steps: WorkflowStepV1[] = [];
  for (let index = 0; index < value.steps.length; index += 1) {
    if (!Object.hasOwn(value.steps, index)) {
      throw new WorkflowValidationError(`${label}.steps[${index}] is missing`);
    }
    steps.push(parseStep(value.steps[index], `${label}.steps[${index}]`));
  }

  return Object.freeze({
    steps: Object.freeze(steps),
  });
}

function parseStep(input: unknown, label: string): WorkflowStepV1 {
  const value = asRecord(input, label);
  if (value.kind === 'checkout') {
    assertExactKeys(value, ['kind'], label);
    return checkout();
  }
  if (value.kind === 'run') {
    assertExactKeys(value, ['kind', 'command'], label);
    if (typeof value.command !== 'string' || !value.command.trim()) {
      throw new WorkflowValidationError(`${label}.command must not be empty`);
    }
    return Object.freeze({ kind: 'run', command: value.command });
  }
  throw new WorkflowValidationError(`${label}.kind is not supported`);
}

function normalizeWorkflowName(value: string): string {
  const name = normalizeName(value, 'workflow name');
  if (name.includes('\0')) throw new WorkflowValidationError('workflow name must not contain NUL');
  if (!isWellFormedUtf16(name)) throw new WorkflowValidationError('workflow name must be well-formed Unicode');
  return name;
}

function normalizeV2JobName(value: string): string {
  const name = normalizeName(value, 'workflow job name');
  if (name.includes('\0')) throw new WorkflowValidationError('WorkflowPlanV2 job name must not contain NUL');
  if (!isWellFormedUtf16(name)) {
    throw new WorkflowValidationError('WorkflowPlanV2 job name must be well-formed Unicode');
  }
  return name;
}

function normalizeName(value: string, label: string): string {
  const name = value.trim();
  if (!name) throw new WorkflowValidationError(`${label} must not be empty`);
  if (name.length > 120) throw new WorkflowValidationError(`${label} is too long`);
  return name;
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
      continue;
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) return false;
  }
  return true;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new WorkflowValidationError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asDataRecord(input: unknown, label: string): Record<string, unknown> {
  const value = asRecord(input, label);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    throw new WorkflowValidationError(`${label} must be a plain object`);
  }
  for (const key of Reflect.ownKeys(value)) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !property?.enumerable || !Object.hasOwn(property, 'value')) {
      throw new WorkflowValidationError(`${label} must contain only enumerable string-keyed data fields`);
    }
  }
  return value;
}

function assertExactKeys(
  value: Record<string, unknown>, required: readonly string[], label: string, optional: readonly string[] = [],
): void {
  const allowedSet = new Set([...required, ...optional]);
  const extra = Object.keys(value).filter((key) => !allowedSet.has(key));
  if (extra.length) {
    throw new WorkflowValidationError(`${label} contains unsupported field ${JSON.stringify(extra[0])}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) {
      throw new WorkflowValidationError(`${label} is missing required field ${JSON.stringify(key)}`);
    }
  }
}

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new WorkflowValidationError('canonical workflow values must be finite');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  throw new WorkflowValidationError('canonical workflow contains a non-JSON value');
}
