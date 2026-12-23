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
let retryHeader="3600", bodyText="";
let time=Date.now(),id='abc',prod=true,keyOK=true,html='V1',http=200,urls=[url],gone=false,excluded=false,calls=[],change=false;
Date.now=()=>time;
global.fetch=async (u,o)=>{
 if(u.startsWith('https://api.cloudflare.com/'))return Response.json({success:true,result:{canonical_deployment:{environment:prod?'production':'preview',latest_stage:{name:'deploy',status:'success'},id}}});
 assert(!o.headers?.Authorization);
 if(u.endsWith('.txt'))return new Response(keyOK?u.split('/').pop().slice(0,-4):'incorrect');
 if(u.endsWith('/sitemap.xml'))return new Response('<urlset>'+[...urls,base+'/tags/git/'].map(x=>'<url><loc>'+x+'</loc></url>').join('')+'</urlset>');
 if(u==='https://api.indexnow.org/indexnow'){
 const data=JSON.parse(o.body);assert.equal(data.host,'example.org');assert.equal(data.keyLocation,base+'/'+data.key+'.txt');calls.push(data.urlList);
 if(http===0)throw Error('offline');return new Response(bodyText,{status:http,headers:http===429 && retryHeader?{'Retry-After':retryHeader}:{}});
 }
 if(change)id='moved';
 if(gone && u===url)return new Response('',{status:404});
 return new Response('<head><title>Plex</title><link rel=canonical href="'+u+'"></head><article><div class=post-content>'+html+'</div><footer>random</footer></article>',{headers:{'Content-Type':'text/html','X-Robots-Tag':excluded?'noindex':'all'}});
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
