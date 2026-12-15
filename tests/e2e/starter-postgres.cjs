// Run against a migrated, idle, disposable database after building the backend.
// No counter resets. Account scopes are unique and the global cap is relative to prior runs.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const url = new URL(process.env.TEST_DATABASE_URL || '');
assert(['postgres:', 'postgresql:'].includes(url.protocol) &&
  ['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/devflow_test' && !url.search);
require('../../backend/node_modules/dotenv').config = () => ({});
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: url.href, AI_PROVIDER: 'gemini',
  GEMINI_API_KEY: randomUUID(), JWT_SECRET: randomUUID() + randomUUID(),
});
delete process.env.AI_STARTER_ALLOWANCE_PER_USER;
delete process.env.AI_GLOBAL_STARTER_CAP;
global.fetch = () => { throw Error('External requests disabled'); };
const { env } = require('../../backend/dist/config/env');
const { prisma } = require('../../backend/dist/config/database');
const { aiChatService: chat } = require('../../backend/dist/modules/ai/aiChat.service');
const { GeminiProvider } = require('../../backend/dist/modules/ai/providers/gemini.provider');
const { sessionGeminiKeyStore } = require('../../backend/dist/modules/ai/sessionKey.store');
const original = GeminiProvider.prototype.generateChatReply;
let calls = 0;
let onDispatch;
GeminiProvider.prototype.generateChatReply = function (input) {
  // Keep the actual provider's cancellation and timeout handling. Replace the SDK boundary.
  this.client = { models: { generateContent: async () => {
    calls++;
    if (onDispatch) return onDispatch();
    return {text:'Local fixture'};
  }}};
  return original.call(this, {...input, options:{...input.options, timeoutMs:80}});
};
const count = async scope => (await prisma.aiUsageCounter.findUnique({where:{scope}}))?.usedCount || 0;
const user = () => ({id:randomUUID(),role:'FREELANCER'});
const turn = {messages:[{role:'user',content:'Local check'}]};
async function run() {
  const base = await count('global');
  const a = user(), b = user(), c = user();
  assert.equal(env.AI_STARTER_ALLOWANCE_PER_USER, 0);
  assert.equal(env.AI_GLOBAL_STARTER_CAP, 0);
  for (const [perUser, global] of [[0,0], [2,0], [0,base+5]]) {
    env.AI_STARTER_ALLOWANCE_PER_USER = perUser;
    env.AI_GLOBAL_STARTER_CAP = global;
    await assert.rejects(chat.sendMessage(a,turn), e => e.code === 'AI_STARTER_DISABLED');
    const status = await chat.getStatus(a.id);
    assert.equal(status.activeKeySource,'none');
    assert.equal(status.byokAllowed,true);
    assert.equal(status.starterAllowance.enabled,false);
    assert.equal(calls,0);
    assert.equal(await count('global'),base);
  }
  console.log('PASS configured key, both caps off and each partial configuration, zero dispatches');
  env.AI_STARTER_ALLOWANCE_PER_USER = 2;
  env.AI_GLOBAL_STARTER_CAP = base + 5;
  async function race(users, expected, code) {
    const results = await Promise.allSettled(users.map(u => chat.sendMessage(u, turn)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, expected);
    for (const r of results) if (r.status === 'rejected') assert.equal(r.reason.code,code);
  }
  await race(Array(8).fill(a),2,'AI_STARTER_EXHAUSTED');
  assert.equal(await count('user:'+a.id),2);
  assert.equal(await count('global'),base+2);
  await race([b,c,user(),user(),user(),user(),user(),user()],3,'AI_GLOBAL_CAP_EXCEEDED');
  assert.equal(await count('global'),base+5);
  assert.equal(calls,5);
  console.log('PASS per-user 2/8, global 3/8, global rollback and exactly 5 simulated dispatches');
  const problems = [];
  const {sessionId} = sessionGeminiKeyStore.set(a.id,randomUUID());
  const stale = await chat.sendMessage(a,{...turn,keySource:'server'},sessionId).catch(e=>e);
  if (stale.keySource === 'session' || calls !== 5) problems.push('silent personal key switch');
  const explicit = await chat.sendMessage(a,{...turn,keySource:'session'},sessionId);
  assert.equal(explicit.keySource,'session');
  assert.equal(await count('user:'+a.id),2);
  assert.equal(await count('global'),base+5);
  env.AI_GLOBAL_STARTER_CAP = base + 12;
  for (const mode of ['preflight','cancel','timeout','rejected','unknown']) {
    const actor = user();
    const abort = new AbortController();
    const before = await count('global');
    const priorCalls = calls;
    if (mode === 'preflight') abort.abort();
    onDispatch = async () => {
      if (mode === 'cancel') queueMicrotask(()=>abort.abort());
      if (mode === 'rejected') throw Object.assign(Error('rate limit'),{status:429});
      if (mode === 'unknown') throw Error('connection lost');
      return new Promise(resolve => setTimeout(()=>resolve({text:'Late fixture'}),160));
    };
    const err = await chat.sendMessage(actor,turn,undefined,abort.signal).catch(e=>e);
    const expected = {preflight:'AI_REQUEST_ABORTED',cancel:'AI_REQUEST_ABORTED',timeout:'AI_TIMEOUT',
      rejected:'AI_RATE_LIMITED',unknown:'AI_PROVIDER_ERROR'};
    assert.equal(err.code,expected[mode]);
    assert.equal(calls-priorCalls,mode === 'preflight' ? 0 : 1);
    const charged = ['cancel','timeout','unknown'].includes(mode) ? 1 : 0;
    const used = await count('user:'+actor.id);
    const globalDelta = (await count('global'))-before;
    console.log(mode,'user/global',used,globalDelta);
    if (used !== charged || globalDelta !== charged) problems.push(mode);
  }
  assert.deepEqual(problems,[]);
  console.log('PASS consent, cancellation, timeout and rejection accounting');
  // A non-chat feature uses the same account and global limits as chat.
  const { aiOrchestrator } = require('../../backend/dist/modules/ai/ai.orchestrator');
  const actor = user();
  let structuredCalls = 0;
  aiOrchestrator.primaryProvider.client = {models:{generateContent: async () => {
    structuredCalls++;
    return {text:JSON.stringify({improvedDescription:'Local',recommendedExperienceLevel:'Any'})};
  }}};
  const refine = () => aiOrchestrator.refineOpportunityScope(actor.id,{title:'Local',description:'Fixture'});
  env.AI_GLOBAL_STARTER_CAP = 0;
  await assert.rejects(refine(), e => e.code === 'AI_STARTER_DISABLED');
  assert.equal(structuredCalls,0);
  env.AI_GLOBAL_STARTER_CAP = base + 12;
  env.AI_STARTER_ALLOWANCE_PER_USER = 1;
  const before = await count('global');
  await refine();
  await assert.rejects(chat.sendMessage(actor,turn), e => e.code === 'AI_STARTER_EXHAUSTED');
  await assert.rejects(refine(), e => e.code === 'AI_STARTER_EXHAUSTED');
  assert.equal(structuredCalls,1);
  assert.equal(await count('global'),before + 1);
  assert.equal(await count('user:'+actor.id),1);
  console.log('PASS structured requests share both counters with chat');
}
run().finally(()=>prisma.$disconnect()).catch(error=>{console.error(error);process.exitCode=1});
