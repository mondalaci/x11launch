'use strict';

// The models the picker can offer, read from the Studio.
//
// The list the reader curates by starring models lives in the Studio's own
// window — `localStorage`, not a file another process could open — so the
// Studio publishes it on the loopback endpoint it already runs for handoffs and
// attention (the same 45998). This module asks that endpoint and nothing more;
// the list is never cached here, so starring or unstarring a model in the
// Studio is enough for the next Tab to see it.
//
// The endpoint being down is the ordinary case for a launcher, not an error:
// the Studio is often not running. The picker then offers no models, and a
// handoff without a model tag leaves the Studio on its own default.
//
// A model is named by `providerID/id`, the identity both the Studio and
// opencode use, so a tag survives a provider being reordered in the picker.
// Each model also publishes its own effort levels (the Studio's "variants"):
// they are model-specific, so the picker offers the variants of the tagged
// model, or of the default model when none is tagged.

/** Where the Studio listens for handoffs, `/focus`, `/status` and `/models`. */
const DEFAULT_PORT = 45998;
const MAX_VARIANTS = 32;
const MAX_VARIANT_LENGTH = 80;

function studioPort(env = process.env) {
  const value = Number.parseInt((env.X11LAUNCH_STUDIO_PORT || '').trim(), 10);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : DEFAULT_PORT;
}

function modelsUrl(env = process.env) {
  return `http://127.0.0.1:${studioPort(env)}/models`;
}

/** A model's identity as one string: `providerID/id`, or '' when unnamed. */
function modelKey(model) {
  const providerID = model && typeof model.providerID === 'string' ? model.providerID.trim() : '';
  const id = model && typeof model.id === 'string' ? model.id.trim() : '';
  return providerID && id ? `${providerID}/${id}` : '';
}

/** The variant ids a published model offers, cleaned and deduplicated. */
function normalizeVariants(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const variants = [];
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    const id = value.trim().slice(0, MAX_VARIANT_LENGTH);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    variants.push(id);
    if (variants.length >= MAX_VARIANTS) break;
  }
  return variants;
}

/**
 * A published model reduced to what the picker draws.
 *
 * The endpoint is local, but it is still an interface between two programs:
 * anything malformed is dropped rather than trusted. `name` is the friendly
 * name the Studio's catalogue knows; the raw id stands in when it has none, and
 * the provider name likewise falls back to the provider id. `variants` are the
 * model's own effort levels; an older Studio that publishes none reads as an
 * empty list rather than failing the model.
 */
function normalizeModel(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const providerID = typeof entry.providerID === 'string' ? entry.providerID.trim() : '';
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!providerID || !id) return null;
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  const providerName = typeof entry.providerName === 'string' ? entry.providerName.trim() : '';
  return {
    providerID,
    id,
    name: name || id,
    providerName: providerName || providerID,
    variants: normalizeVariants(entry.variants),
  };
}

/** The studio's `/models` payload, with unusable rows and repeats left out. */
function normalizeModels(payload) {
  const favorites = Array.isArray(payload?.favorites) ? payload.favorites : [];
  const seen = new Set();
  const models = [];
  for (const entry of favorites) {
    const model = normalizeModel(entry);
    if (!model) continue;
    const key = modelKey(model);
    if (seen.has(key)) continue;
    seen.add(key);
    models.push(model);
  }
  return { favorites: models, default: normalizeModel(payload?.default) };
}

const EMPTY = () => ({ favorites: [], default: null });

/**
 * The starred models the Studio publishes, or an empty list when it cannot be
 * asked. A short timeout: the picker opens on a keypress and must not wait on a
 * Studio that is not there.
 */
async function listModels({
  fetchImpl = globalThis.fetch,
  env = process.env,
  timeoutMs = 1500,
} = {}) {
  if (typeof fetchImpl !== 'function') return EMPTY();
  try {
    const response = await fetchImpl(modelsUrl(env), {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    });
    if (!response?.ok) return EMPTY();
    return normalizeModels(await response.json());
  } catch {
    return EMPTY();
  }
}

/**
 * What a handoff carries for a model and effort tag: the identity, not the
 * label, with `variant` present only when an effort was chosen.
 */
function handoffModel(model, variant = '') {
  const normalized = normalizeModel(model);
  if (!normalized) return null;
  const effort = typeof variant === 'string' ? variant.trim().slice(0, MAX_VARIANT_LENGTH) : '';
  return effort
    ? { providerID: normalized.providerID, id: normalized.id, variant: effort }
    : { providerID: normalized.providerID, id: normalized.id };
}

module.exports = {
  DEFAULT_PORT,
  handoffModel,
  listModels,
  modelKey,
  modelsUrl,
  normalizeModels,
  normalizeVariants,
  studioPort,
};
