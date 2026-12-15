// Run after both builds with a disposable, migrated local database only.
const assert = require('node:assert/strict');
const { randomInt, randomUUID, generateKeyPairSync } = require('node:crypto');
const { chromium } = require('playwright');
const url = new URL(process.env.TEST_DATABASE_URL);
assert(['localhost','127.0.0.1'].includes(url.hostname) && url.pathname === '/devflow_test' &&
  ['postgresql:', 'postgres:'].includes(url.protocol) && !url.search);
const origin = 'http://127.0.0.1:5193';
for (const key of Object.keys(process.env)) {
  if (/^(GITHUB|GEMINI|AI|PAYPAL|GOOGLE|SMTP|OPENAI)_/.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  NODE_ENV:'test', CLIENT_URL:origin, DATABASE_URL:url.href, JWT_SECRET:randomUUID()+randomUUID(),
  AI_PROVIDER:'gemini', GEMINI_API_KEY:randomUUID(),
  AI_STARTER_ALLOWANCE_PER_USER:'0', AI_GLOBAL_STARTER_CAP:'0',
  GITHUB_APP_ID:'123', GITHUB_APP_SLUG:'local-fixture', GITHUB_APP_ALLOWED_ACCOUNT_ID:'123',
  GITHUB_APP_PRIVATE_KEY:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}),
});
require('../../backend/node_modules/dotenv').config = () => ({});
require('../../backend/dist/config/env');
const { prisma } = require('../../backend/dist/config/database');
const { app } = require('../../backend/dist/app');
const express = require('../../backend/node_modules/express');
const localFetch = global.fetch;
const restriction = 'The owner of this application has been marked as spammy.';
const fullName = 'fixture/solo-code';
const repo = {id:42,name:'solo-code',full_name:fullName,owner:{login:'fixture'},default_branch:'main',private:true};
let mode='restricted', chatCalls=0, providerCalls=0, linkChecks=0, paymentWrites=0;
const json = (status, data) => new Response(JSON.stringify(data), {status, headers:{'Content-Type':'application/json'}});
global.fetch = async (target) => {
  const path = new URL(target);
  if (path.origin === 'https://api.github.com') {
    if (path.pathname.endsWith('/access_tokens')) {
      if (mode==='restricted') return json(403,{message:restriction});
      if (mode==='revoked') return json(404,{message:'Not found'});
      return json(201,{token:randomUUID(),expires_at:new Date(Date.now()+3600000).toISOString()});
    }
    if (path.pathname==='/installation/repositories') return json(200,{repositories:[repo],total_count:1});
    if (path.pathname==='/repos/'+fullName) {
      linkChecks++;
      if (mode==='temporary') return json(503,{message:'Unavailable'});
      if (mode==='denied') return json(404,{message:'Not found'});
      await new Promise(resolve=>setTimeout(resolve,150));
      return json(200,repo);
    }
  }
  providerCalls++;
  throw Error('No external requests allowed');
};
prisma.$use(async (params,next)=>{
  if (params.model==='Payment' && /create|delete|update|upsert/i.test(params.action)) {
    paymentWrites++;
    throw Error('No payment writes allowed');
  }
  return next(params);
});
const password = randomUUID()+'A!9';
async function api(account, path, data, method) {
  const res = await localFetch(origin+'/api'+path,{
    method:method || (data?'POST':'GET'),
    headers:{Origin:origin,'Content-Type':'application/json',...(account?{Authorization:'Bearer '+account.accessToken}:{})},
    body:data?JSON.stringify(data):undefined,
  });
  return {status:res.status,body:await res.json()};
}
async function account(role) {
  const email=randomUUID()+'@example.test';
  const res=await api(null,'/auth/register',{email,name:'Local Tester',password,role});
  assert.equal(res.status,201);
  return {email,accessToken:res.body.accessToken,id:res.body.user.id};
}
async function run() {
  const dev=await account('DEVELOPER'), other=await account('DEVELOPER'), client=await account('CLIENT');
  const admin=await account('DEVELOPER');
  await prisma.user.update({where:{id:admin.id},data:{role:'ADMIN'}});
  const adminLogin=await api(null,'/auth/login',{email:admin.email,password});
  assert.equal(adminLogin.status,200);
  admin.accessToken=adminLogin.body.accessToken;
  await prisma.gitHubAppInstallation.create({data:{
    userId:dev.id,installationId:randomInt(1,2000000000),accountId:123,accountType:'User',accountLogin:'fixture',
    authorizedRepos:{create:{githubRepoId:42,fullName}},
  }});
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || undefined});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.name));
    await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const button=name=>page.getByRole('button',{name,exact:true});
    const open=path=>page.goto(origin+'/#/'+path,{waitUntil:'networkidle'});
    await open('login/developer');
    await page.locator('input[type=email]').fill(dev.email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('button[type=submit]').click();
    await page.waitForURL('**/#/dashboard');
    const title = 'Local notebook';
    const fit = async label => {
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1), label+' overflow');
    };
    const dbProject = () => prisma.project.findFirstOrThrow({where:{createdById:dev.id,title}});
    await open('repository-projects');
    await button('New Project').press('Enter');
    assert(await page.getByRole('radio',{name:'Personal project'}).isChecked());
    assert.equal(await page.locator('input[type=email], input[type=number]').count(),0);
    await page.getByLabel('Project Name').fill(title);
    await button('Create Project').click();
    const card=page.getByRole('article').filter({hasText:title});
    await card.waitFor();
    assert(!/Payment|Unassigned|\$/.test(await card.innerText()));
    const {id,clientId,budget}=await dbProject();
    assert.equal(clientId,null);
    assert.equal(budget,null);
    assert.equal(await prisma.projectInvitation.count({where:{projectId:id}}),0);
    assert.deepEqual(await prisma.projectMember.findMany({where:{projectId:id},select:{userId:true,role:true}}),[{userId:dev.id,role:'OWNER'}]);
    const projectPath='/projects/'+id;
    assert.equal((await api(dev,projectPath,{githubRepoOwner:'fixture',githubRepoName:'unverified'},'PATCH')).status,400);
    assert.equal((await api(client,'/projects',{title,personal:true})).status,403);
    await card.getByText('Plan milestones').click();
    await button('New planning milestone').press('Enter');
    await page.getByLabel('Milestone title').fill('Outline documentation');
    await page.getByLabel(/Acceptance criteria/).fill('Write introduction');
    await button('Create milestone').click();
    await page.getByText(/Private planning only/).waitFor();
    await page.reload();
    await page.getByRole('heading',{name:'Outline documentation'}).waitFor();
    assert.equal(await page.locator('.ms-detail').getByText(/Submit evidence|Preview invoice|\$/).count(),0);
    const milestone=await prisma.milestone.findFirstOrThrow({where:{projectId:id}});
    assert.equal(milestone.publicToken,null);
    assert.equal(Number(milestone.paymentAmount),0);
    assert.equal((await api(dev,'/milestones/'+milestone.id+'/evidence',{type:'TEXT_NOTE',title:'Plan note',textNote:'Should not attach'})).status,403);
    assert.equal((await api(dev,'/milestones/'+milestone.id+'/submit',{evidenceIds:[randomUUID()],previousRevision:0})).status,400);
    assert.equal((await api(dev,'/milestones/'+milestone.id+'/review',{decision:'APPROVED',revisionId:randomUUID()})).status,403);
    assert.equal((await api(dev,'/milestones/'+milestone.id+'/preview')).status,409);
    await open('milestones?status=review');
    assert.equal(await page.getByText('Outline documentation').count(), 0);
    await open('delivery/'+id);
    await page.getByText('Personal project · Private planning').waitFor();
    await page.getByText('Planned', { exact: true }).waitFor();
    assert.equal(await page.getByText(/Awaiting evidence|USD/).count(), 0);
    await open('delivery/'+id+'/'+milestone.id);
    await page.getByText('Private planning milestone.').waitFor();
    assert.equal(await page.getByText(/Prepare revision|USD 0\.00/).count(), 0);
    await page.setViewportSize({width:390,height:844});
    await fit('milestones');
    console.log('PASS private owner, no budget, no client, no invitation, planning before linking, approval and preview denied');
    await open('repository-projects');
    await card.waitFor();
    await fit('repositories');
    await card.getByText('Link repository').press('Enter');
    await page.getByText('Connected · Read-only').waitFor();
    assert.equal(await page.locator('#connection-repo').count(), 0);
    assert.equal(await page.getByPlaceholder('owner/repository').count(), 0);
    const path='/github/app/projects/'+id+'/connect';
    const body={githubRepoId:42,repoFullName:fullName};
    const {githubAppService}=require('../../backend/dist/modules/github/github-app.service');
    const link=button('Attach to '+title);
    await link.waitFor();
    for (const [scenario,code,message] of [
      ['restricted','GITHUB_APP_RESTRICTED',/contact GitHub Support/],
      ['revoked','GITHUB_APP_INSTALLATION_NOT_FOUND',/revoked/],
      ['denied','GITHUB_RESOURCE_NOT_FOUND',/Repository access is missing/],
      ['temporary','GITHUB_API_UNAVAILABLE',/temporarily unavailable/],
    ]) {
      mode=scenario;
      githubAppService.clearTokenCache();
      const response=page.waitForResponse(r=>r.url().endsWith(path));
      await link.press('Enter');
      const result=await (await response).json();
      assert.equal(result.error?.code,code);
      await page.getByRole('alert').filter({hasText:message}).waitFor();
      assert.equal((await dbProject()).githubRepoName,null);
      assert.equal(await page.locator('.connection-repo:not([aria-label="Connected repository"])').count(),0);
      await fit(scenario);
    }
    mode='ok';
    assert.equal((await api(dev,path,{githubRepoId:999,repoFullName:'other/hidden'})).status,403);
    assert.equal((await api(other,path,body)).status,403);
    assert.equal((await api(client,path,body)).status,403);
    assert.equal((await api(admin,path,body)).status,403);
    assert.equal((await dbProject()).githubRepoName,null);
    const before=linkChecks;
    await link.dblclick();
    await page.getByText(title + ' · Read-only').waitFor();
    assert.equal(linkChecks-before,1);
    assert.equal((await dbProject()).githubRepoName,repo.name);
    assert.equal((await api(dev,path,body)).status,200);
    assert.equal(await prisma.activityLog.count({where:{projectId:id,action:'GITHUB_REPO_CONNECTED'}}),1);
    await page.reload();
    await page.locator('.connection-repo:not([aria-label="Connected repository"])').getByText(fullName).waitFor();
    const keyRes = await localFetch(origin+'/api/ai/chat/session-key',{
      method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json',Authorization:'Bearer '+admin.accessToken},
      body:JSON.stringify({apiKey:randomUUID()}),
    });
    assert.equal(keyRes.status,200);
    const adminKeyCookie = (keyRes.headers.get('set-cookie') || '').split(';')[0];
    assert(adminKeyCookie.includes('='));
    for (const account of [other,client,admin]) {
      for (const endpoint of ['/projects','/milestones','/telemetry/connections','/ai/chat/projects']) {
        const r=await api(account,endpoint);
        assert.equal(r.status,200);
        const data=JSON.stringify(r.body);
        assert(![title,fullName,id,milestone.id].some(value=>data.includes(value)));
      }
      assert.equal((await api(account,projectPath)).status,403);
      assert.equal((await api(account,projectPath,{title:'Hijacked'},'PATCH')).status,403);
      assert.equal((await api(account,projectPath,undefined,'DELETE')).status,403);
      assert.equal((await api(account,projectPath+'/milestones')).status,403);
      assert.equal((await api(account,projectPath+'/activity')).status,403);
      assert.equal((await api(account,'/milestones/'+milestone.id)).status,403);
      assert.equal((await api(account,'/telemetry?projectId='+id)).status,403);
      assert.equal((await api(account,'/github/commits?projectId='+id)).status,403);
      assert.equal((await api(account,'/github/app/projects/'+id+'/status')).status,403);
    }
    const adminChatRes = await localFetch(origin+'/api/ai/chat',{
      method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json',Authorization:'Bearer '+admin.accessToken,Cookie:adminKeyCookie},
      body:JSON.stringify({keySource:'session',messages:[{role:'user',content:'Hello'}],projectId:id,includeContext:{milestones:true,repositorySummary:false}}),
    });
    assert.equal(adminChatRes.status,403);
    await open('repository-projects');
    await card.getByText('Linked · '+fullName).waitFor();
    assert(!(await page.locator('main').innerText()).includes('{"'));
    // Verify List view hides client/payment details for personal projects cleanly
    await page.setViewportSize({width:1440,height:900});
    await button('List view').click();
    await page.locator('tbody').getByText('Private · Owner').waitFor();
    assert.equal(await page.locator('tbody').getByText('Unassigned Client').count(), 0);
    // Client filter dropdown must not list personal projects
    const clientOptions = await page.locator('select').nth(1).locator('option').allInnerTexts();
    assert(!clientOptions.includes('Personal project'));
    // Client project without a linked repo still lists milestones cleanly and shows missing-repo guidance only for Git commit evidence
    const clientProj = await prisma.project.create({
      data: {
        title: 'No Repo Client Scope',
        status: 'ACTIVE',
        budget: 900,
        currency: 'USD',
        createdById: client.id,
        clientId: client.id,
        leadDeveloperId: dev.id,
        members: { create: [{ userId: client.id, role: 'OWNER' }, { userId: dev.id, role: 'LEAD_DEVELOPER' }] },
        milestones: { create: { title: 'Docs Delivery', requirements: ['Ship docs'], paymentAmount: 900, currency: 'USD', status: 'PENDING', assignedDeveloperId: dev.id } },
      },
      include: { milestones: true },
    });
    await open('milestones?project='+clientProj.id);
    await page.getByRole('heading', { name: 'Docs Delivery' }).waitFor();
    assert.equal(await page.getByText(/No repository linked/i).count(), 0);
    await open('delivery/'+clientProj.id+'/'+clientProj.milestones[0].id);
    await page.getByLabel('Evidence type').selectOption('GITHUB_COMMIT');
    await page.getByText(/No repository linked to this project yet/i).waitFor();
    await page.setViewportSize({width:390,height:844});
    console.log('PASS restriction, revocation, missing selection, inaccessible and foreign repos, retry, duplicate, refresh, isolated accounts');
    await open('ai-chat');
    const draft=page.getByLabel('Message Gemini');
    const send=button('Send');
    await page.locator('.ai-chat-prompt-btn').first().press('Enter');
    assert(await draft.evaluate(el=>el===document.activeElement));
    assert((await draft.inputValue()).length>10);
    await draft.press('Control+a');
    await draft.pressSequentially('Draft');
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
    await page.evaluate(()=>navigator.clipboard.writeText(' fixture'));
    await draft.press('Control+v');
    await draft.press('End');
    await draft.press('Enter');
    await draft.pressSequentially('line two');
    const text=await draft.inputValue();
    assert.equal(text,'Draft fixture\nline two');
    assert(await send.isDisabled());
    await fit('chat');
    const personal=randomUUID();
    const {GeminiProvider}=require('../../backend/dist/modules/ai/providers/gemini.provider');
    const {AppError}=require('../../backend/dist/utils/errors');
    GeminiProvider.prototype.generateChatReply=async function({messages,systemInstruction}) {
      chatCalls++;
      assert(this.client.apiKey===personal);
      assert.equal(messages.length,1);
      assert(!systemInstruction.includes(title));
      if (chatCalls===1) throw new AppError(429,'AI_RATE_LIMITED','Local rate limit');
      return {reply:'Fixture reply',modelName:'fixture',latencyMs:1};
    };
    await button('Use my Gemini key for this session').press('Enter');
    const key=page.getByLabel('Personal Gemini key (session only)');
    await key.fill(personal);
    await button('Use key for this session').click();
    await page.getByText('Personal session key active').waitFor();
    assert.equal(await draft.inputValue(),text);
    await draft.press('Enter');
    await draft.press('Backspace');
    assert.equal(chatCalls,0);
    await send.press('Enter');
    await page.getByText(/temporary rate limit reached/i).waitFor();
    assert.equal(await draft.inputValue(),text);
    assert.equal(chatCalls,1);
    await draft.press('End');
    await draft.pressSequentially(' edited');
    assert(await page.evaluate(secret=>![localStorage,sessionStorage].some(store=>
      JSON.stringify(store).includes('Draft fixture') || JSON.stringify(store).includes(secret)),personal));
    await page.setViewportSize({width:1440,height:900});
    await send.click();
    await page.getByText('Fixture reply').waitFor();
    assert.equal(await draft.inputValue(),'');
    assert.equal(chatCalls,2);
    await fit('desktop chat');
    assert.equal(providerCalls,0);
    assert.equal(paymentWrites,0);
    assert.deepEqual(errors,[]);
    console.log('PASS mobile and desktop, keyboard, paste, suggestions, draft after setup/error, explicit Send only, no persistent draft, zero payment writes and external calls');
  } finally { await browser.close(); }
}
const server=express().use(express.static('frontend/dist')).use(app).listen(5193,'127.0.0.1',()=>{
  run().catch(error=>{ console.error(error); process.exitCode=1; })
    .finally(async()=>{ server.close(); await prisma.$disconnect(); });
});
