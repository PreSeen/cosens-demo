import {test, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {testConfig, installFetch} from './helpers/fake-services.mjs';
import {ingest, getJob, recall, listItems, graphStats, uploadDocument, documentStatus} from '../server/demo/services/memory.mjs';
import {ServiceError} from '../server/demo/http.mjs';

const VU = 'vu_0123456789abcdef0123456789abcdef';
const serviceError = (service, status, code) => (err) => {
  assert.ok(err instanceof ServiceError, `expected ServiceError, got ${err}`);
  assert.equal(err.service, service);
  assert.equal(err.status, status);
  if (code) assert.equal(err.code, code);
  return true;
};
// The direct-Memory /v1 routes send no auth-type header; the SDK routes name the OAuth access token.
const assertMemoryHeaders = (call, json) => {
  assert.equal(call.headers.get('authorization'), 'Bearer oauth-token');
  assert.equal(call.headers.get('x-virtual-user-id'), VU);
  assert.equal(call.headers.get('x-auth-type'), null);
  assert.equal(call.headers.get('x-cosens-auth-type'), null);
  if (json) assert.equal(call.headers.get('content-type'), 'application/json');
};
const assertSdkHeaders = (call, json) => {
  assert.equal(call.headers.get('authorization'), 'Bearer oauth-token');
  assert.equal(call.headers.get('x-virtual-user-id'), VU);
  assert.equal(call.headers.get('x-auth-type'), 'mcp_access_token');
  assert.equal(call.headers.get('x-cosens-auth-type'), 'mcp_access_token');
  assert.equal(call.headers.get('user-agent'), 'cosens-typescript/web');
  if (json) assert.equal(call.headers.get('content-type'), 'application/json');
};

let mock = null;
afterEach(() => { mock?.restore(); mock = null; });

test('ingest posts the SDK body with durable document source and returns the receipt', async () => {
  const cfg = testConfig();
  const receipt = {source_id: 'demo-abc', revision: 1, job_id: 'job-1', content_hash: 'h', state: 'pending'};
  mock = installFetch([{method: 'POST', url: 'https://memory.test/memory/ingest', reply: () => receipt}]);
  const out = await ingest(cfg, 'oauth-token', VU, {content: '资料：微信联系人\n\n# 联系人', requestKey: 'demo-abc'});
  assert.deepEqual(out, receipt);
  const call = mock.calls[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'https://memory.test/memory/ingest');
  assertSdkHeaders(call, true);
  assert.deepEqual(JSON.parse(call.body), {content: '资料：微信联系人\n\n# 联系人', request_key: 'demo-abc', source_id: 'demo-abc', source_kind: 'document', durable: true});
});

test('ingest sends an explicit sourceId and sourceKind when given', async () => {
  const cfg = testConfig();
  mock = installFetch([{method: 'POST', url: 'https://memory.test/memory/ingest', reply: () => ({job_id: 'j', state: 'pending'})}]);
  await ingest(cfg, 'oauth-token', VU, {content: 'x', requestKey: 'k1', sourceId: 's1', sourceKind: 'message'});
  assert.deepEqual(JSON.parse(mock.calls[0].body), {content: 'x', request_key: 'k1', source_id: 's1', source_kind: 'message', durable: true});
});

test('ingest maps 409 idempotency conflicts and refuses bad input before calling', async () => {
  const cfg = testConfig();
  mock = installFetch([{method: 'POST', url: 'https://memory.test/memory/ingest', reply: () => Response.json({detail: 'idempotency key reused with different request'}, {status: 409})}]);
  await assert.rejects(ingest(cfg, 'oauth-token', VU, {content: 'x', requestKey: 'k'}), serviceError('memory', 409));
  const before = mock.calls.length;
  await assert.rejects(ingest(cfg, 'oauth-token', VU, {content: '', requestKey: 'k'}), TypeError);
  await assert.rejects(ingest(cfg, 'oauth-token', VU, {content: 'x', requestKey: 'k'.repeat(257)}), TypeError);
  await assert.rejects(ingest(cfg, 'oauth-token', 'vu_bad', {content: 'x', requestKey: 'k'}), serviceError('memory', 400, 'invalid_virtual_user_id'));
  await assert.rejects(ingest(cfg, '', VU, {content: 'x', requestKey: 'k'}), serviceError('auth', 401, 'not_authenticated'));
  assert.equal(mock.calls.length, before);
});

test('getJob reads state (not status) from the job route', async () => {
  const cfg = testConfig();
  mock = installFetch([{method: 'GET', url: 'https://memory.test/memory/jobs/d5e793b7-dbe0', reply: () => ({job_id: 'd5e793b7-dbe0', state: 'committed'})}]);
  assert.deepEqual(await getJob(cfg, 'oauth-token', VU, 'd5e793b7-dbe0'), {job_id: 'd5e793b7-dbe0', state: 'committed'});
  assert.equal(mock.calls[0].url, 'https://memory.test/memory/jobs/d5e793b7-dbe0');
  assertSdkHeaders(mock.calls[0], false);
  assert.equal(mock.calls[0].body, null);
});

test('getJob rejects an unknown state and maps 404', async () => {
  const cfg = testConfig();
  let reply = {job_id: 'j', status: 'committed'};
  mock = installFetch([{method: 'GET', url: /\/memory\/jobs\//, reply: () => reply}]);
  await assert.rejects(getJob(cfg, 'oauth-token', VU, 'j'), serviceError('memory', 502, 'invalid_response'));
  reply = Response.json({detail: 'resource unavailable'}, {status: 404});
  await assert.rejects(getJob(cfg, 'oauth-token', VU, 'j'), serviceError('memory', 404));
});

test('recall posts query and token_budget (default 2000) and returns items', async () => {
  const cfg = testConfig();
  const items = [{id: 'e1', kind: 'episode', text: '资料：2026-03-14 腾讯会议纪要 储能材料行业交流\n\n# 纪要', score: 0.83}];
  mock = installFetch([{method: 'POST', url: 'https://memory.test/memory/recall', reply: () => ({query: '谁是专家？', items, estimated_tokens: 1123})}]);
  const out = await recall(cfg, 'oauth-token', VU, '谁是专家？');
  assert.deepEqual(out, {query: '谁是专家？', items, estimated_tokens: 1123});
  assertSdkHeaders(mock.calls[0], true);
  assert.deepEqual(JSON.parse(mock.calls[0].body), {query: '谁是专家？', token_budget: 2000});
  await recall(cfg, 'oauth-token', VU, 'q', 800);
  assert.deepEqual(JSON.parse(mock.calls[1].body), {query: 'q', token_budget: 800});
});

test('recall maps VU errors from the AppError envelope', async () => {
  const cfg = testConfig();
  mock = installFetch([{method: 'POST', url: 'https://memory.test/memory/recall', reply: () => Response.json({ok: false, error: {code: 'VIRTUAL_USER_NOT_FOUND', message: 'Virtual User was not found', details: null}}, {status: 404})}]);
  await assert.rejects(recall(cfg, 'oauth-token', VU, 'q'), serviceError('memory', 404, 'VIRTUAL_USER_NOT_FOUND'));
});

test('listItems sends the limit query parameter', async () => {
  const cfg = testConfig();
  const body = {sources: [{source_id: 'demo-1', revision: 1, content_hash: 'h', recorded_at: '2026-11-20T18:42:28+00:00', text: 't', truncated: false}], experiences: [], limit: 200};
  mock = installFetch([{method: 'GET', url: 'https://memory.test/memory/items', reply: () => body}]);
  assert.deepEqual(await listItems(cfg, 'oauth-token', VU), body);
  assert.equal(mock.calls[0].url, 'https://memory.test/memory/items?limit=200');
  await listItems(cfg, 'oauth-token', VU, 5);
  assert.equal(mock.calls[1].url, 'https://memory.test/memory/items?limit=5');
});

test('graphStats counts Entity person, organisation-like subtypes and RELATION edges', async () => {
  const cfg = testConfig();
  const graph = {ok: true, user_id: VU, graph_id: `context-${VU}`, graph: {
    nodes: {total: 225, types: [
      {type: 'Entity', count: 199, subtypes: [{type: 'person', count: 78}, {type: 'organization', count: 52}, {type: 'company', count: 3}, {type: 'institution', count: 2}, {type: 'project', count: 15}]},
      {type: 'Episode', count: 24, subtypes: [{type: 'person', count: 999}]},
      {type: 'Community', count: 2, subtypes: []},
    ]},
    edges: {total: 793, types: [{type: 'RELATION', count: 326}, {type: 'SUPPORTS', count: 310}, {type: 'COMMUNITY_MEMBER', count: 98}]},
    values: {total: 429, types: [{type: 'RELATION', count: 429}]},
  }};
  mock = installFetch([{method: 'POST', url: 'https://memory.test/v1/graph/types', reply: () => graph}]);
  assert.deepEqual(await graphStats(cfg, 'oauth-token', VU), {people: 78, organizations: 57, relations: 326});
  assertMemoryHeaders(mock.calls[0], true);
  assert.deepEqual(JSON.parse(mock.calls[0].body), {graph_type: 'context'});
});

test('graphStats returns zeros for an empty graph', async () => {
  const cfg = testConfig();
  mock = installFetch([{method: 'POST', url: 'https://memory.test/v1/graph/types', reply: () => ({ok: true, graph: {nodes: {total: 0, types: []}, edges: {total: 0, types: []}}})}]);
  assert.deepEqual(await graphStats(cfg, 'oauth-token', VU), {people: 0, organizations: 0, relations: 0});
});

const BATCH_FILE = {position: 0, file_id: 'file_1', document_id: 'doc_1', status: 'uploaded', stage: 'uploaded', recall_ready: false};
const uploadRoutes = (memoryBase, memoryReply = () => ({ok: true, batch_id: 'batch_1', files_total: 1, files: [BATCH_FILE], rejected: []})) => [
  {method: 'POST', url: 'https://account.test/api/v1/files', reply: () => Response.json({data: {file_id: 'file_1'}}, {status: 201})},
  {method: 'POST', url: `${memoryBase}/memory/document/upload`, reply: memoryReply},
];
const PDF = {name: '尽调笔记.pdf', bytes: new TextEncoder().encode('%PDF-1.4 test'), mime: 'application/pdf'};

test('uploadDocument stores the bytes in the file service, then submits the file id with no wait', async () => {
  const cfg = testConfig();
  mock = installFetch(uploadRoutes('https://memory.test'));
  assert.deepEqual(await uploadDocument(cfg, 'oauth-token', VU, PDF), {batchId: 'batch_1', fileId: 'file_1', file: BATCH_FILE});
  const [store, submit] = mock.calls;
  assert.equal(store.url, 'https://account.test/api/v1/files');
  assertSdkHeaders(store, false);
  assert.match(store.headers.get('content-type'), /^multipart\/form-data; boundary=/);
  assert.match(store.body, /Content-Disposition: form-data; name="file"; filename="尽调笔记\.pdf"/);
  assert.match(store.body, /Content-Type: application\/pdf/);
  assert.match(store.body, /%PDF-1\.4 test/);
  assert.doesNotMatch(store.body, /name="(graph_id|user_id)"/);
  assert.equal(submit.url, 'https://memory.test/memory/document/upload');
  assertSdkHeaders(submit, true);
  assert.deepEqual(JSON.parse(submit.body), {file_ids: ['file_1'], wait_seconds: 0});
});

test('uploadDocument rejects a reply without batch_id or file entry', async () => {
  const cfg = testConfig();
  let reply = {ok: true, files: [BATCH_FILE]};
  mock = installFetch(uploadRoutes('https://memory.test', () => reply));
  await assert.rejects(uploadDocument(cfg, 'oauth-token', VU, PDF), serviceError('memory', 502, 'invalid_response'));
  reply = {ok: true, batch_id: 'batch_1', files: [], rejected: []};
  await assert.rejects(uploadDocument(cfg, 'oauth-token', VU, PDF), serviceError('memory', 502, 'invalid_response'));
});

test('a refused document upload reports the file\'s own reason; a file service refusal keeps its status', async () => {
  const cfg = testConfig();
  mock = installFetch(uploadRoutes('https://memory.test', () => Response.json({ok: false, error: {code: 'DOCUMENT_UPLOAD_REJECTED',
    message: 'Every file of the upload is rejected', details: {rejected: [{position: 0, file_id: 'file_1', source_status: 'rejected',
      error: {code: 'UPLOAD_TOO_LARGE', message: 'The file exceeds the document size limit', retryable: false}}]}}}, {status: 422})));
  await assert.rejects(uploadDocument(cfg, 'oauth-token', VU, PDF), err => serviceError('memory', 422, 'UPLOAD_TOO_LARGE')(err)
    && /The file exceeds the document size limit/.test(err.message));
  mock.restore();
  mock = installFetch([{method: 'POST', url: 'https://account.test/api/v1/files', reply: () => Response.json({error: {code: 'FILE_TOO_LARGE', message: 'too large'}}, {status: 413})}]);
  await assert.rejects(uploadDocument(cfg, 'oauth-token', VU, PDF), serviceError('memory', 413, 'FILE_TOO_LARGE'));
  assert.equal(mock.calls.length, 1);
});

test('documentStatus reads the upload batch and returns the entry of the file', async () => {
  const cfg = testConfig();
  const done = {...BATCH_FILE, status: 'completed', stage: 'completed', recall_ready: true, source_status: 'available'};
  mock = installFetch([{method: 'GET', url: 'https://memory.test/memory/document/batches/batch_1',
    reply: () => ({ok: true, batch_id: 'batch_1', status: 'completed', files_total: 1, files: [done]})}]);
  assert.deepEqual(await documentStatus(cfg, 'oauth-token', VU, 'batch_1', 'file_1'), done);
  assertSdkHeaders(mock.calls[0], false);
  assert.equal(await documentStatus(cfg, 'oauth-token', VU, 'batch_1', 'file_other'), null);
});

test('documentStatus maps a missing batch to 404 and refuses a batch without files', async () => {
  const cfg = testConfig();
  let reply = Response.json({ok: false, error: {code: 'DOCUMENT_UPLOAD_BATCH_NOT_FOUND', message: 'Upload batch not found'}}, {status: 404});
  mock = installFetch([{method: 'GET', url: /\/memory\/document\/batches\//, reply: () => reply}]);
  await assert.rejects(documentStatus(cfg, 'oauth-token', VU, 'batch_1', 'file_1'), serviceError('memory', 404, 'DOCUMENT_UPLOAD_BATCH_NOT_FOUND'));
  reply = {ok: true, batch_id: 'batch_1', status: 'running'};
  await assert.rejects(documentStatus(cfg, 'oauth-token', VU, 'batch_1', 'file_1'), serviceError('memory', 502, 'invalid_response'));
});

test('plain-text 5xx from Memory maps to a memory ServiceError', async () => {
  const cfg = testConfig();
  mock = installFetch([{method: 'POST', url: 'https://memory.test/memory/recall', reply: () => new Response('Bad Gateway', {status: 502})}]);
  await assert.rejects(recall(cfg, 'oauth-token', VU, 'q'), serviceError('memory', 502, 'http_502'));
});

test('a network failure is a memory transport error and a timeout a memory timeout', async () => {
  const cfg = testConfig();
  mock = installFetch([]);
  await assert.rejects(recall(cfg, 'oauth-token', VU, 'q'), serviceError('memory', 0, 'upstream_unavailable'));
  mock.restore();
  mock = installFetch([{method: 'POST', url: 'https://memory.test/memory/recall', reply: () => { throw new DOMException('The operation timed out.', 'TimeoutError'); }}]);
  await assert.rejects(recall(cfg, 'oauth-token', VU, 'q'), serviceError('memory', 0, 'upstream_timeout'));
});

test('a 2xx reply that is not JSON is a memory invalid_response', async () => {
  const cfg = testConfig();
  mock = installFetch([{method: 'POST', url: 'https://memory.test/memory/recall', reply: () => new Response('<html>', {status: 200})}]);
  await assert.rejects(recall(cfg, 'oauth-token', VU, 'q'), serviceError('memory', 502, 'invalid_response'));
});

test('through the gateway, the four forwarded Memory routes use the gateway base and X-Auth-Type: mcp_access_token', async () => {
  const cfg = testConfig({memoryBase: 'https://rsi.test/api', memoryViaGateway: true, oauthResource: 'https://rsi.test/mcp'});
  mock = installFetch([
    {method: 'POST', url: 'https://rsi.test/api/memory/ingest', reply: () => ({job_id: 'j1', state: 'pending'})},
    {method: 'GET', url: 'https://rsi.test/api/memory/jobs/j1', reply: () => ({job_id: 'j1', state: 'committed'})},
    {method: 'POST', url: 'https://rsi.test/api/memory/recall', reply: () => ({items: []})},
    {method: 'GET', url: 'https://rsi.test/api/memory/items', reply: () => ({sources: []})},
  ]);
  await ingest(cfg, 'oauth-token', VU, {content: 'x', requestKey: 'k'});
  await getJob(cfg, 'oauth-token', VU, 'j1');
  await recall(cfg, 'oauth-token', VU, '赵一凡');
  await listItems(cfg, 'oauth-token', VU, 5);
  assert.equal(mock.calls.length, 4);
  for (const call of mock.calls) {
    assert.equal(call.headers.get('authorization'), 'Bearer oauth-token');
    assert.equal(call.headers.get('x-auth-type'), 'mcp_access_token');
    assert.equal(call.headers.get('x-virtual-user-id'), VU);
  }
});

test('through the gateway, documents go to the file service and the gateway; graph stats are refused without a call', async () => {
  const cfg = testConfig({memoryBase: 'https://rsi.test/api', memoryViaGateway: true, oauthResource: 'https://rsi.test/mcp'});
  mock = installFetch([...uploadRoutes('https://rsi.test/api'),
    {method: 'GET', url: 'https://rsi.test/api/memory/document/batches/batch_1', reply: () => ({batch_id: 'batch_1', status: 'running', files_total: 1, files: [BATCH_FILE]})}]);
  await assert.rejects(graphStats(cfg, 'oauth-token', VU), serviceError('memory', 501, 'not_available'));
  assert.equal(mock.calls.length, 0);
  assert.equal((await uploadDocument(cfg, 'oauth-token', VU, PDF)).batchId, 'batch_1');
  assert.deepEqual(await documentStatus(cfg, 'oauth-token', VU, 'batch_1', 'file_1'), BATCH_FILE);
  assert.deepEqual(mock.calls.map(call => call.url), ['https://account.test/api/v1/files', 'https://rsi.test/api/memory/document/upload',
    'https://rsi.test/api/memory/document/batches/batch_1']);
  for (const call of mock.calls) assertSdkHeaders(call, false);
});
