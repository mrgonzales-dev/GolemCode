const FIRST_PARTY_PROVIDERS = new Set([
  'anthropic',
  'deepseek',
  'gemini',
  'meta',
  'minimax',
  'mistral',
  'moonshot',
  'openai',
  'xai',
  'zai',
]);

const UNPRICEABLE_MODELS = new Set(['<synthetic>', 'synthetic', 'opus', 'sonnet', 'haiku', 'fable']);

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readTokenRates(entry) {
  const input = finiteNumber(entry.input_cost_per_token);
  const output = finiteNumber(entry.output_cost_per_token);
  if (input === null || output === null) return null;
  return {
    inputCostPerToken: input,
    outputCostPerToken: output,
    cacheReadCostPerToken: finiteNumber(entry.cache_read_input_token_cost) ?? null,
    cacheCreationCostPerToken: finiteNumber(entry.cache_creation_input_token_cost) ?? input,
  };
}

// Alias merging compares effective cache read prices so an omitted rate matches an explicit input-rate entry while keeping savings unknown.
function mergeTokenRates(a, b) {
  if (
    a.inputCostPerToken !== b.inputCostPerToken ||
    a.outputCostPerToken !== b.outputCostPerToken ||
    (a.cacheReadCostPerToken ?? a.inputCostPerToken) !== (b.cacheReadCostPerToken ?? b.inputCostPerToken) ||
    a.cacheCreationCostPerToken !== b.cacheCreationCostPerToken
  ) {
    return null;
  }
  return {
    inputCostPerToken: a.inputCostPerToken,
    outputCostPerToken: a.outputCostPerToken,
    cacheReadCostPerToken:
      a.cacheReadCostPerToken === null || b.cacheReadCostPerToken === null ? null : a.cacheReadCostPerToken,
    cacheCreationCostPerToken: a.cacheCreationCostPerToken,
  };
}

function normalizeRateKey(model) {
  return model.trim().toLowerCase();
}

function bareModelName(key) {
  const slash = key.lastIndexOf('/');
  return slash === -1 ? key : key.slice(slash + 1);
}

// Only Bedrock's base ID gives a bare alias; its regional (us., eu.) and GovCloud IDs carry markups.
function bedrockBaseModelName(key) {
  return key.startsWith('anthropic.') ? key.slice('anthropic.'.length) : key;
}

function stripVariantSuffix(key) {
  const bracket = key.indexOf('[');
  return bracket === -1 ? key : key.slice(0, bracket);
}

function addBareNames(table) {
  const aliasCandidates = new Map();
  for (const [key, rate] of table) {
    const slash = key.indexOf('/');
    const alias = slash === -1 ? bedrockBaseModelName(key) : bareModelName(key);
    if (alias.length === 0 || alias === key || table.has(alias)) continue;
    const firstParty = slash !== -1 && FIRST_PARTY_PROVIDERS.has(key.slice(0, slash));
    const held = aliasCandidates.get(alias);
    if (held === undefined || (firstParty && !held.firstParty)) {
      aliasCandidates.set(alias, { rate, firstParty });
    } else if (held.rate !== null && firstParty === held.firstParty) {
      aliasCandidates.set(alias, { rate: mergeTokenRates(held.rate, rate), firstParty });
    }
  }
  for (const [alias, { rate }] of aliasCandidates) {
    if (rate !== null) table.set(alias, rate);
  }
}

export function parseRateTable(document) {
  const table = new Map();
  if (typeof document !== 'object' || document === null) return table;
  const aliasTargets = new Map();
  for (const [name, raw] of Object.entries(document)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const key = normalizeRateKey(name);
    if (key.length === 0) continue;
    const standard = readTokenRates(raw);
    if (standard === null) {
      if (typeof raw.alias_of === 'string') aliasTargets.set(key, normalizeRateKey(raw.alias_of));
      continue;
    }
    table.set(key, standard);
  }
  addBareNames(table);

  const aliases = new Map();
  for (const [key, target] of aliasTargets) {
    if (table.has(key)) continue;
    let next = target;
    for (let hops = 0; next !== undefined && hops <= aliasTargets.size; hops += 1) {
      const rate = table.get(next);
      if (rate !== undefined) {
        aliases.set(key, rate);
        break;
      }
      next = aliasTargets.get(next);
    }
  }
  for (const [key, rate] of aliases) table.set(key, rate);
  addBareNames(table);
  return table;
}

export function lookupRate(table, model) {
  if (typeof model !== 'string') return null;
  const key = stripVariantSuffix(normalizeRateKey(model));
  const bareName = bareModelName(key);
  if (bareName.length === 0 || UNPRICEABLE_MODELS.has(bareName)) return null;
  return table.get(key) ?? null;
}

function tokenCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function priceUsageRecord(table, record) {
  const totals = record?.totals ?? {};
  const uncached = tokenCount(totals.uncachedInputTokens);
  const cached = tokenCount(totals.cachedInputTokens);
  const cacheCreation = tokenCount(totals.cacheCreationTokens);
  const output = tokenCount(totals.outputTokens);
  const reported =
    typeof record?.reportedCostUsd === 'number' &&
    Number.isFinite(record.reportedCostUsd) &&
    record.reportedCostUsd >= 0
      ? record.reportedCostUsd
      : null;
  const rate =
    (record?.rateModel !== undefined ? lookupRate(table, record.rateModel) : null) ?? lookupRate(table, record?.model);
  if (rate === null) {
    return reported === null
      ? { costUsd: 0, costSource: 'unpriced', cacheSavingsUsd: null }
      : { costUsd: reported, costSource: 'providerReported', cacheSavingsUsd: null };
  }
  const listCost =
    uncached * rate.inputCostPerToken +
    cached * (rate.cacheReadCostPerToken ?? rate.inputCostPerToken) +
    cacheCreation * rate.cacheCreationCostPerToken +
    output * rate.outputCostPerToken;
  const cacheSavingsUsd =
    rate.cacheReadCostPerToken === null ? null : cached * (rate.inputCostPerToken - rate.cacheReadCostPerToken);
  if (reported !== null && listCost <= 0) {
    return { costUsd: reported, costSource: 'providerReported', cacheSavingsUsd };
  }
  return {
    costUsd: reported ?? listCost,
    costSource: reported === null ? 'modelPriced' : 'providerReported',
    cacheSavingsUsd,
  };
}
