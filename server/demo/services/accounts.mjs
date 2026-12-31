// Account service client: Virtual User create/list/get with the visitor's OAuth access token, through the CoSens SDK
// (cosens-sdk/web), which unwraps the {requestId, timestamp, data, error} envelope.
import {createVirtualUser as sdkCreate, getVirtualUser as sdkGet, listVirtualUsers as sdkList} from 'cosens-sdk/web';
import {ServiceError, callSdk} from '../http.mjs';

const SERVICE = 'account';

/** @typedef {{vuId:string, name:string, ownerAccountId:string|null, role:string|null, createdAt:string|null, updatedAt:string|null}} VirtualUser */

function options(cfg, token) {
  if (typeof token !== 'string' || token === '') throw new ServiceError('auth', 401, 'not_authenticated', 'err.sign_in_first');
  return {accessToken: token, baseUrl: cfg.accountBase};
}

/** The SDK has checked that vuId is a string; an empty one is refused here. @returns {VirtualUser} */
function toVirtualUser(raw) {
  if (raw.vuId === '') throw new ServiceError(SERVICE, 502, 'invalid_response', 'Account service invalid_response: the reply does not have the expected fields');
  return {
    vuId: raw.vuId,
    name: typeof raw.name === 'string' ? raw.name : '',
    ownerAccountId: raw.ownerAccountId ?? null,
    role: raw.role ?? null,
    createdAt: raw.createdAt ?? null,
    updatedAt: raw.updatedAt ?? null,
  };
}

/** POST /api/v1/virtual-users {name} -> VirtualUser (the caller becomes the owner; the SDK trims the name and checks 1-160 characters). */
export async function createVirtualUser(cfg, token, name) {
  const opts = options(cfg, token);
  return toVirtualUser(await callSdk(SERVICE, () => sdkCreate({...opts, name})));
}

/** GET /api/v1/virtual-users -> VirtualUser[] (owned and shared, no pagination). */
export async function listVirtualUsers(cfg, token) {
  const opts = options(cfg, token);
  return (await callSdk(SERVICE, () => sdkList(opts))).map(toVirtualUser);
}

/** GET /api/v1/virtual-users/{vuId} -> VirtualUser (members are dropped). */
export async function getVirtualUser(cfg, token, vuId) {
  const opts = options(cfg, token);
  return toVirtualUser(await callSdk(SERVICE, () => sdkGet(vuId, opts)));
}
