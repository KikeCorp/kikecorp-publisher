import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const src=readFileSync(new URL('./worker.js',import.meta.url),'utf8');
const {default:worker,cycle,slot}=await import('data:text/javascript;base64,'+Buffer.from(src+'\nexport {cycle,slot};').toString('base64'));
const original=globalThis.fetch, date='2026-12-13', morning=Date.parse(date+'T05:05:00Z'), hook='https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test-only';
function fixture(opts={}) {
 const sql=new DatabaseSync(':memory:');
 sql.exec('PRAGMA foreign_keys=ON;');
 sql.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
 function prepare(q,args=[]){return {bind(...v){return prepare(q,v)},run(){return {meta:{changes:Number(sql.prepare(q).run(...args).changes)}}},all(){return {results:sql.prepare(q).all(...args)};},first(){return sql.prepare(q).get(...args);}};}
 const DB={prepare,batch(stmts){sql.exec('BEGIN');try{const r=stmts.map(s=>s.run());sql.exec('COMMIT');return r;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 const sent=[],calls=[];let current=opts.stage||'active';let count=0;
 const env={DB,DRY_RUN:opts.dry?'true':'false',CF_ACCOUNT_ID:'b'.repeat(32),CF_PROJECT_NAME:'example-blog',CF_API_TOKEN:'cf',CLOUDFLARE_DEPLOY_HOOK:hook,DIAGNOSTIC_TOKEN:'token',ALERT_FROM:'publisher@notifications.example.com',ALERT_TO:'admin@example.com',EMAIL:{async send(x){sent.push(x);if(opts.emailError)throw Error('uncertain');return {messageId:'mock'};}}};
 const deployment=(status=current,id='deploy-1',created_on=date+'T05:06:00Z')=>({id,environment:'production',created_on,latest_stage:{name:status==='success'?'deploy':'build',status}});
 globalThis.fetch=async(u,o)=>{const a=new URL(u);calls.push({url:a.pathname,method:o.method||'GET'});if(u===hook){count++;if(opts.hookError)throw Error('timeout');if(opts.hookStatus===304)return new Response(null,{status:304});if(opts.hookStatus===400)return Response.json({success:false,result:null,errors:[{code:1}]},{status:400});return Response.json({success:true,result:{id:'deploy-'+count}});}
 assert.equal(a.host,'api.cloudflare.com');if(opts.apiError)return new Response(null,{status:503});if(a.pathname.endsWith('/deployments'))return Response.json({success:true,result:opts.recent||[]});return Response.json({success:true,result:deployment(current,opts.wrongId?'wrong':a.pathname.split('/').at(-1))});};
 const run=(time='06:05',day=date)=>cycle(env,{date:day,time},morning,!opts.dry);
 const attempts=()=>sql.prepare('SELECT * FROM publication_attempts ORDER BY id').all();
 return {sql,env,run,attempts,sent,calls,posts:()=>count,setStage:s=>current=s,deployment};
}
let n=0;async function test(name,fn){try{await fn();n++;console.log('PASS '+name);}finally{globalThis.fetch=original;}}
await test('winter and summer slots, no quota slot',()=>{assert.equal(slot(morning).time,'06:05');assert.equal(slot(Date.parse('2026-07-01T04:05:00Z')).time,'06:05');assert.equal(slot(Date.parse(date+'T04:50:00Z')),null);assert.equal(slot(Date.parse(date+'T11:20:00Z')).time,'12:20');});
await test('dry run no hook, no state writes or mail',async()=>{const x=fixture({dry:true});assert.equal((await x.run()).decision,'WOULD_REQUEST_BUILD');assert.equal(x.posts(),0);assert.equal(x.attempts().length,0);assert.equal(x.sent.length,0);assert.equal(x.calls.length,1);});
await test('daily rebuild with no calendar/GitHub/HTTP',async()=>{const x=fixture();assert.equal((await x.run()).decision,'BUILD_REQUESTED');assert.equal(x.attempts()[0].deployment_id,'deploy-1');assert.equal(x.calls.length,2);assert.equal(x.sent.length,0);});
await test('success verified and notified only once',async()=>{const x=fixture();await x.run();x.setStage('success');await x.run('06:20');assert.equal(x.attempts()[0].status,'verified');assert.match(x.sent[0].subject,/SUCCESS_1/);await x.run('12:05');assert.equal(x.posts(),1);assert.equal(x.sent.length,1);});
await test('failure then noon retry then success',async()=>{const x=fixture();await x.run();x.setStage('failure');await x.run('06:20');assert.match(x.sent[0].subject,/FAILED_1/);assert.equal(x.posts(),1);await x.run('12:05');assert.equal(x.posts(),2);x.setStage('success');await x.run('12:20');assert.match(x.sent[1].subject,/SUCCESS_2/);assert.equal(x.attempts()[1].status,'verified');});
await test('active tracked deployment blocks noon retry',async()=>{const x=fixture();await x.run();await x.run('06:20');await x.run('12:05');assert.equal(x.posts(),1);assert.equal(x.sent.length,1);assert.match(x.sent[0].subject,/UNCERTAIN/);});
await test('uncertain hook never retried',async()=>{const x=fixture({hookError:true});await x.run();await x.run('12:05');assert.equal(x.posts(),1);assert.equal(x.attempts()[0].status,'unknown');assert.match(x.sent[0].subject,/UNCERTAIN/);});
await test('definite rejection not retried until noon',async()=>{const x=fixture({hookStatus:400});await x.run();await x.run('06:05');await x.run('06:20');assert.equal(x.posts(),1);await x.run('12:05');await x.run('12:05');assert.equal(x.posts(),2);assert.equal(x.sent.length,2);});
await test('304 not mistaken for successful rebuild',async()=>{const x=fixture({hookStatus:304});await x.run();assert.equal(x.attempts()[0].status,'failed');assert.match(x.sent[0].text,/304/);});
await test('morning missing, noon catches up',async()=>{const x=fixture();await x.run('12:05');assert.equal(x.posts(),1);assert.equal(x.attempts()[0].attempt_number,1);});
await test('manual rebuild already successful before noon',async()=>{const x=fixture({recent:[{id:'manual',environment:'production',created_on:date+'T08:00:00Z',latest_stage:{name:'deploy',status:'success'}}]});assert.equal((await x.run('12:05')).decision,'ALREADY_DEPLOYED');assert.equal(x.posts(),0);assert.match(x.sent[0].subject,/ALREADY_DEPLOYED/);});
await test('recent active external build blocks POST',async()=>{const x=fixture({recent:[{id:'manual',environment:'production',created_on:date+'T05:00:00Z',latest_stage:{name:'build',status:'active'}}]});assert.equal((await x.run()).decision,'WAIT_EXISTING_BUILD');assert.equal(x.posts(),0);assert.equal(x.sent.length,1);});
await test('atomic reservation protects concurrent cron',async()=>{const x=fixture();await Promise.all([x.run(),x.run()]);assert.equal(x.posts(),1);assert.equal(x.attempts().length,1);});
await test('follow-up without pending makes no Pages calls',async()=>{const x=fixture();await x.run('06:20');assert.equal(x.calls.length,0);});
await test('API failure does not authorize POST',async()=>{const x=fixture({apiError:true});await assert.rejects(x.run(),/503/);assert.equal(x.posts(),0);});
await test('wrong deployment ID is not a success',async()=>{const x=fixture({wrongId:true,stage:'success'});await x.run();await assert.rejects(x.run('06:20'),/identity/);assert.equal(x.attempts()[0].status,'requested');assert.equal(x.sent.length,0);});
await test('previous day unresolved blocks new day',async()=>{const x=fixture({hookError:true});await x.run();await x.run('06:05','2026-12-14');assert.equal(x.posts(),1);});
await test('diagnostic authenticated and never posts even LIVE',async()=>{const x=fixture();const req=t=>new Request('https://worker.example/diagnostic',{method:'POST',headers:{Authorization:'Bearer '+t}});assert.equal((await worker.fetch(req('bad'),x.env)).status,401);const r=await worker.fetch(req('token'),x.env);assert.equal(r.status,200);assert.equal((await r.json()).deployment_triggered,false);assert.equal(x.posts(),0);});
await test('email test only in dry run, deduplicated',async()=>{const x=fixture({dry:true});const req=()=>new Request('https://worker.example/test-email',{method:'POST',headers:{Authorization:'Bearer token'}});assert.equal((await worker.fetch(req(),x.env)).status,200);assert.equal((await worker.fetch(req(),x.env)).status,200);assert.equal(x.sent.length,1);assert.equal((await worker.fetch(req(),{...x.env,DRY_RUN:'false'})).status,500);});
await test('uncertain email recorded without sending again',async()=>{const x=fixture({emailError:true});await x.run();x.setStage('success');await x.run('06:20');await x.run('12:05');assert.equal(x.sent.length,1);assert.equal(x.sql.prepare('SELECT status FROM alerts').get().status,'unknown');});
await test('actual scheduled handler dry run and inactive slots',async()=>{const x=fixture({dry:true});const orig=Date.now;Date.now=()=>morning+11000;try{await worker.scheduled({scheduledTime:morning},x.env);assert.equal(x.calls.length,1);await worker.scheduled({scheduledTime:morning-15*60000},x.env);assert.equal(x.calls.length,1);assert.equal(x.posts(),0);}finally{Date.now=orig;}});
await test('actual scheduled handler sends error alert on API failure',async()=>{const x=fixture({apiError:true});const orig=Date.now;Date.now=()=>morning+11000;try{await assert.rejects(worker.scheduled({scheduledTime:morning},x.env),/503/);assert.equal(x.posts(),0);assert.match(x.sent[0].subject,/CYCLE_ERROR/);}finally{Date.now=orig;}});
await test('stale scheduled event never builds',async()=>{const x=fixture();const orig=Date.now;Date.now=()=>morning+31*60000;try{await assert.rejects(worker.scheduled({scheduledTime:morning},x.env),/Stale/);assert.equal(x.posts(),0);assert.equal(x.sent.length,1);}finally{Date.now=orig;}});
await test('dry run noon recognizes manual success without mail',async()=>{const x=fixture({dry:true,recent:[{id:'manual',environment:'production',created_on:date+'T08:00:00Z',latest_stage:{name:'deploy',status:'success'}}]});assert.equal((await x.run('12:05')).decision,'ALREADY_DEPLOYED');assert.equal(x.posts(),0);assert.equal(x.sent.length,0);});
await test('generic project path used and recipient comes only from configuration',async()=>{const x=fixture();await x.run();assert.ok(x.calls[0].url.includes('/projects/example-blog/'));x.setStage('success');await x.run('06:20');assert.equal(x.sent[0].to,'admin@example.com');});
await test('invalid project and email fail before external calls',async()=>{const x=fixture();x.env.CF_PROJECT_NAME='../wrong';await assert.rejects(x.run(),/Invalid Pages/);x.env.CF_PROJECT_NAME='example-blog';x.env.ALERT_TO='bad';await assert.rejects(x.run(),/Invalid D1 or email/);assert.equal(x.calls.length,0);});
async function diagnose(x, expected, now=morning) {
  const clock = Date.now;
  const changes = () => x.sql.prepare('SELECT total_changes() AS n').get().n;
  const before = [changes(), x.posts(), x.sent.length, x.calls.length];
  try {
    Date.now = () => now;
    const req = new Request('https://worker.example/diagnostic', {
      method:'POST', headers:{Authorization:'Bearer token'}
    });
    const res = await worker.fetch(req, x.env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.version, '1.2.2');
    assert.equal(data.decision, expected);
    assert.equal(data.deployment_triggered, false);
    assert.deepEqual([changes(), x.posts(), x.sent.length, x.calls.length - 1], before);
    assert.equal(x.calls.at(-1).method, 'GET');
    return data;
  } finally { Date.now = clock; }
}

await test('diagnostic ready in dry run with no attempts', async()=>{
  await diagnose(fixture({dry:true}), 'READY');
});
await test('diagnostic distinguishes a tracked request from an external build', async()=>{
  const x=fixture(); await x.run(); x.setStage('success');
  await diagnose(x, 'WAIT_PENDING');
  assert.equal(x.attempts()[0].status,'requested');
});
await test('diagnostic keeps an unresolved previous date visible', async()=>{
  const x=fixture({hookError:true}); await x.run();
  const data=await diagnose(x, 'WAIT_PENDING', morning+86400000);
  assert.equal(data.attempts[0].publication_date,date);
});
await test('diagnostic reports confirmed production success', async()=>{
  const x=fixture({stage:'success'}); await x.run(); await x.run('06:20');
  await diagnose(x,'ALREADY_PUBLISHED');
  await diagnose(x,'READY',morning+86400000);
});
await test('diagnostic distinguishes one rejection from exhausted attempts', async()=>{
  const x=fixture({hookStatus:400}); await x.run();
  await diagnose(x,'READY');
  await x.run('12:05'); await diagnose(x,'RETRY_LIMIT_REACHED',morning+21600000);
});
await test('verified second attempt takes priority over cap', async()=>{
  const x=fixture({stage:'failure'}); await x.run(); await x.run('06:20');
  await x.run('12:05'); x.setStage('success'); await x.run('12:20');
  await diagnose(x,'ALREADY_PUBLISHED',morning+22500000);
});
await test('diagnostic respects cancellation without recommending another POST', async()=>{
  const x=fixture({hookError:true}); await x.run();
  x.sql.exec("UPDATE publication_attempts SET status='cancelled'");
  await diagnose(x,'PREVIOUS_ATTEMPT_NOT_FAILED');
});
const externalBuild = (time,status='success') => ({
  id:'manual', environment:'production', created_on:date+'T'+time+'Z',
  latest_stage:{name:'deploy',status}
});
await test('diagnostic uses Paris morning cutoff for manual deployments', async()=>{
  const recent=[externalBuild('05:04:59')], x=fixture({recent});
  await diagnose(x,'READY');
  recent[0]=externalBuild('05:05:00');
  await diagnose(x,'ALREADY_PUBLISHED');
});
await test('active external build takes precedence over manual success', async()=>{
  const recent=[externalBuild('05:06:00','active'),{...externalBuild('05:05:00'),id:'earlier'}];
  await diagnose(fixture({recent}),'WAIT_EXISTING_BUILD',morning+120000);
});
await test('unrecognized external stage blocks readiness', async()=>{
  await diagnose(fixture({recent:[externalBuild('05:04:00','unexpected')]}),'WAIT_EXISTING_BUILD');
});
console.log(`${n} Lite tests passed`);

// Keep optional feature checks in the existing CI entry point.
globalThis.fetch=original;
await import('./test-indexnow.mjs');
globalThis.fetch=original;
await import('./test-dashboard.mjs');
