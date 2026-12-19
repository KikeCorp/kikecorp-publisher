/* KikeCorp Publisher 1.0.1 Lite — rebuild Pages, let Hugo select dated posts. */
const VERSION = '1.0.1';
const paris = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Paris', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
const terminal = ['failed','verified','cancelled'];
const isId = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x);
function assert(ok, message) { if (!ok) throw new Error(message); }
function local(ms) { const [date,time] = paris.format(new Date(ms)).split(' '); return {date,time}; }
function slot(ms) { const p=local(ms); return ['06:05','06:20','12:05','12:20'].includes(p.time)?p:null; }
function json(obj,status=200) { return Response.json({version:VERSION,...obj},{status,headers:{'Cache-Control':'no-store'}}); }
// Addresses are configured only by the Worker administrator, never by HTTP callers.
const validEmail = x => typeof x === 'string' && x.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(x);
function config(env) {
  assert(['true','false'].includes(env.DRY_RUN),'Invalid DRY_RUN');
  assert(typeof env.CF_PROJECT_NAME==='string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(env.CF_PROJECT_NAME) && /^[a-f0-9]{32}$/i.test(env.CF_ACCOUNT_ID) && env.CF_API_TOKEN,'Invalid Pages configuration');
  assert(env.DB && validEmail(env.ALERT_FROM) && validEmail(env.ALERT_TO) && typeof env.EMAIL?.send==='function','Invalid D1 or email configuration');
  let u; try { u=new URL(env.CLOUDFLARE_DEPLOY_HOOK); } catch { throw new Error('Invalid Deploy Hook'); }
  assert(u.origin==='https://api.cloudflare.com' && !u.username && !u.password && !u.search && !u.hash && /^\/client\/v4\/pages\/webhooks\/deploy_hooks\/[a-zA-Z0-9_-]+\/?$/.test(u.pathname),'Invalid Deploy Hook');
}
function db(env,sql,...args) {return env.DB.prepare(sql).bind(...args);}
async function rows(env,date) {return (await db(env,`SELECT publication_date,attempt_number,status,deployment_id,started_at,finished_at,error_message FROM publication_attempts WHERE publication_date=? OR status NOT IN ('failed','verified','cancelled') ORDER BY publication_date,attempt_number`,date).all()).results;}
async function pages(env,path) {
  const r=await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/pages/projects/${encodeURIComponent(env.CF_PROJECT_NAME)}${path}`,{headers:{Authorization:`Bearer ${env.CF_API_TOKEN}`},redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(!r.ok) {if(r.body) await r.body.cancel(); throw new Error(`Pages HTTP ${r.status}`);}
  const d=await r.json(); assert(d.success===true,'Pages API error'); return d.result;
}
function state(d) {
  const s=d.latest_stage?.status, n=d.latest_stage?.name;
  if(d.is_skipped===true || ['failure','canceled','cancelled','skipped'].includes(s)) return 'failed';
  if(n==='deploy' && s==='success') return 'verified';
  if(['queued','initialize','clone_repo','build','deploy'].includes(n) && ['idle','active','success'].includes(s)) return 'pending';
  return 'unknown';
}
async function recent(env) {
  // Deliberately bounded: recent production only, never the entire history.
  const a=await pages(env,'/deployments?page=1&per_page=5&env=production');
  assert(Array.isArray(a) && a.length<=5 && a.every(d=>d.environment==='production' && isId(d.id) && Number.isFinite(Date.parse(d.created_on))),'Invalid recent production deployments');
  return a;
}
async function alert(env,period,type,message) {
  const r=await db(env,`INSERT INTO alerts(period,alert_type,message,status) VALUES(?,?,?,'sending') ON CONFLICT(period,alert_type) DO NOTHING`,period,type,message).run();
  if(r.meta?.changes!==1) return 'already_recorded';
  let id;
  try {const x=await env.EMAIL.send({from:{email:env.ALERT_FROM,name:'KikeCorp Publisher'},to:env.ALERT_TO,subject:`[KikeCorp Publisher] ${type}`,text:message}); assert(typeof x?.messageId==='string' && x.messageId,'Unconfirmed email'); id=x.messageId;}
  catch {await db(env,"UPDATE alerts SET status='unknown' WHERE period=? AND alert_type=? AND status='sending'",period,type).run(); console.error('Email outcome uncertain',type); return 'unknown';}
  await db(env,"UPDATE alerts SET status='sent',sent_at=CURRENT_TIMESTAMP WHERE period=? AND alert_type=? AND status='sending'",period,type).run(); return 'accepted';
}
// Keep deployment notifications portable; the dashboard is the recovery entry point.
const link='\nCloudflare Pages : https://dash.cloudflare.com/';
async function notify(env,a) {
  const p=a.publication_date, n=a.attempt_number;
  if(a.status==='verified') return alert(env,p,`PUBLICATION_SUCCESS_${n}`,`Reconstruction Hugo réussie. Date : ${p}. Tentative : ${n}. Déploiement : ${a.deployment_id}. Pages confirme le succès du déploiement de production ; les articles ne sont pas contrôlés individuellement.`+link);
  if(a.status==='failed') return alert(env,p,`PUBLICATION_FAILED_${n}`,`Reconstruction non réussie. Date : ${p}. Tentative : ${n}. Motif : ${a.error_message||'Échec Pages'}. Relance manuelle possible si aucun build actif ; sinon prochain créneau.`+link);
  return alert(env,p,`PUBLICATION_UNCERTAIN_${n}`,`Reconstruction non confirmée. Date : ${p}. Tentative : ${n}. État : ${a.status}. Vérifier Pages et D1 avant une relance ; aucune relance automatique tant que l'état reste incertain.`+link);
}
async function update(env,a,status,id,error) {
  const finished=terminal.includes(status)?new Date().toISOString():null;
  const out=await env.DB.batch([
    db(env,`UPDATE publication_attempts SET status=?,deployment_id=?,finished_at=?,error_message=? WHERE publication_date=? AND attempt_number=? AND status=?`,status,id,finished,error,a.publication_date,a.attempt_number,a.status),
    db(env,`UPDATE publication_days SET status=?,verified_at=?,last_error=?,updated_at=CURRENT_TIMESTAMP WHERE publication_date=? AND changes()=1 AND NOT EXISTS(SELECT 1 FROM publication_attempts WHERE publication_date=? AND attempt_number>?)`,status,status==='verified'?finished:null,error,a.publication_date,a.publication_date,a.attempt_number)
  ]);
  assert(out[0].meta?.changes===1,'Attempt changed concurrently');
  return {...a,status,deployment_id:id,error_message:error,finished_at:finished};
}
async function reconcile(env,a) {
  if(a.status!=='requested' || !isId(a.deployment_id)) {await notify(env,a);return a;}
  const d=await pages(env,'/deployments/'+encodeURIComponent(a.deployment_id));
  assert(d && d.id===a.deployment_id && d.environment==='production','Deployment identity not confirmed');
  const s=state(d);
  if(s==='failed'||s==='verified') a=await update(env,a,s,a.deployment_id,s==='failed'?'Pages deployment failed, canceled or skipped':null);
  await notify(env,a); return a;
}
async function reserve(env,date,n,now) {
  const result=await env.DB.batch([
    db(env,`INSERT INTO publication_days(publication_date,status,expected_articles) VALUES(?,'pending','[]') ON CONFLICT(publication_date) DO NOTHING`,date),
    db(env,`INSERT INTO publication_attempts(publication_date,attempt_number,status,started_at) SELECT ?,?,'reserved',? WHERE (SELECT COUNT(*) FROM publication_attempts WHERE publication_date=?)=?-1 AND NOT EXISTS(SELECT 1 FROM publication_attempts WHERE status NOT IN ('failed','verified','cancelled')) AND (?=1 OR EXISTS(SELECT 1 FROM publication_attempts WHERE publication_date=? AND attempt_number=1 AND status='failed')) ON CONFLICT(publication_date,attempt_number) DO NOTHING`,date,n,new Date(now).toISOString(),date,n,n,date),
    db(env,`UPDATE publication_days SET status='reserved',expected_articles='[]',verified_at=NULL,last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE publication_date=? AND changes()=1`,date)
  ]);
  return result[1].meta?.changes===1;
}
async function submit(env,date,n,now) {
  assert(env.DRY_RUN==='false','Live submission forbidden');
  if(!await reserve(env,date,n,now)) return 'RESERVATION_CONFLICT';
  let s='unknown',id=null,error='Deploy Hook outcome uncertain';
  try {
    const r=await fetch(env.CLOUDFLARE_DEPLOY_HOOK,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(20000)});
    if(r.status===200) {const d=await r.json(); if(d.success===true && isId(d.result?.id)) {s='requested';id=d.result.id;error=null;}}
    else if(r.status===304) {s='failed';error='HTTP 304: no new deployment confirmed';}
    else if(r.status>=400 && r.status<500 && ![408,429].includes(r.status)) {const d=await r.json(); if(d.success===false && d.result==null && Array.isArray(d.errors) && d.errors.length) {s='failed';error=`Deploy Hook rejected HTTP ${r.status}`;}}
    else if(r.body) await r.body.cancel();
  } catch { /* Never retry an uncertain POST. */ }
  const a=await update(env,{publication_date:date,attempt_number:n,status:'reserved'},s,id,error);
  if(s!=='requested') await notify(env,a);
  return s==='requested'?'BUILD_REQUESTED':s==='failed'?'HOOK_REJECTED':'HOOK_OUTCOME_UNKNOWN';
}
async function cycle(env,p,now,live) {
  config(env); let attempts=await rows(env,p.date);
  const pending=attempts.filter(a=>!terminal.includes(a.status));
  assert(pending.length<=1,'Multiple unresolved attempts');
  const noonSuccess=a=>p.time==='12:05' && a.some(d=>state(d)==='verified' && local(Date.parse(d.created_on)).date===p.date && local(Date.parse(d.created_on)).time>='06:05');
  if(!live) {
    // Dry run does not reconcile, reserve, send emails or POST a hook.
    if(p.time.endsWith(':20')) return {decision:pending.length?'WOULD_VERIFY':'NO_PENDING_BUILD'};
    if(pending.length) return {decision:'WAIT_PENDING'};
    const current=attempts.filter(a=>a.publication_date===p.date);
    if(current.some(a=>a.status==='verified')||current.length>=2||(p.time==='06:05'&&current.length)) return {decision:'NO_BUILD_NEEDED'};
    if(current.length && current[0].status!=='failed') return {decision:'PREVIOUS_ATTEMPT_NOT_FAILED'};
    const a=await recent(env);
    return {decision:a.some(d=>['pending','unknown'].includes(state(d)))?'WAIT_EXISTING_BUILD':noonSuccess(a)?'ALREADY_DEPLOYED':'WOULD_REQUEST_BUILD',recent_deployments:a.length};
  }
  let notified;
  if(pending.length) {const a=await reconcile(env,pending[0]);if(!terminal.includes(a.status)) return {decision:'WAIT_PENDING'};notified=a;attempts=await rows(env,p.date);}
  const today=attempts.filter(a=>a.publication_date===p.date);
  // Re-attempt a terminal notification only if not already reserved in D1.
  for(const a of today) if(['verified','failed'].includes(a.status) && !(notified?.publication_date===a.publication_date && notified.attempt_number===a.attempt_number)) await notify(env,a);
  if(p.time.endsWith(':20')) return {decision:'FOLLOW_UP_DONE'};
  if(today.some(a=>a.status==='verified')||today.length>=2||(p.time==='06:05'&&today.length)) return {decision:'NO_BUILD_NEEDED'};
  if(today.length && today[0].status!=='failed') return {decision:'PREVIOUS_ATTEMPT_NOT_FAILED'};
  const a=await recent(env);
  if(a.some(d=>['pending','unknown'].includes(state(d)))) {await alert(env,p.date,`BUILD_BLOCKED_${p.time}`,`Un déploiement récent est actif ou incertain. Aucun nouveau build demandé.`+link);return {decision:'WAIT_EXISTING_BUILD'};}
  // A manual or other production rebuild after the morning slot makes the noon retry unnecessary.
  if(noonSuccess(a)) {
    await alert(env,p.date,'PUBLICATION_ALREADY_DEPLOYED','Un déploiement de production réussi a été observé depuis 06h05. Aucun rattrapage demandé.'+link);return {decision:'ALREADY_DEPLOYED'};
  }
  return {decision:await submit(env,p.date,today.length+1,now)};
}
// A read-only snapshot. Only the scheduled cycle may reconcile or submit.
function diagnosticDecision(date, attempts, deployments) {
  if (attempts.some(a => !terminal.includes(a.status))) return 'WAIT_PENDING';
  if (deployments.some(d => ['pending', 'unknown'].includes(state(d)))) return 'WAIT_EXISTING_BUILD';

  const today = attempts.filter(a => a.publication_date === date);
  const deployed = deployments.some(d => {
    const created = local(Date.parse(d.created_on));
    return state(d) === 'verified' && created.date === date && created.time >= '06:05';
  });
  if (today.some(a => a.status === 'verified') || deployed) return 'ALREADY_PUBLISHED';
  if (today.length >= 2) return 'RETRY_LIMIT_REACHED';
  if (today.length && today[0].status !== 'failed') return 'PREVIOUS_ATTEMPT_NOT_FAILED';
  return 'READY';
}

