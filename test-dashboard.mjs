import worker from './worker.js';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const page=await worker.fetch(new Request('https://worker.example/indexnow'),{INDEXNOW_SITE:'https://example.org',INDEXNOW_KEY:'example123456789',INDEXNOW_READ_TOKEN:'r'.repeat(48),INDEXNOW_MODE:'preview'});
assert.equal(page.headers.get('Cache-Control'),'no-store');
// Extract the single inline script from our own fixed Worker test fixture.
function dashboardScript(html) {
  const lines = html.split('\n');
  const start = [], end = [];
  for (const [i, line] of lines.entries()) {
    const marker = line.trim().toLowerCase();
    if (marker === '<script>') start.push(i);
    if (marker === '</script></html>' || marker === '</script>') end.push(i);
  }
  assert.equal(start.length, 1, 'Expected one dashboard script opening line');
  assert.equal(end.length, 1, 'Expected one dashboard script closing line');
  assert(end[0] > start[0] + 1, 'Expected a non-empty script');
  return lines.slice(start[0] + 1, end[0]).join('\n');
}
const script = dashboardScript(await page.text());
assert.equal(dashboardScript('<SCRIPT>\nexample\n</ScRiPt>'), 'example');
assert.throws(() => dashboardScript('<script>\na\n</script>\n<SCRIPT>\nb\n</SCRIPT>'), assert.AssertionError);
assert.throws(() => dashboardScript('<script>\na'), assert.AssertionError);
const node=()=>({append(){},replaceChildren(){},insertRow(){return {insertCell:node}},value:'example'});
const buttons=['#auto','#preview','#manual'].map(s=>[s,node()]);
const nodes=Object.fromEntries(buttons);
const el=s=>nodes[s]??=node();
const actions=[];
let mode='simulation',approved=false;
const context=vm.createContext({URL,
 document:{querySelector:el,querySelectorAll:()=>buttons.map(([,b])=>b),createElement:node},
 confirm:()=>approved,
 fetch:async(path,options)=>{
   assert.equal(path,'/indexnow');assert.equal(options.headers.Authorization,'Bearer example');
   actions.push(JSON.parse(options.body).action);
   return {ok:true,json:async()=>({mode,requests:[{http:429,size:1,retry:'absent',message:'Slow down'}],total:2,blocked:[],history:[{url:'https://example.org/posts/test/'}],events:[],wouldSubmit:[{url:'plex',reason:'test'}]})};
 }
});
vm.runInContext(script,context);
const click=a=>vm.runInContext("run('"+a+"')",context);
await click('status');assert(el('#manual').disabled && el('#auto').disabled);
await click('preview');assert.match(el('#msg').textContent,/plex/);
mode='live';await click('status');assert(!el('#manual').disabled);
await click('manual');assert(!actions.includes('manual'));
approved=true;await click('manual');assert(actions.includes('manual'));
console.log('Dashboard · logique simulation, confirmation et requêtes OK (DOM simulé)');
