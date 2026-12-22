import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesReadyTaskFilters, readyTaskFilterOptions, readyTaskProducerIds, readyTaskWebsiteIds } from '../../src/utils/readyTaskFilters.ts';
import { UNASSIGNED_PRODUCER } from '../../src/utils/batchAssignments.ts';

test('ready filters include only producers and sites with pending ready articles', () => {
  const task = {
    content_producer_id: 'alice', websites: ['site-a', 'site-b'],
    articles: [
      { status: 'published', website: 'site-a', content_producer_id: 'alice' },
      { status: 'ready', website: 'site-b', content_producer_id: 'bob' },
    ],
  };
  assert.deepEqual(readyTaskProducerIds(task), ['bob']);
  assert.deepEqual(readyTaskWebsiteIds(task), ['site-b']);
  assert.equal(matchesReadyTaskFilters(task, 'bob', 'site-b'), true);
  assert.equal(matchesReadyTaskFilters(task, 'alice', 'site-b'), false);
  assert.equal(matchesReadyTaskFilters(task, 'bob', 'site-a'), false);
});

test('producer and website filters must match the same pending article', () => {
  const task = { content_producer_id: null, websites: ['site-a', 'site-b'], articles: [
    { status: 'ready', website: 'site-a', content_producer_id: 'alice' },
    { status: 'ready', website: 'site-b', content_producer_id: 'bob' },
  ] };
  assert.equal(matchesReadyTaskFilters(task, 'alice', 'site-b'), false);
  assert.equal(matchesReadyTaskFilters(task, 'alice', 'site-a'), true);
});

test('ready task options use the current task set and keep legacy task assignment fallbacks', () => {
  const tasks = [
    { content_producer_id: null, websites: ['site-a'], articles: [{ status: 'ready', website: null, content_producer_id: null }] },
    { content_producer_id: 'alice', websites: ['site-b'], articles: [] },
  ];
  assert.deepEqual(readyTaskFilterOptions(tasks), { producerIds: [null, 'alice'], websiteIds: ['site-a', 'site-b'] });
  assert.equal(matchesReadyTaskFilters(tasks[0], UNASSIGNED_PRODUCER, 'site-a'), true);
  assert.equal(matchesReadyTaskFilters(tasks[1], 'alice', 'site-b'), true);
});

test('an article without its own website uses its task website in the filter options', () => {
  const task = { content_producer_id: 'alice', websites: ['site-a'], articles: [
    { status: 'ready', website: null, content_producer_id: null },
    { status: 'ready', website: 'site-b', content_producer_id: 'bob' },
  ] };
  assert.deepEqual(readyTaskWebsiteIds(task), ['site-a', 'site-b']);
  assert.equal(matchesReadyTaskFilters(task, 'alice', 'site-a'), true);
  assert.equal(matchesReadyTaskFilters(task, 'bob', 'site-a'), false);
});
