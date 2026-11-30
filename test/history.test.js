'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { QueryHistory } = require('../src/history');

test('records queries, deduping consecutive duplicates and blanks', () => {
  const history = new QueryHistory();
  history.record('one');
  history.record('one');
  history.record('   ');
  history.record('two');
  assert.deepEqual(history.entries, ['one', 'two']);
});

test('steps back through queries and forward to the draft', () => {
  const history = new QueryHistory();
  history.record('one');
  history.record('two');
  history.resetNavigation();

  assert.equal(history.prev('draft'), 'two');
  assert.equal(history.prev('two'), 'one');
  assert.equal(history.prev('one'), 'one');
  assert.equal(history.next(), 'two');
  assert.equal(history.next(), 'draft');
  assert.equal(history.next(), null);
});

test('caps the in-memory history', () => {
  const history = new QueryHistory(3);
  for (const entry of ['a', 'b', 'c', 'd']) history.record(entry);
  assert.deepEqual(history.entries, ['b', 'c', 'd']);
});

test('does nothing when history is empty', () => {
  const history = new QueryHistory();
  history.resetNavigation();
  assert.equal(history.prev('draft'), null);
  assert.equal(history.next(), null);
});