export default {
  async scheduled(controller,env) {
    const p=slot(controller.scheduledTime); if(!p) return;
    const now=Date.now();
    try {
      // Do not execute yesterday's delayed event or an old queued build.
      assert(local(now).date===p.date && now-controller.scheduledTime<=30*60000 && controller.scheduledTime-now<=60000,'Stale scheduled event');
      const r=await cycle(env,p,now,env.DRY_RUN==='false');console.log(JSON.stringify({version:VERSION,slot:p.time,mode:env.DRY_RUN==='true'?'DRY_RUN':'LIVE',...r}));
    } catch(e) {console.error('Scheduled rebuild failed',e.message);if(env.DRY_RUN==='false'){try {await alert(env,p.date,`CYCLE_ERROR_${p.time}`,`Erreur du cycle ${p.time}. Vérifier les journaux Workers et Pages avant de relancer.`+link);}catch{console.error('Error notification unavailable');}}throw e;}
  },
  async fetch(request,env) {
    const path=new URL(request.url).pathname;
    if(!['/diagnostic','/test-email'].includes(path))return new Response('Not found',{status:404});
    if(request.method!=='POST')return new Response('Method not allowed',{status:405});
    if(!env.DIAGNOSTIC_TOKEN||request.headers.get('Authorization')!==`Bearer ${env.DIAGNOSTIC_TOKEN}`)return new Response('Unauthorized',{status:401});
    try {config(env);
      if(path==='/test-email'){assert(env.DRY_RUN==='true','Test email requires DRY_RUN=true');const s=await alert(env,new Date(Math.floor(Date.now()/900000)*900000).toISOString(),'LITE_TEST_EMAIL','Test KikeCorp Publisher Lite. Aucun build déclenché.');return json({status:s,deployment_triggered:false},s==='unknown'?502:200);}
      const now=Date.now(),date=local(now).date; const a=await recent(env);const attempts=await rows(env,date);
      return json({status:'OK',mode:env.DRY_RUN==='true'?'DRY_RUN':'LIVE',local_date:date,recent_deployments:a.length,active_or_unknown:a.filter(d=>['pending','unknown'].includes(state(d))).length,attempts:attempts.map(({publication_date,attempt_number,status})=>({publication_date,attempt_number,status})),decision:diagnosticDecision(date,attempts,a),api_calls:1,deployment_triggered:false});
    }catch(e){console.error('Diagnostic failed',e.message);return json({status:'ERROR',error:e.message,deployment_triggered:false},500);}
  }
};
