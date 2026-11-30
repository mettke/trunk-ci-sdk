import assert from 'node:assert/strict';
import test from 'node:test';

import {
  WorkflowValidationError,
  canonicalWorkflowPlan,
  checkoutV3,
  extractWorkflowSchedulingGraph,
  jobV3,
  namedWorkflowV3,
  parseWorkflowPlan,
  runV3,
  workflowPlanDigest,
  workflowV3,
  type WorkflowPlanV3,
} from '../src/index.ts';

const simpleJob = { image: 'node:24', steps: [{ kind: 'run', command: 'npm test' }] } as const;

test('V3 authoring produces the same canonical data and digest as plain JSON', async () => {
  const plan = workflowV3({
    ci: namedWorkflowV3({ triggers: ['candidate'], jobs: { test: jobV3(simpleJob) } }),
  });
  const plain: unknown = JSON.parse(
    '{"version":3,"workflows":{" ci ":{"triggers":["candidate"],"jobs":{"test":{"image":"node:24","steps":[{"kind":"run","command":"npm test"}],"needs":[],"resourceClass":"standard","env":{}}}}}}',
  );
  const expected = '{"version":3,"workflows":{"ci":{"activation":"eager","jobs":{"test":{"image":"node:24","needs":[],"resourceClass":"standard","steps":[{"command":"npm test","kind":"run"}]}},"triggers":["candidate"]}}}';
  const digest = 'd0fb507927dec4526ce1748b4b85cbb2af84b31994616636c09bf894417faa0f';

  assert.deepEqual(plan, parseWorkflowPlan(plain));
  assert.equal(canonicalWorkflowPlan(plan), expected);
  assert.equal(canonicalWorkflowPlan(plain), expected);
  assert.equal(await workflowPlanDigest(plan), digest);
  assert.equal(await workflowPlanDigest(plain), digest);
  assert.equal(canonicalWorkflowPlan(JSON.parse(expected)), expected);
});

test('V3 preserves sequential steps and job and step execution settings', async () => {
  const env = { LEVEL: 'job', INHERITED: 'yes' };
  const authored = jobV3({
    image: 'registry.example/team/checker:v1',
    env,
    workingDirectory: 'work dir',
    steps: [
      runV3('  printf hello\n', { env: { LEVEL: '', EXTRA: 'step' }, workingDirectory: '.' }),
      checkoutV3({ workingDirectory: 'source' }),
      runV3('npm test'),
    ],
  });
  env.LEVEL = 'changed after authoring';
  assert.deepEqual(authored, {
    image: 'registry.example/team/checker:v1',
    env: { LEVEL: 'job', INHERITED: 'yes' },
    workingDirectory: 'work dir',
    needs: [],
    resourceClass: 'standard',
    steps: [
      { kind: 'run', command: '  printf hello\n', env: { LEVEL: '', EXTRA: 'step' }, workingDirectory: '.' },
      { kind: 'checkout', workingDirectory: 'source' },
      { kind: 'run', command: 'npm test' },
    ],
  });
  assert.ok(Object.isFrozen(authored.env));
  assert.ok(Object.isFrozen(authored.steps[0]));
  assert.ok(Object.isFrozen(authored.steps));

  const plan = (steps: typeof authored.steps) => workflowV3({
    ci: { triggers: ['candidate'], jobs: { test: { ...authored, steps } } },
  });
  assert.notEqual(
    await workflowPlanDigest(plan(authored.steps)),
    await workflowPlanDigest(plan([...authored.steps].reverse())),
  );
});

test('V3 extracts only the deterministic static scheduling graph', async () => {
  const plan: WorkflowPlanV3 = {
    version: 3,
    workflows: {
      ' z ': { triggers: ['cleanup'], jobs: { remove: simpleJob } },
      a: {
        activation: 'ready',
        triggers: ['landed', 'cleanup', 'candidate'],
        jobs: {
          check: { ...simpleJob, needs: [' test ', 'lint'], resourceClass: 'future-large' },
          test: simpleJob,
          lint: simpleJob,
        },
      },
    },
  };
  const reordered = workflowV3({
    a: {
      activation: 'ready',
      triggers: ['candidate', 'landed', 'cleanup'],
      jobs: {
        lint: { ...simpleJob, resourceClass: 'standard', needs: [] },
        ' test ': simpleJob,
        check: { ...simpleJob, resourceClass: 'future-large', needs: ['lint', 'test'] },
      },
    },
    z: { triggers: ['cleanup'], jobs: { remove: simpleJob } },
  });
  const graph = extractWorkflowSchedulingGraph(plan);
  assert.deepEqual(graph, {
    version: 3,
    workflows: {
      a: {
        activation: 'ready',
        triggers: ['candidate', 'cleanup', 'landed'],
        jobs: {
          check: { needs: ['lint', 'test'], resourceClass: 'future-large' },
          lint: { needs: [], resourceClass: 'standard' },
          test: { needs: [], resourceClass: 'standard' },
        },
      },
      z: { triggers: ['cleanup'], jobs: { remove: { needs: [], resourceClass: 'standard' } } },
    },
  });
  assert.equal(JSON.stringify(graph), JSON.stringify(extractWorkflowSchedulingGraph(reordered)));
  assert.equal(await workflowPlanDigest(plan), await workflowPlanDigest(reordered));

  const changedExecution: WorkflowPlanV3 = {
    ...plan,
    workflows: {
      ...plan.workflows,
      ' z ': { triggers: ['cleanup'], jobs: { remove: { image: 'alpine:3', steps: [checkoutV3()] } } },
    },
  };
  assert.deepEqual(extractWorkflowSchedulingGraph(changedExecution), graph);
  assert.notEqual(await workflowPlanDigest(changedExecution), await workflowPlanDigest(plan));
});

