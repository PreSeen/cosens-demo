// RSI client: the CoSens SDK's web CloudClient (cosens-sdk/web) with the visitor's OAuth access token
// (X-Auth-Type: mcp_access_token); the gateway resolves X-Virtual-User-Id. The client selects its gateway by
// region, so cfg.rsiBase must be one of the CoSens gateways' /api/rsi addresses below.
import {CloudClient} from 'cosens-sdk/web';
import {ConfigError} from '../config.mjs';
import {ServiceError, callSdk} from '../http.mjs';

const SERVICE = 'rsi';
const VU_ID = /^vu_[0-9a-f]{32}$/;
const ROLES = new Set(['input', 'artifact', 'reference', 'feedback']);
/** DEMO_RSI_BASE -> the SDK region whose gateway serves it. */
const REGIONS = new Map([
  ['https://rsi.cosens.ai/api/rsi', 'US'],
  ['https://rsi-dev.cosens.ai/api/rsi', 'US-dev'],
]);

function client(cfg, token, vuId) {
  if (typeof token !== 'string' || token === '') throw new ServiceError('auth', 401, 'not_authenticated', 'err.sign_in_first');
  if (typeof vuId !== 'string' || !VU_ID.test(vuId)) throw new ServiceError(SERVICE, 400, 'invalid_virtual_user_id', 'err.invalid_vu');
  const region = REGIONS.get(cfg.rsiBase);
  if (!region) throw new ConfigError('config_invalid', `DEMO_RSI_BASE must be one of ${[...REGIONS.keys()].join(', ')}`);
  return new CloudClient({access_token: token, virtualUserId: vuId, region});
}

function invalidResponse() {
  return new ServiceError(SERVICE, 502, 'invalid_response', 'RSI invalid_response: the reply does not have the expected fields');
}

/**
 * POST /executions {idempotency_key, context, files}. Content is a string or bytes; the SDK sends bytes as UTF-8 text
 * when they decode, else as base64. recipe (RECIPE.md text, with recipe_id to refine that Recipe into a new version)
 * goes in as the file with role 'recipe'.
 * @param {{idempotencyKey:string, context:{name:string, content:string}, files:Array<{name:string, content:string|Uint8Array, role:string}>, recipe?:{name:string, content:string, recipe_id?:string}|null}} body
 */
export async function createExecution(cfg, token, vuId, {idempotencyKey, context, files = [], recipe = null}) {
  const rsi = client(cfg, token, vuId);
  if (typeof idempotencyKey !== 'string' || idempotencyKey === '' || idempotencyKey.length > 256) throw new TypeError('idempotencyKey must be 1-256 characters');
  files.forEach((file, index) => {
    if (!ROLES.has(file?.role)) throw new TypeError(`files[${index}]: unknown role ${file?.role}`);
  });
  const execution = await callSdk(SERVICE, () => rsi.execution_create({
    idempotency_key: idempotencyKey,
    evidence: {context, files},
    ...(recipe ? {recipe_reference: recipe} : {}),
  }));
  if (!execution || typeof execution.id !== 'string') throw invalidResponse();
  return execution;
}

/** GET /executions/{id} -> Execution {id, status, stage, progress_percent, recipe_id, test_results, error, ...} */
export async function getExecution(cfg, token, vuId, id) {
  const rsi = client(cfg, token, vuId);
  if (typeof id !== 'string' || id === '') throw new TypeError('execution id is required');
  const execution = await callSdk(SERVICE, () => rsi.execution_get(id));
  if (!execution || typeof execution.id !== 'string') throw invalidResponse();
  return execution;
}

/** GET /recipes?recipe_ids=a,b -> RecipeSummary[] ({recipe_id, name, active_version_id, latest_version_id, ...}; the SDK drops status). Empty ids -> []. */
export async function listRecipes(cfg, token, vuId, recipeIds) {
  if (!Array.isArray(recipeIds) || recipeIds.length === 0) return [];
  const rsi = client(cfg, token, vuId);
  return callSdk(SERVICE, () => rsi.recipe_list({recipe_ids: recipeIds}));
}

/** GET /recipes/{id}?version=active|latest|<version_id> -> Recipe {id, name, selected_version:{id, number, content:{name, description, instructions}}, ...} */
export async function getRecipe(cfg, token, vuId, recipeId, version = 'active') {
  const rsi = client(cfg, token, vuId);
  if (typeof recipeId !== 'string' || recipeId === '') throw new TypeError('recipeId is required');
  const recipe = await callSdk(SERVICE, () => rsi.recipe_get(recipeId, version));
  if (!recipe || typeof recipe.id !== 'string' || !recipe.selected_version?.content) throw invalidResponse();
  return recipe;
}

/** RECIPE.md exactly as the SDK store writes it: JSON-quoted name/description frontmatter, then instructions. */
export function recipeMarkdown({name, description, instructions}) {
  const frontmatter = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n`;
  const markdown = instructions ? `${frontmatter}\n${instructions}` : frontmatter;
  return markdown.endsWith('\n') ? markdown : `${markdown}\n`;
}
