'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_PORT,
  handoffModel,
  listModels,
  modelKey,
  modelsUrl,
  normalizeModels,
  normalizeVariants,
  studioPort,
} = require('../src/models');

const DEEPSEEK = {
  providerID: 'openrouter',
  id: 'deepseek/deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  providerName: 'OpenRouter',
  variants: ['low', 'medium', 'high'],
};

test('names the endpoint the Studio listens on', () => {
  assert.equal(studioPort({}), DEFAULT_PORT);
  assert.equal(studioPort({ X11LAUNCH_STUDIO_PORT: '46000' }), 46000);
  assert.equal(studioPort({ X11LAUNCH_STUDIO_PORT: 'nonsense' }), DEFAULT_PORT);
  assert.equal(studioPort({ X11LAUNCH_STUDIO_PORT: '99999' }), DEFAULT_PORT);
  assert.equal(modelsUrl({}), `http://127.0.0.1:${DEFAULT_PORT}/models`);
});

test('identifies a model as providerID/id', () => {
  assert.equal(modelKey(DEEPSEEK), 'openrouter/deepseek/deepseek-v4.1-flash');
  assert.equal(modelKey({ providerID: 'openrouter' }), '');
  assert.equal(modelKey(null), '');
});

test('keeps well-shaped faves and drops the rest', () => {
  const { favorites, default: fallback } = normalizeModels({
    favorites: [
      DEEPSEEK,
      { providerID: 'anthropic', id: 'claude-opus-4', name: 'Claude Opus 4' },
      { providerID: '', id: 'nameless' },
      { id: 'orphan' },
      'nonsense',
      null,
      DEEPSEEK,
    ],
    default: { providerID: 'anthropic', id: 'claude-opus-4', extra: 'ignored' },
  });

  assert.deepEqual(favorites, [
    DEEPSEEK,
    {
      providerID: 'anthropic',
      id: 'claude-opus-4',
      name: 'Claude Opus 4',
      providerName: 'anthropic',
      variants: [],
    },
  ]);
  assert.deepEqual(fallback, {
    providerID: 'anthropic',
    id: 'claude-opus-4',
    name: 'claude-opus-4',
    providerName: 'anthropic',
    variants: [],
  });
});

test('cleans and deduplicates the effort levels a model publishes', () => {
  assert.deepEqual(
    normalizeVariants([' low ', 'high', '', null, 4, 'low', 'x'.repeat(100)]),
    ['low', 'high', 'x'.repeat(80)],
  );
  assert.deepEqual(normalizeVariants('high'), []);
  assert.deepEqual(normalizeVariants(undefined), []);
});

test('a payload with nothing usable reads as no models', () => {
  assert.deepEqual(normalizeModels(null), { favorites: [], default: null });
  assert.deepEqual(normalizeModels({}), { favorites: [], default: null });
  assert.deepEqual(normalizeModels({ favorites: 'nope' }), { favorites: [], default: null });
});

test('asks the endpoint for the list it publishes', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { ok: true, json: async () => ({ favorites: [DEEPSEEK], default: null }) };
  };

  const models = await listModels({ fetchImpl, env: {} });
  assert.deepEqual(models.favorites, [DEEPSEEK]);
  assert.deepEqual(calls, [`http://127.0.0.1:${DEFAULT_PORT}/models`]);
});

test('an absent Studio is an empty list, not a failure', async () => {
  const refused = async () => {
    throw new Error('ECONNREFUSED');
  };
  assert.deepEqual(await listModels({ fetchImpl: refused }), { favorites: [], default: null });

  const failed = async () => ({ ok: false, status: 500, json: async () => ({}) });
  assert.deepEqual(await listModels({ fetchImpl: failed }), { favorites: [], default: null });

  const broken = async () => ({ ok: true, json: async () => JSON.parse('{') });
  assert.deepEqual(await listModels({ fetchImpl: broken }), { favorites: [], default: null });
});

test('a handoff carries the model identity, with variant only when an effort is set', () => {
  assert.deepEqual(handoffModel(DEEPSEEK), {
    providerID: 'openrouter',
    id: 'deepseek/deepseek-v4.1-flash',
  });
  assert.deepEqual(handoffModel(DEEPSEEK, ' high '), {
    providerID: 'openrouter',
    id: 'deepseek/deepseek-v4.1-flash',
    variant: 'high',
  });
  assert.deepEqual(handoffModel(DEEPSEEK, '   '), {
    providerID: 'openrouter',
    id: 'deepseek/deepseek-v4.1-flash',
  });
  assert.equal(handoffModel(null), null);
  assert.equal(handoffModel({ providerID: 'openrouter' }), null);
});
