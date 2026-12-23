import worker from './worker.js';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const page=await worker.fetch(new Request('https://worker.example/indexnow'),{INDEXNOW_SITE:'https://example.org',INDEXNOW_KEY:'example123456789',INDEXNOW_READ_TOKEN:'r'.repeat(48),INDEXNOW_MODE:'preview'});
assert.equal(page.headers.get('Cache-Control'),'no-store');
const script=(await page.text()).match(/<script>([\s\S]*?)<\/script>/)[1];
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
   return {ok:true,json:async()=>({mode,total:2,blocked:[],history:[{url:'https://example.org/posts/test/'}],events:[],wouldSubmit:[{url:'plex',reason:'test'}]})};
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
