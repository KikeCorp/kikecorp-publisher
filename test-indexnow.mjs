import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from './worker.js';
const db=new DatabaseSync(':memory:');
for(let i=0;i<2;i++)db.exec(readFileSync(new URL('./indexnow.sql',import.meta.url),'utf8'));
const env={INDEXNOW_SITE:'https://example.org',INDEXNOW_KEY:'example123456789',INDEXNOW_READ_TOKEN:'r'.repeat(48),DRY_RUN:'false',INDEXNOW_MODE:'live',INDEXNOW_TOKEN:'t'.repeat(48),CF_API_TOKEN:'mock',CF_ACCOUNT_ID:'a'.repeat(32),CF_PROJECT_NAME:'test-blog',DB:{
 prepare(q){const stmt=db.prepare(q);let params=[];return {
 bind(...p){params=p;return this},first(){return stmt.get(...params)},all(){return {results:stmt.all(...params)}},run(){return {meta:stmt.run(...params)}}}},
 batch(list){db.exec('BEGIN');try{const r=list.map(x=>x.run());db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
}};
const base='https://example.org',url=base+'/posts/plex/',admin='https://worker.example/indexnow';
let related='',pageTitle='Plex',description='';
let retryHeader="3600", bodyText="";
let time=Date.now(),id='abc',prod=true,keyOK=true,html='V1',http=200,urls=[url],gone=false,excluded=false,calls=[],change=false;
Date.now=()=>time;
let manifest, reads=0, missing=url;
global.fetch=async (u,o)=>{
 if(u.startsWith('https://api.cloudflare.com/'))return Response.json({success:true,result:{canonical_deployment:{environment:prod?'production':'preview',latest_stage:{name:'deploy',status:'success'},id}}});
 assert(!o.headers?.Authorization);
 if(u.endsWith('/indexnow.json'))return manifest ? Response.json(manifest) : new Response('',{status:404});
 if(u.endsWith('.txt'))return new Response(keyOK?u.split('/').pop().slice(0,-4):'incorrect');
 if(u.endsWith('/sitemap.xml'))return new Response('<urlset>'+[...urls,base+'/tags/git/'].map(x=>'<url><loc>'+x+'</loc></url>').join('')+'</urlset>');
 if(u==='https://api.indexnow.org/indexnow'){
 const data=JSON.parse(o.body);assert.equal(data.host,'example.org');assert.equal(data.keyLocation,base+'/'+data.key+'.txt');calls.push(data.urlList);
 if(http===0)throw Error('offline');return new Response(bodyText,{status:http,headers:http===429 && retryHeader?{'Retry-After':retryHeader}:{}});
 }
 reads++;
 if(change)id='moved';
 if(gone && u===missing)return new Response('',{status:404});
 return new Response('<head><title>'+pageTitle+'</title>'+description+'<link rel=canonical href="'+u+'"></head><article><div class=post-content>'+html+'</div>'+related+'<footer>random</footer></article>',{headers:{'Content-Type':'text/html','X-Robots-Tag':excluded?'noindex':'all'}});
};
async function run(action='auto',status=200,target=url,token=env.INDEXNOW_TOKEN){
 const r=await worker.fetch(new Request(admin,{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({action,url:target})}),env);
 const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;
}
const cron={cron:'3,13,23,33,43,53 * * * *'};
await run('manual',403,url,env.INDEXNOW_READ_TOKEN);
assert.equal((await run('status',200,url,env.INDEXNOW_READ_TOKEN)).site,base);
await run('status',401,url,'wrong');
await run('manual',400,'https://evil.example/');
await run('manual',409,base+'/posts/unknown/');
env.INDEXNOW_MODE='preview';await run('auto',409);assert.equal((await run('preview')).wouldSubmit.length,1);
assert.equal((await run('status')).total,0);await worker.scheduled(cron,env);env.INDEXNOW_MODE='live';env.DRY_RUN='true';await worker.scheduled(cron,env);await run('manual',409);env.DRY_RUN='false';
prod=false;await run('auto',409);prod=true;keyOK=false;await run('auto',409);keyOK=true;
change=true;await run('auto',409);change=false;assert.equal(calls.length,0);
await worker.scheduled(cron,env);assert.deepEqual(calls,[[url]]);
await run();id='new';await run();assert.equal(calls.length,1);
id='edit';html='V2';http=202;assert.equal((await run()).events[0].http,202);
assert.equal((await run('status')).history[0].reason,'modification');
http=429;bodyText=JSON.stringify({message:'Too many requests '+env.INDEXNOW_KEY});await run('manual');
const detail=(await run('status')).requests[0];
assert.equal(detail.retry,'3600 s');assert.equal(detail.size,1);assert.equal(detail.until,time+3600000);
assert.equal(detail.message,'Too many requests [masqué]');
assert.equal((await run('status',200,url,env.INDEXNOW_READ_TOKEN)).requests,undefined);
bodyText='';await run('auto');await run('manual',409);time+=3601000;http=200;await run();assert.equal(calls.length,4);
http=403;await run('manual');assert.deepEqual((await run('status')).blocked,[url]);time+=620000;http=200;await run('manual');
http=0;await run('manual');time+=620000;http=200;assert.equal((await run()).events[0].attempts,2);
excluded=true;id='excluded';const count=calls.length;await run();assert.equal(calls.length,count);excluded=false;time+=620000;
urls=Array.from({length:7},(_,i)=>base+'/posts/test-'+i+'/');id='more';await run();assert.equal(calls.at(-1).length,6);
assert.equal((await run()).events.find(e=>e.url===url).reason,'verification');gone=true;time+=1220000;assert.equal((await run()).events[0].reason,'suppression');
http=429;retryHeader=null;bodyText='<html>secret</html>';await run('manual',200,urls[0]);
const fallback=(await run('status')).requests[0];
assert.equal(fallback.until,time+600000);assert.equal(fallback.retry,'absent');assert(!fallback.message.includes('secret'));
time+=601000;
retryHeader=new Date(time+3600000).toUTCString();bodyText='Slow down';await run('manual',200,urls[1]);
const dated=(await run('status')).requests;
assert.equal(dated[0].until,Date.parse(retryHeader));assert.equal(dated[0].message,'Slow down');
assert.equal(dated.length,10);
time+=3601000;
db.exec('UPDATE indexnow_state SET expires=9999999999999');await run('auto',409);
assert.equal((await run('status')).total,7);
console.log('IndexNow · simulation, sécurité, déploiement, reprise, notifications, suppression et concurrence OK');
const report=await run('status',200,url,env.INDEXNOW_READ_TOKEN);
assert.equal(report.total,7);
assert.equal(report.history.some(e=>'deployment' in e),false);
assert(!JSON.stringify(report).includes(env.INDEXNOW_TOKEN));

// A second client uses the same D1 queue, without an IndexNow POST from the Worker.
db.exec('UPDATE indexnow_state SET expires=0');
const localToken='l'.repeat(48);
env.INDEXNOW_LOCAL_TOKEN=localToken;
const sendsBefore=calls.length;
async function localCall(input,expected=200,token=localToken) {
 const response=await worker.fetch(new Request(admin,{method:'POST',
   headers:{Authorization:'Bearer '+token},body:JSON.stringify(input)}),env);
 const result=await response.json();
 assert.equal(response.status,expected,JSON.stringify(result));return result;
}
const reserve={action:'reserve'};
await localCall(reserve,409);
env.INDEXNOW_MODE='local';
await worker.scheduled(cron,env);
await localCall(reserve,403,env.INDEXNOW_READ_TOKEN);
await localCall(reserve,403,env.INDEXNOW_TOKEN);
await localCall({action:'auto'},403);
await run('manual',409);
env.DRY_RUN='true';await localCall(reserve,409);env.DRY_RUN='false';
await localCall({...reserve,url:'https://other.invalid/posts/test/'},400);
await localCall({...reserve,url:base+'/posts/hidden/'},409);
const newUrl=base+'/posts/new/';
urls.unshift(newUrl);id='local1';
const first=await localCall({...reserve,url:newUrl});
assert.deepEqual(first.reservation.urls,[newUrl]);
await localCall(reserve,409);
const receipt={action:'report',ticket:first.reservation.ticket,http:202};
await localCall({...receipt,ticket:'x'.repeat(36)},409);
await localCall({...receipt,http:'200'},409);
await localCall(receipt,403,env.INDEXNOW_READ_TOKEN);
const confirmed=await localCall(receipt);
assert.equal(confirmed.events[0].http,202);
assert((await localCall(receipt)).duplicate);
assert.equal((await localCall({...reserve,url:newUrl})).reservation,undefined);
id='local2';html='Changed';
const second=await localCall(reserve);
assert.equal(second.reservation.urls.length,6);
assert.equal((await localCall({action:'report',ticket:second.reservation.ticket,http:429,retryAfter:'1800'})).events.length,6);
await localCall(reserve,409);
time+=1801000;
const third=await localCall(reserve);
time+=901000;
await localCall({action:'report',ticket:third.reservation.ticket,http:200},409);
assert((await localCall(reserve)).expired);
assert.equal(calls.length,sendsBefore);
assert.equal((await localCall({action:'status'})).mode,'local');
console.log('Local queue, mode isolation, DRY_RUN, duplicate, 429 and expiry OK');

// Reproduce 1.2.0 receipts on the same deployment, including the recommendation.
const readState=()=>JSON.parse(db.prepare('SELECT state FROM indexnow_state WHERE id=1').get().state);
const seed=state=>db.prepare('UPDATE indexnow_state SET state=? WHERE id=1').run(JSON.stringify(state));
gone=false;excluded=false;urls=[url];id='migration';html='<div>Text</div><aside>Editorial</aside>';
related='  <aside class="kc-related" aria-label="More">A</aside>';
const oldBytes=new TextEncoder().encode(JSON.stringify(['<title>Plex</title>','',html+'</div>'+related]));
const oldHash=Buffer.from(await crypto.subtle.digest('SHA-256',oldBytes)).toString('hex');
const original={deployment:id,items:{[url]:{hash:oldHash,checked:id}}};
seed(original);
assert.deepEqual((await run('preview')).wouldSubmit,[]);
assert.equal(readState().items[url].hash,oldHash);
const migration=await localCall(reserve);
assert.equal(migration.checked,1);
assert.equal(migration.remaining,0);
assert.equal(migration.reservation,undefined);
assert.deepEqual(migration.events,[]);
const migrated=readState();
assert.match(migrated.items[url].hash,/^v2:[a-f0-9]{64}$/);
assert.equal((await localCall(reserve)).checked,0);
for(const block of ['<aside class=kc-related>B</aside>','','<aside class="kc-related">C</aside>']) {
  id+='a';related=block;
  const result=await localCall(reserve);
  assert.equal(result.checked,1);
  assert.equal(result.reservation,undefined);
  assert.equal(result.remaining,0);
}
const before=html;
for(const field of ['title','description','body','legacyEdit']) {
  seed(field==='legacyEdit'?original:migrated);
  pageTitle=field==='title'?'New':'Plex';
  description=field==='description'?'<meta name="description" content="new">':'';
  html=before+(['body','legacyEdit'].includes(field)?' revised':'');
  const result=await localCall(reserve);
  assert.deepEqual(result.reservation.urls,[url]);
  const saved=await localCall({action:'report',ticket:result.reservation.ticket,http:200});
  assert.equal(saved.events[0].reason,'modification');
}
assert.equal(calls.length,sendsBefore);
console.log('1.2.1 migration, preview isolation, recommendations and real edits OK');
id='bulk';html=before;related='  <aside class="kc-related" aria-label="More">A</aside>';
urls=Array.from({length:37},(_,i)=>base+'/posts/article-'+i+'/');
seed({deployment:id,items:Object.fromEntries(urls.map(u=>[u,{hash:oldHash,checked:id}]))});
for(const remaining of [31,25,19,13,7,1,0]) {
  const result=await localCall(reserve);
  assert.equal(result.remaining,remaining);
  assert.equal(result.reservation,undefined);
  assert.deepEqual(result.events,[]);
}
assert.equal(Object.values(readState().items).filter(x=>x.hash.startsWith('v2:')).length,37);
assert.equal(calls.length,sendsBefore);
const v2Snapshot=readState();
console.log('37 legacy receipts migrated in seven batches without delivery');

// A multi-batch sync must never roll over to a different deployment.
urls=[url];id='stable';seed({items:{}});
const started=await localCall(reserve);
await localCall({action:'report',ticket:started.reservation.ticket,http:200});
const continuation={...reserve,expectedDeployment:started.deployment,sent:[url]};
id='other';
await localCall(continuation,409);
assert.equal(readState().deployment,'stable');
assert.equal(readState().pending,undefined);
// Even a stale checked flag and different HTML must not reserve the URL twice.
id='stable';
const stale=readState();
delete stale.items[url].checked;
seed(stale);
html='changed unexpectedly';
await localCall(continuation,409);
assert.equal(readState().pending,undefined);
await localCall({...continuation,sent:'bad'},409);
const nextRun=await localCall(reserve);
assert.deepEqual(nextRun.reservation.urls,[url]);
await localCall({action:'report',ticket:nextRun.reservation.ticket,http:200});
urls.push(newUrl);
assert.deepEqual((await localCall(continuation)).reservation.urls,[newUrl]);
console.log('Pinned deployment, duplicate rejection and fresh run OK');

// v3: use the real 37-entry v2 state generated above, same Pages revision.
env.INDEXNOW_SOURCE='hugo';
seed(v2Snapshot);urls=Object.keys(v2Snapshot.items);id=v2Snapshot.deployment;html=before;
const posts=urls.map((url,i)=>({url,hash:i.toString(16).padStart(64,'0')}));
for(const bad of [undefined,{}, {version:2,posts},{version:3,posts:posts.slice(1)},
 {version:3,posts:[posts[1],...posts.slice(1)]},
 {version:3,posts:[{url:'https://other.invalid/posts/x/',hash:posts[0].hash},...posts.slice(1)]},
 {version:3,posts:[{url:urls[0],hash:'bad'},...posts.slice(1)]}]) {
  manifest=bad;
  await localCall(reserve,409);
  assert.deepEqual(readState(),v2Snapshot);
}
manifest={version:3,posts};
assert.deepEqual((await run('preview')).wouldSubmit,[]);
assert.deepEqual(readState(),v2Snapshot);
async function drain() {
  for(const remaining of [31,25,19,13,7,1,0]) {
    const lot=await localCall(reserve);
    assert.equal(lot.remaining,remaining);
    assert.equal(lot.reservation,undefined);
    assert.deepEqual(lot.events,[]);
  }
}
reads=0;
await drain();
assert.equal(reads,37);
for(const post of posts) assert.equal(readState().items[post.url].hash,'v3:'+post.hash);
id='new-render';html='CDN HTML variation';reads=0;
await drain();
assert.equal(reads,0);
env.INDEXNOW_SOURCE='html';await localCall(reserve,409);env.INDEXNOW_SOURCE='hugo';
id='edited';posts[2].hash='e'.repeat(64);
const edit=await localCall(reserve);
assert.deepEqual(edit.reservation.urls,[urls[2]]);
assert.equal(reads,1);
await localCall({action:'report',ticket:edit.reservation.ticket,http:200});
assert.equal(readState().items[urls[2]].hash,'v3:'+posts[2].hash);
id='removed';missing=urls.pop();posts.pop();gone=true;
const deletion=await localCall({...reserve,url:urls[0]});
assert.equal(deletion.reservation,undefined);
let last;
for(let i=0;i<7;i++) {last=await localCall(reserve);if(last.reservation)break;}
assert.deepEqual(last.reservation.urls,[missing]);
await localCall({action:'report',ticket:last.reservation.ticket,http:202});
assert(!readState().items[missing]);
assert.equal(calls.length,sendsBefore);
console.log('Hugo v3: catalog validation, 37 silent upgrades, zero unchanged HTML reads, edit and deletion OK');
seed({deployment:id,items:{[url]:{hash:migrated.items[url].hash,checked:id}}});
urls=[url];gone=false;manifest={version:3,posts:[{url,hash:'d'.repeat(64)}]};
excluded=true;
assert.equal((await run('preview')).events[0].reason,'verification');
excluded=false;
const precaution=await localCall(reserve);
assert.deepEqual(precaution.reservation.urls,[url]);
await localCall({action:'report',ticket:precaution.reservation.ticket,http:200});
assert.equal(readState().items[url].hash,'v3:'+'d'.repeat(64));
