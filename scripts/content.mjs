import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
export const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const read=name=>JSON.parse(fs.readFileSync(path.join(root,'content',name),'utf8'));
function editorialDate(value, field, today){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)){
  throw new Error('Invalid '+field);
 }
 const date=new Date(value+'T00:00:00Z');
 if(!Number.isFinite(+date)||date.toISOString().slice(0,10)!==value||value>today){
  throw new Error('Invalid or future '+field);
 }
 return value;
}
export function researchUpdates(archive,snapshotDate,today=new Date().toISOString().slice(0,10)){
 editorialDate(snapshotDate,'comprehensive snapshot date',today);
 if(!fs.existsSync(archive))return [];
 return fs.readdirSync(archive).filter(name=>name.endsWith('.json')).map(name=>{
  const {proposal,changes}=JSON.parse(fs.readFileSync(path.join(archive,name),'utf8'));
  if(name!==proposal?.id+'.json'||!Array.isArray(changes)||!changes.length){
   throw new Error('Invalid research archive: '+name);
  }
  const coverageFrom=editorialDate(proposal.coverage?.from,'coverage start',today);
  const coverageThrough=editorialDate(proposal.coverage?.through,'coverage end',today);
  const created=editorialDate(proposal.created_at?.slice(0,10),'proposal date',today);
  if(coverageFrom>coverageThrough||coverageThrough>created)throw new Error('Invalid research coverage interval');
  return {id:proposal.id,coverageFrom,coverageThrough,summary:proposal.summary,
   targets:[...new Set(changes.map(change=>change.target))]};
 }).sort((a,b)=>b.coverageThrough.localeCompare(a.coverageThrough,'en')||a.id.localeCompare(b.id,'en'));
}
export function loadContent(){
 const base=read('taxonomy-base.json');
 const extra=fs.readdirSync(path.join(root,'content')).filter(n=>/^enrichment-.+\.json$/.test(n)).sort().flatMap(read);
 const map=new Map(extra.map(t=>[t.id,t]));
 if(map.size!==extra.length)throw new Error('Duplicate topic enrichment IDs');
 const topics=[];
 function walk(n,facet,ancestors){if(n.children)n.children.forEach(c=>walk(c,facet,[...ancestors,n.name]));else {if(!map.has(n.id))throw new Error('Missing enrichment: '+n.id);topics.push({...n,...map.get(n.id),name:n.name,detail:n.detail,path:ancestors,facet});}}
 base.tree.forEach((n,i)=>walk(n,i+1,[]));
 const meta=read('metadata.json');
 const updates=researchUpdates(path.join(root,'research/archive'),meta.snapshot_date);
 const topicCoverage=new Map();
 for(const update of updates){
  for(const target of update.targets){
   if(!topicCoverage.has(target))topicCoverage.set(target,update.coverageThrough);
  }
 }
 for(const topic of topics){
  if(topicCoverage.has(topic.id))topic.researchCoverageThrough=topicCoverage.get(topic.id);
 }
 const auditPath=path.join(root,'content/link-checks.json');
 const audit=fs.existsSync(auditPath)?JSON.parse(fs.readFileSync(auditPath,'utf8')):null;
 return {tree:base.tree,topics,glossary:read('glossary.json'),history:read('history-base.json'),...read('learning.json'),meta,updated:meta.snapshot_date,
 recentResearchUpdates:updates.slice(0,5),
 linkAudit:audit?{finished_at:audit.finished_at,counts:audit.counts}:null,
 linkChecks:Object.fromEntries((audit?.results||[]).map(r=>[r.url,{checked_at:r.checked_at,state:r.state,http_status:r.http_status,final_url:r.final_url}]))};
}
export function referenceURLs(d){return [...new Set([...d.topics.flatMap(t=>t.refs.map(r=>r.url)),...d.frontiers.flatMap(f=>f.refs.map(r=>r.url)),...d.history.nodes.flatMap(n=>n.refs.map(k=>d.history.sources[k]))])].sort();}