test('V3 rejects unresolved dependencies, duplicate edges and cycles', () => {
  const planWithJobs = (jobs: unknown) => ({ version: 3, workflows: { ci: { triggers: ['candidate'], jobs } } });
  const needs = (...names: string[]) => ({ ...simpleJob, needs: names });
  for (const badDependency of ['other-workflow-job', 'toString', '__proto__']) {
    const plan = planWithJobs({ test: needs(badDependency) });
    assert.throws(() => parseWorkflowPlan(plan), { name: 'WorkflowValidationError', message: /needs unknown job/ });
    assert.throws(() => extractWorkflowSchedulingGraph(plan), WorkflowValidationError);
  }
  const crossWorkflow = {
    version: 3,
    workflows: {
      a: { triggers: ['candidate'], jobs: { test: needs('build') } },
      b: { triggers: ['candidate'], jobs: { build: simpleJob } },
    },
  };
  assert.throws(() => parseWorkflowPlan(crossWorkflow), /needs unknown job "build"/);
  assert.throws(() => parseWorkflowPlan(planWithJobs({ test: needs(' test ') })), /dependency cycle/);
  assert.throws(() => parseWorkflowPlan(planWithJobs({ a: needs('b'), b: needs('c'), c: needs('a'), d: simpleJob })), /dependency cycle/);
  assert.throws(() => parseWorkflowPlan(planWithJobs({ a: simpleJob, b: needs('a', ' a ') })), /duplicate entries/);
});

test('V3 safely preserves special names as own data properties', () => {
  const plan = workflowV3({
    ['__proto__']: {
      triggers: ['candidate'],
      jobs: {
        ['__proto__']: { ...simpleJob, env: { ['__proto__']: 'string' } },
        constructor: { ...simpleJob, needs: ['__proto__'] },
      },
    },
  });
  const graph = extractWorkflowSchedulingGraph(plan);
  assert.ok(Object.hasOwn(graph.workflows, '__proto__'));
  const workflow = graph.workflows['__proto__'];
  assert.ok(workflow && Object.hasOwn(workflow.jobs, '__proto__'));
  assert.deepEqual(workflow.jobs['constructor']?.needs, ['__proto__']);
  assert.equal(Object.getPrototypeOf(workflow.jobs), Object.prototype);
  assert.match(canonicalWorkflowPlan(plan), /"env":\{"__proto__":"string"\}/);
});

test('V3 rejects malformed or unsupported data at every level', () => {
  const plan = (workflows: unknown) => ({ version: 3, workflows });
  const workflows = { ci: { triggers: ['candidate'], jobs: { test: simpleJob } } };

  for (const invalid of [
    { ...plan(workflows), provider: 'example' }, { ...plan(workflows), version: '3' },
    { ...plan(workflows), version: 4 }, plan({}), plan([]), plan(new Map()),
    plan({ ci: workflows.ci, ' ci ': workflows.ci }), plan({ '\0': workflows.ci }),
    plan({ '\ud800': workflows.ci }), plan({ ['x'.repeat(121)]: workflows.ci }),
  ]) {
    assert.throws(() => parseWorkflowPlan(invalid), WorkflowValidationError);
  }

  for (const invalid of [
    { triggers: undefined }, { triggers: 'candidate' }, { triggers: [] },
    { triggers: ['candidate', 'candidate'] }, { triggers: ['manual'] }, { triggers: Array(1) },
    { triggers: ['landed'], activation: 'eager' }, { activation: 'queued' }, { activation: undefined },
    { jobs: {} }, { jobs: { test: simpleJob, ' test': simpleJob } }, { jobs: { '': simpleJob } },
    { trigger: 'candidate' }, { required: true },
  ]) {
    assert.throws(() => parseWorkflowPlan(plan({ ci: { ...workflows.ci, ...invalid } })), WorkflowValidationError);
  }

  const withExtraArrayProperty = Object.assign([simpleJob.steps[0]], { extra: 'field' });
  const withGetter = Object.defineProperty({}, 'kind', { enumerable: true, get: () => assert.fail('getter ran') });
  for (const invalid of [
    { image: undefined }, { image: 'a bad image' }, { image: '  ' }, { image: ['node:24'] },
    { resourceClass: 'Standard' }, { resourceClass: 'made for provider' }, { resourceClass: null },
    { needs: 'test' }, { needs: [1] }, { needs: undefined }, { steps: undefined }, { steps: [] },
    { steps: Array(1) }, { steps: withExtraArrayProperty }, { steps: [withGetter] },
    { steps: [{ kind: 'checkout', ref: 'main' }] }, { steps: [{ kind: 'run', command: ' ' }] },
    { steps: [{ kind: 'run', command: 'echo\0hello' }] }, { steps: [{ kind: 'run' }] },
    { steps: [{ kind: 'uses', action: 'other' }] }, { steps: [{ kind: 'checkout', env: null }] },
    { steps: [{ kind: 'run', command: 'echo hello', workingDirectory: undefined }] },
    { env: { COUNT: 1 } }, { env: { 'A=B': 'value' } }, { env: { '': 'value' } },
    { env: { BAD: '\ud800' } }, { workingDirectory: '' }, { provider: 'example' },
  ]) {
    const job = { ...simpleJob, ...invalid };
    assert.throws(() => parseWorkflowPlan(plan({ ci: { ...workflows.ci, jobs: { test: job } } })), WorkflowValidationError);
  }
  assert.throws(() => extractWorkflowSchedulingGraph({ version: 1, jobs: {} }), WorkflowValidationError);
});
