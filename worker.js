/* KikeCorp Publisher 1.3.0 Lite — rebuild Pages, let Hugo select dated posts. */
const VERSION = '1.3.0';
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
    if(controller.cron===IX_CRON) {
      if(env.INDEXNOW_MODE==='live' && env.DRY_RUN==='false') {
        const r=await indexNow(env).run(env);
        console.log(JSON.stringify({version:VERSION,cycle:'INDEXNOW',remaining:r.remaining,events:r.events.length}));
      }
      return;
    }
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
    if(path==='/indexnow' && ['preview','live','local'].includes(env.INDEXNOW_MODE)) {
      try { return await indexNow(env).handle(request,env); }
      catch { return json({error:'Configuration IndexNow invalide'},503); }
    }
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

// Optional independent IndexNow cycle. No access to publication reservations.
const IX_CRON = '3,13,23,33,43,53 * * * *';
const IX_BATCH = 6;
const IX_ENDPOINT = 'https://api.indexnow.org/indexnow';


function indexNow(env) {
  const SITE=env.INDEXNOW_SITE, IX_SITE=SITE, IX_KEY=env.INDEXNOW_KEY;
  assert(typeof SITE==='string' && /^https:\/\/[a-z0-9.-]+$/.test(SITE) && new URL(SITE).origin===SITE,'Invalid IndexNow site');
  assert(typeof IX_KEY==='string' && /^[a-zA-Z0-9-]{8,128}$/.test(IX_KEY),'Invalid IndexNow key');
  const failUnless=assert;
  function reply(value, status = 200) {
    return new Response(JSON.stringify(value), {status, headers: {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"
    }});
  }
  function normalizedSiteURL(value) {
    // Hugo emits absolute ASCII slugs. Keep URL parsing for all nontrivial inputs.
    if(typeof value==="string" && value.startsWith(SITE+"/") && /^[a-zA-Z0-9_~./-]+$/.test(value.slice(SITE.length)) && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(value.slice(SITE.length))) return value;
    const u=new URL(value);
    failUnless(u.origin===SITE && !u.username && !u.password,"Unexpected sitemap origin");
    return u.href;
  }
  function articleURL(value) {
    failUnless(typeof value === "string", "Invalid article URL");
    const u = new URL(value);
    failUnless(u.origin===SITE && !u.username && !u.password && !u.search && !u.hash && u.pathname.startsWith("/posts/") && u.pathname!=="/posts/", "Unexpected article URL");
    return u.href;
  }
  function unescapeXml(text) {
    return text.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, token=>{
      const names={"&amp;":"&","&lt;":"<","&gt;":">","&quot;":"\"","&apos;":"'"};
      if (Object.hasOwn(names,token)) return names[token];
      if (token.startsWith("&#")) return String.fromCodePoint(token[2].toLowerCase()==="x"?parseInt(token.slice(3,-1),16):Number(token.slice(2,-1)));
      return token;
    });
  }
  // Deliberately limited to the standard, single Hugo sitemap format.
  // A sitemap index or unsupported XML shape fails closed.
  function parseSitemap(xml) {
    failUnless(/<urlset(?:\s[^>]*)?>/.test(xml) && /<\/urlset>\s*$/.test(xml) && !/<!DOCTYPE|<!ENTITY/i.test(xml), "Unsupported sitemap format");
    const entries=[...xml.matchAll(/<url(?:\s[^>]*)?>\s*([\s\S]*?)<\/url>/g)];
    failUnless(entries.length>0, "Empty sitemap");
    const urls=new Set();
    for(const entry of entries) {
      const locs=[...entry[1].matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)];
      failUnless(locs.length===1, "Invalid sitemap entry");
      urls.add(normalizedSiteURL(unescapeXml(locs[0][1])));
    }
    return urls;
  }
  function canonicalMatches(html,url) {
    // Match a link rel=canonical in the HTML head, in either attribute order.
    const end=html.search(/<\/head\s*>/i);
    const head=end===-1?html:html.slice(0,end);
    for(const match of head.matchAll(/<link\b[^>]*>/gi)) {
      const attrs={};
      for(const a of match[0].matchAll(/\b(rel|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) attrs[a[1].toLowerCase()]=a[2]??a[3]??a[4];
      if ((attrs.rel||"").toLowerCase().split(/\s+/).includes("canonical") && attrs.href) {
        try {if(new URL(unescapeXml(attrs.href),SITE).href===url) return true;} catch { /* malformed link */ }
      }
    }
    return false;
  }
  async function ixFetch(url, options = {}) {
    return fetch(url, { ...options, redirect:'manual', signal:AbortSignal.timeout(6000) });
  }

  async function ixDeployment(env) {
    failUnless(/^[a-f0-9]{32}$/i.test(env.CF_ACCOUNT_ID) && typeof env.CF_PROJECT_NAME==='string' && /^[a-zA-Z0-9_-]{1,62}$/.test(env.CF_PROJECT_NAME) && env.CF_API_TOKEN, 'Configuration Pages invalide');
    const res = await ixFetch('https://api.cloudflare.com/client/v4/accounts/'+env.CF_ACCOUNT_ID+'/pages/projects/'+env.CF_PROJECT_NAME,
      {headers:{Authorization:'Bearer '+env.CF_API_TOKEN}});
    failUnless(res.status===200,'Lecture Pages HTTP '+res.status);
    const data = await res.json(), d = data.result?.canonical_deployment;
    failUnless(data.success===true && d?.environment==='production' && d.latest_stage?.name==='deploy' &&
      d.latest_stage.status==='success' && !d.is_skipped && /^[a-zA-Z0-9-]{1,100}$/.test(d.id||''), 'Production non confirmée');
    return d.id;
  }

  const useHugo=env.INDEXNOW_SOURCE==='hugo';
  async function ixManifest(urls) {
    const response=await ixFetch(SITE+'/indexnow.json',{cache:'no-store'});
    failUnless(response.status===200,'Manifeste Hugo HTTP '+response.status);
    const raw=await response.text();
    failUnless(raw.length<=2000000,'Manifeste Hugo trop volumineux');
    let doc;
    try {doc=JSON.parse(raw);} catch {throw Error('Manifeste Hugo JSON invalide');}
    failUnless(doc?.version===3 && Array.isArray(doc.posts) && doc.posts.length===urls.length,'Manifeste Hugo incompatible avec le sitemap');
    const allowed=new Set(urls), hashes=new Map();
    for(const entry of doc.posts) {
      failUnless(allowed.delete(entry?.url) && typeof entry.hash==='string' && /^[a-f0-9]{64}$/.test(entry.hash),
        'Manifeste Hugo invalide ou incompatible avec le sitemap');
      hashes.set(entry.url,'v3:'+entry.hash);
    }
    failUnless(!allowed.size,'Manifeste Hugo incomplet');
    return hashes;
  }
  async function ixSource() {
    const keyLocation = IX_SITE+'/'+IX_KEY+'.txt';
    const key = await ixFetch(keyLocation);
    failUnless(key.status===200 && (await key.text()).trim()===IX_KEY,'Clé publique absente ou incorrecte');
    const map = await ixFetch(IX_SITE+'/sitemap.xml');
    failUnless(map.status===200,'Sitemap HTTP '+map.status);
    const urls = [...parseSitemap(await map.text())].filter(u=>u.startsWith(SITE+'/posts/') && /^\/posts\/[^/?#]+\/$/.test(u.slice(SITE.length)));
    failUnless(urls.length>0 && urls.length<=2000,'Volume du sitemap inattendu');
    return {keyLocation,urls,hashes:useHugo?await ixManifest(urls):null};
  }

  async function ixCheck(url, present, previous, digest) {
    if(digest && previous===digest) return {hash:digest,same:true};
    const res = await ixFetch(articleURL(url));
    if (!present) {
      await res.body?.cancel();
      failUnless([404,410].includes(res.status),'Suppression non confirmée');
      return {hash:'deleted',same:previous==='deleted'};
    }
    failUnless(res.status===200 && /text\/html/i.test(res.headers.get('content-type')||''),'Page indisponible');
    const html = await res.text();
    failUnless(canonicalMatches(html,url) && !/\b(noindex|none)\b/i.test(res.headers.get('x-robots-tag')||'') &&
      !/<meta\b(?=[^>]*\bname=["']?(?:robots|bingbot)\b)[^>]*\b(?:noindex|none)\b/i.test(html),'Page exclue');
    // New or already migrated pages only require live availability and canonical checks.
    if(digest && (!previous || previous.startsWith('v3:'))) return {hash:digest,same:false};
    // Exclude dynamic navigation, footer and related article links.
    const body = html.match(/<div\b[^>]*\bclass=["']?post-content\b[^>]*>([\s\S]*?)(?=<footer\b|<\/article>)/i);
    const head = html.split(/<\/head>/i,1)[0];
    const title = head.match(/<title[^>]*>[\s\S]*?<\/title>/i)?.[0]||'';
    const desc = head.match(/<meta\b[^>]*name=["']?description\b[^>]*>/i)?.[0]||'';
    const content = body?.[1] || html.match(/<article\b[^>]*>[\s\S]*?<\/article>/i)?.[0];
    failUnless(title && content,'Structure article inconnue');
    // KikeCorp renders the related aside after post-content but before post-footer.
    // Keep editorial asides and nested markup. Ignore spacing before the optional block.
    const related = /<aside\s+class=(?:"kc-related"|'kc-related'|kc-related(?=[\s>]))/i;
    const editorial = content.split(related,1)[0].trimEnd();
    failUnless(editorial,'Structure article inconnue');
    async function fingerprint(fragment) {
      const bytes = new TextEncoder().encode(JSON.stringify([title,desc,fragment]));
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
    }
    const hash='v2:'+await fingerprint(editorial);
    // Only migrate a confirmed old snapshot if the original bytes still match.
    const same=previous===hash || (legacyHash(previous) && previous===await fingerprint(content));
    return {hash:digest || hash,same};
  }

  // Preserve a small admin-only diagnostic per request, independent of URL count.
  function retryInfo(value, at) {
    if (!value) return {retry:'absent', delay:0};
    const raw = value.trim();
    const seconds = /^\d+$/.test(raw);
    const date = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(raw);
    const delay = seconds ? Number(raw)*1000 : date ? Date.parse(raw)-at : NaN;
    if (!Number.isSafeInteger(delay) || at+delay>8640000000000000) return {retry:'invalide',delay:0};
    return {retry:seconds ? Number(raw)+' s' : raw, delay:Math.max(0,delay)};
  }
  async function responseDetail(response) {
    const reader=response.body?.getReader();
    if (!reader) return 'Réponse vide';
    try {
      const type=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
      if (type && type!=='text/plain' && type!=='application/json' && !type.endsWith('+json'))
        return 'Format de réponse non conservé';
      const buf=new Uint8Array(2048);
      let offset=0;
      while(offset<buf.length) {
        const {done,value}=await reader.read();
        if(done) break;
        const chunk=value.subarray(0,buf.length-offset);
        buf.set(chunk,offset);
        offset+=chunk.length;
      }
      if(!offset) return 'Réponse vide';
      let message=new TextDecoder().decode(buf.subarray(0,offset));
      if(type.endsWith('json') || ['{','['].includes(message.trim()[0])) {
        const obj=JSON.parse(message);
        message=[obj?.error?.message,obj?.message,obj?.detail,obj?.title,obj?.error,obj?.code]
          .find(x=>typeof x==='string')||'Réponse JSON sans message';
      }
      if(message.includes('<') || message.includes('>')) return 'Balisage non conservé';
      for(const token of [IX_KEY,env.INDEXNOW_TOKEN,env.INDEXNOW_READ_TOKEN,env.DIAGNOSTIC_TOKEN,env.CF_API_TOKEN]) {
        if(token) message=message.split(token).join('[masqué]');
      }
      return message.replace(/https?:\/\/\S+/gi,'[URL]').replace(/\bBearer\s+\S+/gi,'[masqué]')
        .replace(/[a-z0-9_-]{24,}/gi,'[masqué]').replace(/\s+/g,' ').trim().slice(0,240)||'Réponse vide';
    } catch { return 'Message indisponible'; }
    finally { try { await reader.cancel(); } catch { /* The response may already be closed. */ } }
  }

  function legacyHash(value) { return typeof value==='string' && /^[a-f0-9]{64}$/.test(value); }
  function ixRead(row) {
    failUnless(row,'Migration D1 manquante');
    const state = JSON.parse(row.state);
    state.items ||= {};
    // Revisit old receipts even on the current deployment, using normal batch limits.
    for(const entry of Object.values(state.items)) {
      if(legacyHash(entry.hash) || (useHugo && entry.hash?.startsWith('v2:'))) delete entry.checked;
    }
    return state;
  }
  async function ixRun(env, action='auto', target='', receipt={}) {
    const local=action==='reserve' || action==='report';
    const reporting=action==='report';
    const live = action!=='preview';
    failUnless(['true','false'].includes(env.DRY_RUN),'DRY_RUN invalide');
    failUnless(!live || (env.INDEXNOW_MODE===(local?'local':'live') && env.DRY_RUN==='false'),'Envoi désactivé');
    const db = env.DB, now=Date.now(), owner=crypto.randomUUID();
    const sql=(q,...args)=>db.prepare(q).bind(...args);
    if(live) {
      const lock=await sql('UPDATE indexnow_state SET owner=?,expires=? WHERE id=1 AND expires<?',owner,now+180000,now).run();
      failUnless(lock.meta.changes===1,'Traitement en cours ou migration absente');
    }
    try {
      const row=await db.prepare('SELECT * FROM indexnow_state WHERE id=1').first();
      const st=ixRead(row), items=st.items;
      failUnless(!st.site || st.site===SITE,'Configuration Pages modifiée, utiliser une base dédiée');
      st.site=SITE;
      if(!reporting) {
        failUnless(!env.INDEXNOW_SOURCE || ['html','hugo'].includes(env.INDEXNOW_SOURCE),'Manifeste Hugo source inconnue');
        failUnless(useHugo || !Object.values(items).some(x=>x.hash?.startsWith('v3:')),
          'Manifeste Hugo requis pour les empreintes v3');
      }
      // Receipts describe the exact reserved deployment, even after a new Git push.
      const deployment=reporting ? st.deployment : await ixDeployment(env);
      if(action==='reserve' && receipt.expectedDeployment!==undefined) {
        failUnless(receipt.expectedDeployment===deployment && st.deployment===deployment,
          'Déploiement modifié pendant la synchronisation, arrêt avant envoi');
        failUnless(Array.isArray(receipt.sent) && receipt.sent.length<=120 && receipt.sent.every(u=>typeof u==='string'),
          'Lot local invalide');
      }
      if(live && st.pause>now && target) throw Error('Délai de reprise en cours');
      const changed=deployment!==st.deployment;
      const events=[];
      const result={deployment,mode:live?'live':'preview',events};
      const save=async()=>{
        result.remaining=Object.values(items).filter(x=>x.checked!==deployment && !x.blocked).length;
        result.blocked=Object.values(items).filter(x=>x.blocked).length;
        if(!live) return result;
        const writes=events.map(e=>sql('INSERT INTO indexnow_events(ts,deployment,url,reason,status,http,attempts) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM indexnow_state WHERE id=1 AND owner=?)',
          now,deployment,e.url,e.reason,e.status,e.http??null,e.attempts,owner));
        writes.push(sql('UPDATE indexnow_state SET state=?,owner=NULL,expires=0,last_check=?,error=NULL WHERE id=1 AND owner=?',JSON.stringify(st),now,owner));
        const saved=await db.batch(writes);
        failUnless(saved.at(-1).meta.changes===1,'Verrou expiré');
        return result;
      };
      function fail(url,reason,http,delay=0,permanent=false) {
        const x=items[url], attempts=(x.count||0)+1;
        Object.assign(x,{count:attempts,reason,checked:null,blocked:permanent||attempts>=5,
          next:now+Math.max(delay,600000*2**(attempts-1))});
        events.push({url,reason,status:x.blocked?'bloqué':'à réessayer',attempts,http});
      }
      function record(batch,http,delay,retry,message,receivedAt) {
        if(http===429 || delay>0) st.pause=receivedAt+Math.max(600000,delay);
        st.requests=[{ts:receivedAt,http,source:local?'local':'worker',size:batch.length,retry,message,
          until:st.pause>receivedAt?st.pause:null},...(st.requests||[])].slice(0,10);
        for(const {url,hash,reason} of batch) {
          if(http===200 || http===202) {
            events.push({url,reason,http,status:http===200?'reçu':'accepté, vérification en attente',attempts:(items[url].count||0)+1});
            if(hash==='deleted') delete items[url];
            else items[url]={hash,checked:deployment};
          } else { if(reason==='manuel') items[url].force=true; fail(url,reason,http,delay,!!http && http<500 && ![408,425,429].includes(http)); }
        }
      }
      if(reporting) {
        const {ticket,http,retryAfter=''}=receipt;
        failUnless(typeof ticket==='string' && ticket.length===36,'Ticket invalide');
        if(st.lastTicket===ticket) {
          result.duplicate=true;
          return await save();
        }
        failUnless(st.pending?.ticket===ticket && st.pending.expires>now,'Ticket expiré ou inconnu');
        failUnless(Number.isInteger(http) && (http===0 || (http>=200 && http<=599)) &&
          typeof retryAfter==='string' && retryAfter.length<=128,'Reçu invalide');
        const {retry,delay}=retryInfo(retryAfter,now);
        record(st.pending.batch,http,delay,retry,'Résultat déclaré par le client local',now);
        st.lastTicket=ticket;
        delete st.pending;
        return await save();
      }
      if(live && st.pending) {
        failUnless(st.pending.expires<=now,'Lot local réservé, attendre le retour du poste');
        // A lost client may already have sent the request. Never mark it received.
        record(st.pending.batch,0,0,'absent','Réservation expirée, réception inconnue',now);
        delete st.pending;
        result.expired=true;
        return await save();
      }
      if(local && st.pause>now) throw Error('Délai de reprise en cours');
      if(live && st.pause>now) return await save();
      if(action==='auto' && !changed && !Object.values(items).some(x=>x.checked!==deployment && !x.blocked && !(x.next>now))) return await save();
      const {urls,keyLocation,hashes}=await ixSource();
      const present=new Set(urls);
      result.total=urls.length;
      if(target) failUnless(present.has(target) || (!local && items[target]?.hash),'URL hors catalogue');
      if(local && target) failUnless(!items[target]?.blocked,'Article bloqué, vérifier le Publisher');
      if(changed) {
        st.deployment=deployment;
        for(const x of Object.values(items)) {
          if(x.blocked && x.reason==='verification') {x.blocked=false;x.count=0;}
        }
      }
      for(const url of urls) items[url] ||= {};
      const candidates=Object.keys(items).filter(url=>{
        const x=items[url];
        if(target) return url===target;
        return !x.blocked && x.checked!==deployment && !(x.next>now);
      }).sort((a,b)=>Number(!!items[a].hash)-Number(!!items[b].hash));
      const selected=candidates.slice(0,IX_BATCH);
      if(target && items[target].next>now && !items[target].blocked) throw Error('Délai de reprise en cours');
      if(target && items[target].blocked) Object.assign(items[target],{count:0,blocked:false});
      const batch=[];
      result.checked=selected.length;
      for(const url of selected) {
        const x=items[url];
        if(!present.has(url) && !x.hash) {delete items[url];continue;}
        let hash,same;
        try {({hash,same}=await ixCheck(url,present.has(url),x.hash,hashes?.get(url)));}
        catch {fail(url,'verification',null);continue;}
        if(same && (!target || local) && !x.force) {items[url]={hash,checked:deployment};continue;}
        const reason=hash==='deleted'?'suppression':target?'manuel':x.hash?'modification':'nouveau';
        batch.push({url,hash,reason});
      }
      if(!live) {
        result.wouldSubmit=batch.map(({url,reason})=>({url,reason}));
        return await save();
      }
      if(batch.length || (useHugo && selected.length)) {
        failUnless(await ixDeployment(env)===deployment && Date.now()<now+120000,'Déploiement modifié ou délai dépassé');
      }
      if(batch.length) {
        if(local) {
          if(receipt.expectedDeployment!==undefined) {
            failUnless(!batch.some(x=>receipt.sent.includes(x.url)),
              'Lot local déjà transmis durant cette synchronisation, arrêt avant envoi');
          }
          const ticket=crypto.randomUUID();
          const expires=Date.now()+15*60*1000;
          st.pending={ticket,expires,batch};
          result.reservation={ticket,expires,urls:batch.map(x=>x.url)};
          return await save();
        }
        let http=0, delay=0, retry='absent', message='Aucune réponse HTTP';
        let receivedAt=now;
        try {
          const response=await ixFetch(IX_ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},
            body:JSON.stringify({host:new URL(SITE).hostname,key:IX_KEY,keyLocation,urlList:batch.map(x=>x.url)})});
          http=response.status;
          receivedAt=Date.now();
          ({delay,retry}=retryInfo(response.headers.get('Retry-After'),receivedAt));
          if(http===200 || http===202) {
            message='Notification reçue';
            await response.body?.cancel();
          } else message=await responseDetail(response);
        } catch { /* Keep any HTTP status already received. */ }
        record(batch,http,delay,retry,message,receivedAt);
      }
      return await save();
    } catch(err) {
      if(live) await sql('UPDATE indexnow_state SET owner=NULL,expires=0,error=?,last_check=? WHERE id=1 AND owner=?',
        ixError(err),now,owner).run();
      throw err;
    }
  }
  function ixError(err) {
    return /^(Manifeste Hugo |Ticket |Reçu invalide|Lot local |Article bloqué|Lecture Pages HTTP|Production non|Clé publique|Sitemap HTTP|Volume du|Déploiement modifié|Traitement en|Délai de|URL hors|Envoi désactivé|Migration D1|Configuration Pages)/.test(err.message)?err.message:'Échec du contrôle IndexNow, vérifier D1, réseau et configuration';
  }
  async function ixHandle(request,env) {
    const page=()=>new Response(ixPage(),{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
      'X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
    if(request.method==='GET') return page();
    if(request.method!=='POST') return reply({error:'POST requis'},405);
    const reader=typeof env.INDEXNOW_READ_TOKEN==='string' && env.INDEXNOW_READ_TOKEN.length>=32 &&
      request.headers.get('Authorization')==='Bearer '+env.INDEXNOW_READ_TOKEN;
    const client=typeof env.INDEXNOW_LOCAL_TOKEN==='string' && env.INDEXNOW_LOCAL_TOKEN.length>=32 &&
      env.INDEXNOW_LOCAL_TOKEN!==env.INDEXNOW_TOKEN && env.INDEXNOW_LOCAL_TOKEN!==env.INDEXNOW_READ_TOKEN &&
      request.headers.get('Authorization')==='Bearer '+env.INDEXNOW_LOCAL_TOKEN;
    if(!client && !reader && (typeof env.INDEXNOW_TOKEN!=='string' || env.INDEXNOW_TOKEN.length<32 || request.headers.get('Authorization')!=='Bearer '+env.INDEXNOW_TOKEN))
      return reply({error:'Jeton refusé'},401);
    try {
      const input=await request.json();
      const {action,url}=input;
      if(client && !['status','preview','reserve','report'].includes(action)) return reply({error:'Accès local limité'},403);
      if(action==='reserve' || action==='report') {
        if(!client) return reply({error:'Jeton local requis'},403);
        if(action==='reserve' && url!==undefined && (typeof url!=='string' || !url.startsWith(SITE+'/posts/')))
          return reply({error:'URL article invalide'},400);
        return reply(await ixRun(env,action,action==='reserve'?url:'',input));
      }
      if(reader && action!=='status') return reply({error:'Lecture seule'},403);
      if(action==='status') {
        const row=await env.DB.prepare('SELECT * FROM indexnow_state WHERE id=1').first();
        const state=ixRead(row), entries=Object.entries(state.items);
        const history=(await env.DB.prepare('SELECT * FROM indexnow_events ORDER BY id DESC LIMIT 100').all()).results;
        if(client) return reply({version:VERSION,site:SITE,mode:env.INDEXNOW_MODE,dryRun:env.DRY_RUN!=='false',
          pause:state.pause||0,reservedUntil:state.pending?.expires||0,history});
        if(reader) return reply({version:VERSION,site:SITE,last:row.last_check,live:['live','local'].includes(env.INDEXNOW_MODE) && env.DRY_RUN==='false',
          error:!!row.error,total:entries.length,received:entries.filter(([,x])=>x.hash).length,
          waiting:entries.filter(([,x])=>x.checked!==state.deployment&&!x.blocked).length,
          blocked:entries.filter(([,x])=>x.blocked).length,
          history:history.map(({url,http,ts,attempts,status,reason})=>({url,http,ts,attempts,status,reason}))});
        return reply({mode:env.DRY_RUN==='false'?({local:'local',live:'live'}[env.INDEXNOW_MODE]||'simulation'):'simulation',last:row.last_check,error:row.error,
          deployment:state.deployment,total:entries.length,received:entries.filter(([,x])=>x.hash).length,
          waiting:entries.filter(([,x])=>x.checked!==state.deployment&&!x.blocked).length,
          blocked:entries.filter(([,x])=>x.blocked).map(([u])=>u),pause:state.pause,requests:state.requests||[],history});
      }
      if(!['preview','auto','manual'].includes(action)) return reply({error:'Action inconnue'},400);
      if(action==='manual' && (typeof url!=='string'||!url.startsWith(IX_SITE+'/posts/'))) return reply({error:'URL article requise'},400);
      return reply(await ixRun(env,action,action==='manual'?url:''));
    } catch(err) {return reply({error:ixError(err)},409);}
  }

  function ixPage() {
    return `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>IndexNow · KikeCorp</title><style>
  *{box-sizing:border-box}body{margin:0 auto;padding:32px 5%;max-width:1180px;background:#f2f6fa;color:#122c44;font:16px/1.5 system-ui}
  header{border-top:5px solid #09776c;padding-top:16px;color:#08665d;font-weight:700}h1{font-size:32px;margin:6px 0}
  section,form{padding:18px;border:1px solid #d5e0ea;border-radius:12px;background:white;margin:14px 0;overflow:auto}
  form,#cards{display:flex;gap:12px;flex-wrap:wrap}input,button{padding:12px;border-radius:7px;border:1px solid #aebeca;font:inherit}
  input{flex:1;min-width:0}button{background:#0d4767;color:white;cursor:pointer;border:none}button:hover{background:#116583}button:disabled{opacity:.55}
  #cards div{min-width:130px;flex:1;background:#e8f4f3;padding:14px;border-radius:9px}strong{display:block;font-size:26px}
  td,th{text-align:left;padding:10px;border-bottom:1px solid #e4ecf1;font-size:14px;overflow-wrap:anywhere}
  table{width:100%;border-collapse:collapse;min-width:720px}td:first-child{width:145px}#msg,#info{white-space:pre-wrap;overflow-wrap:anywhere}
  #msg{color:#8e4204}h2{font-size:18px}small{color:#416176}</style>
<header>KIKECORP &nbsp; / &nbsp; PUBLISHER</header><h1>Suivi IndexNow</h1>
<small>Les réponses 200 et 202 confirment la réception de la notification. L’indexation reste à vérifier dans Bing.</small>
<form id="auth"><input type="password" id="token" autocomplete="off" placeholder="Jeton IndexNow" aria-label="Jeton IndexNow" required><button>Actualiser</button></form>
<p id="msg" role="status"></p><main hidden>
<section><div id="cards"></div><p id="info"></p><button id="preview">Simuler le prochain lot</button> <button id="auto">Traiter le prochain lot</button></section>
<form id="send"><input type="url" required id="url" aria-label="URL de l’article" placeholder="${SITE}/posts/…/"><button id="manual">Signaler cette URL</button></form>
<section><h2>10 dernières requêtes IndexNow</h2><div id="requests"></div></section>
<section><h2>100 dernières opérations</h2><table><thead><tr><th>Heure de Paris</th><th>Article</th><th>Motif</th><th>HTTP</th><th>État</th><th>Essai</th></tr></thead><tbody></tbody></table></section></main>
<script>
  const el=s=>document.querySelector(s),date=t=>t?new Date(t).toLocaleString('fr-FR',{timeZone:'Europe/Paris'}):'—';
  async function call(action){
   const r=await fetch('/indexnow',{method:'POST',headers:{Authorization:'Bearer '+el('#token').value,'Content-Type':'application/json'},body:JSON.stringify({action,url:el('#url').value.trim()})});
   const data=await r.json();if(!r.ok)throw Error(data.error||'Erreur HTTP '+r.status);return data;
  }
  async function run(action){
   if(['manual','auto'].includes(action)&&!confirm('Confirmer l’envoi réel à IndexNow ?'))return;
   const buttons=document.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);
   el('#msg').textContent='Contrôle en cours…';let live=false;
   try{
   const result=action==='status'?null:await call(action);
   const s=await call('status');live=s.mode==='live';el('main').hidden=false;
   el('#cards').replaceChildren();
   for(const [label,n] of [['Mode',s.mode],['URL suivies',s.total],['Déjà reçues',s.received],['À vérifier',s.waiting],['Bloquées',s.blocked.length]]){
   const d=document.createElement('div'),v=document.createElement('strong');v.textContent=n;d.append(label,v);el('#cards').append(d)}
   el('#info').textContent=['Dernier contrôle réel · '+date(s.last),'Déploiement · '+(s.deployment||'—'),s.error,s.pause>Date.now()?'Reprise à partir du '+date(s.pause):'',...s.blocked].filter(Boolean).join('\\n');
   const log=el('#requests');
   log.replaceChildren();
   if(!s.requests?.length) log.textContent='Aucun détail enregistré depuis la mise à jour.';
   for(const r of s.requests||[]){
     const p=document.createElement('p');
     p.textContent=[date(r.ts),r.source||'worker',r.size+' URL','HTTP '+(r.http||'—'),'Retry-After · '+r.retry,
       r.until?'Fin de pause globale · '+date(r.until):'',r.message].filter(Boolean).join(' | ');
     log.append(p);
   }
   el('tbody').replaceChildren();
   for(const e of s.history){const tr=el('tbody').insertRow();for(const t of [date(e.ts),new URL(e.url).pathname,e.reason,e.http??'—',e.status,e.attempts])tr.insertCell().textContent=t;}
   el('#msg').textContent=action==='preview'?['Simulation · '+result.total+' articles au catalogue, lot de 6 maximum',...result.wouldSubmit.map(x=>x.reason+' · '+x.url),...result.events.map(x=>'Contrôle impossible · '+x.url)].join('\\n'):result?'Lot contrôlé · '+result.events.length+' événements enregistrés':'';
   }catch(e){el('#msg').textContent=e.message;el('main').hidden=true}
   finally{buttons.forEach(b=>b.disabled=false);el('#manual').disabled=el('#auto').disabled=!live}
  }
  el('#auth').onsubmit=e=>{e.preventDefault();run('status')};el('#send').onsubmit=e=>{e.preventDefault();run('manual')};
  for(const a of ['auto','preview'])el('#'+a).onclick=()=>run(a);
</script></html>`;
  }
  return {run:ixRun,handle:ixHandle};
}
