// Memory client through the CoSens SDK (cosens-sdk/web) at ${cfg.memoryBase}/memory, directly or through the RSI gateway
// (cfg.memoryViaGateway, memoryBase = the gateway's /api base). The SDK sends the OAuth access token with X-Auth-Type
// (and X-CoSens-Auth-Type): mcp_access_token. A PDF or Word file is stored in the file service (cfg.accountBase) first,
// then submitted as a Memory document. Graph stats are a direct-Memory /v1 route with no SDK function and no gateway
// route: called directly (Memory detects the OAuth access token from its claims, so no auth-type header is sent), and
// refused through the gateway without a call. Every call selects the demo VU.
import {MemoryError, documentUpload, getDocumentBatch, getMemoryItems, getMemoryJob, memoryIngest, memoryRecall} from 'cosens-sdk/web';
import {ServiceError, callSdk, callService, upstreamServiceError} from '../http.mjs';

const SERVICE = 'memory';
const VU_ID = /^vu_[0-9a-f]{32}$/;
const JOB_STATES = new Set(['pending', 'committed', 'failed']);
const ORG_SUBTYPES = ['organization', 'organisation', 'company', 'institution', 'org'];

function check(token, vuId) {
  if (typeof token !== 'string' || token === '') throw new ServiceError('auth', 401, 'not_authenticated', 'err.sign_in_first');
  if (typeof vuId !== 'string' || !VU_ID.test(vuId)) throw new ServiceError(SERVICE, 400, 'invalid_virtual_user_id', 'err.invalid_vu');
}


function invalidResponse() {
  return new ServiceError(SERVICE, 502, 'invalid_response', 'Memory invalid_response: the reply does not have the expected fields');
}

/** One SDK call with the visitor's token and the demo VU; its errors become memory ServiceErrors. */
function viaSdk(cfg, token, vuId, call) {
  check(token, vuId);
  return callSdk(SERVICE, () => call({baseUrl: `${cfg.memoryBase}/memory`, accessToken: token, virtualUserId: vuId}));
}

/**
 * POST /memory/ingest. Replaying the same requestKey with the same body returns the first receipt.
 * @returns {Promise<{source_id:string, revision:number, job_id:string, content_hash:string, state:string}>}
 */
export async function ingest(cfg, token, vuId, {content, requestKey, sourceId = requestKey, sourceKind = 'document'}) {
  if (typeof content !== 'string' || content === '') throw new TypeError('content is required');
  const receipt = await viaSdk(cfg, token, vuId, opts => memoryIngest({...opts, content, requestKey, sourceId, sourceKind, durable: true}));
  if (!receipt || typeof receipt.job_id !== 'string') throw invalidResponse();
  return receipt;
}

/** GET /memory/jobs/{jobId} -> {job_id, state:'pending'|'committed'|'failed'} */
export async function getJob(cfg, token, vuId, jobId) {
  if (typeof jobId !== 'string' || jobId === '') throw new TypeError('jobId is required');
  const body = await viaSdk(cfg, token, vuId, opts => getMemoryJob(jobId, opts));
  if (!body || !JOB_STATES.has(body.state)) throw invalidResponse();
  return {job_id: body.job_id ?? jobId, state: body.state};
}

/** POST /memory/recall -> {query, items:[{id, kind, text, score}], estimated_tokens} */
export async function recall(cfg, token, vuId, query, tokenBudget = 2000) {
  if (typeof query !== 'string' || query.trim() === '') throw new TypeError('query is required');
  const body = await viaSdk(cfg, token, vuId, opts => memoryRecall({...opts, query, tokenBudget}));
  if (!body || !Array.isArray(body.items)) throw invalidResponse();
  return {query: body.query ?? query, items: body.items, estimated_tokens: body.estimated_tokens ?? 0};
}

/** GET /memory/items?limit=N -> {sources, experiences, limit} (ingested sources only) */
export async function listItems(cfg, token, vuId, limit = 200) {
  const body = await viaSdk(cfg, token, vuId, opts => getMemoryItems({...opts, limit}));
  if (!body || !Array.isArray(body.sources)) throw invalidResponse();
  return body;
}

/**
 * POST /v1/graph/types {graph_type:'context'} -> {people, organizations, relations}, direct Memory only.
 * people = Entity subtype person; organizations = Entity subtypes organization|organisation|company|institution|org;
 * relations = edge types RELATION.
 */
export async function graphStats(cfg, token, vuId) {
  if (cfg.memoryViaGateway) throw new ServiceError(SERVICE, 501, 'not_available', 'graph stats are not available through the gateway');
  check(token, vuId);
  const body = await callService(SERVICE, `${cfg.memoryBase}/v1/graph/types`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${token}`, 'X-Virtual-User-Id': vuId, Accept: 'application/json', 'Content-Type': 'application/json'},
    body: JSON.stringify({graph_type: 'context'}),
  });
  const graph = body?.graph ?? {};
  const subtypes = new Map();
  for (const type of graph.nodes?.types ?? []) {
    if (type?.type !== 'Entity') continue;
    for (const sub of type.subtypes ?? []) subtypes.set(sub.type, Number(sub.count) || 0);
  }
  let relations = 0;
  for (const type of graph.edges?.types ?? []) if (type?.type === 'RELATION') relations += Number(type.count) || 0;
  const organizations = ORG_SUBTYPES.reduce((sum, name) => sum + (subtypes.get(name) ?? 0), 0);
  return {people: subtypes.get('person') ?? 0, organizations, relations};
}

/** A refused upload as the first file's own reason (MemoryError.details.rejected[].error {code, message}), if it has one. */
function rejection(err) {
  const reason = err instanceof MemoryError ? err.details?.rejected?.[0]?.error : null;
  return typeof reason?.code === 'string' && Number.isInteger(err.status)
    ? upstreamServiceError(SERVICE, err.status, reason.code, String(reason.message ?? ''))
    : err;
}

/**
 * Stores the bytes in the file service (POST ${accountBase}/api/v1/files), then submits the file as a Memory document
 * (POST /memory/document/upload, wait 0). The target graph is the VU's context graph because X-Virtual-User-Id is sent.
 * @returns {Promise<{batchId:string, fileId:string, file:Record<string, unknown>}>} file = the batch entry of this file
 *   ({file_id, document_id, status, stage, recall_ready, ...}) at acceptance
 */
export async function uploadDocument(cfg, token, vuId, {name, bytes, mime}) {
  if (typeof name !== 'string' || name === '') throw new TypeError('name is required');
  if (!(bytes instanceof Uint8Array)) throw new TypeError('bytes must be a Uint8Array');
  const file = new Blob([bytes], {type: mime || 'application/octet-stream'});
  const result = await viaSdk(cfg, token, vuId, opts =>
    documentUpload({...opts, file, filename: name, fileBaseUrl: cfg.accountBase, waitSeconds: 0}).catch(err => { throw rejection(err); }));
  const entry = Array.isArray(result?.files) ? result.files[0] : null;
  if (typeof result?.batch_id !== 'string' || !result.batch_id || typeof entry?.file_id !== 'string' || !entry.file_id) throw invalidResponse();
  return {batchId: result.batch_id, fileId: entry.file_id, file: entry};
}

/**
 * GET /memory/document/batches/{batchId} -> the entry of fileId in the batch's files
 * ({file_id, document_id, status, stage, recall_ready, source_status, ...}), or null when the batch does not list it.
 */
export async function documentStatus(cfg, token, vuId, batchId, fileId) {
  if (typeof batchId !== 'string' || batchId === '') throw new TypeError('batchId is required');
  const batch = await viaSdk(cfg, token, vuId, opts => getDocumentBatch(batchId, opts));
  if (!batch || !Array.isArray(batch.files)) throw invalidResponse();
  return batch.files.find(entry => entry?.file_id === fileId) ?? null;
}
