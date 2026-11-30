 'use strict';
const crypto=require('node:crypto');
const collectLocalVectorKeys=(node,out=new Set(),seen=new Set(),depth=0)=>{
 if(depth>8||node==null)return out;
 if(typeof node==='string'){if(node.startsWith('libra:v1:local-vector:'))out.add(node);return out;}
 if(typeof node!=='object'||seen.has(node))return out;
 seen.add(node);
 if(Array.isArray(node)){for(const item of node.slice(0,2048))collectLocalVectorKeys(item,out,seen,depth+1);return out;}
 for(const value of Object.values(node).slice(0,1200))collectLocalVectorKeys(value,out,seen,depth+1);
 return out;
};
module.exports=({repositories,canStart,onDeleted})=>{
 const plans=new Map();let busy=false;
 const fail=code=>{throw Object.assign(Error(code),{statusCode:409});};
 const inventory=scopeKey=>{
  const prefix='libra:v1:scope:'+scopeKey+':';
  const pluginRows=repositories.libra.list('plugin',prefix).records
   .filter(row=>!row.tombstone);
  const ownedLocalVectorKeys=new Set();
  for(const row of pluginRows){
   if(!/(?:^|:)(?:vector|predecessor-vector):/.test(row.key))continue;
   try{
    let value=repositories.libra.get(row.space,row.key).value;
    if(typeof value==='string')value=JSON.parse(value);
    if(value&&typeof value==='object')collectLocalVectorKeys(value,ownedLocalVectorKeys);
   }catch(_){}
  }
  const otherReferencedLocalKeys=new Set();
  if(ownedLocalVectorKeys.size>0){
   const allVectorRows=repositories.libra.list('plugin','libra:v1:scope:').records
    .filter(row=>!row.tombstone&&!row.key.startsWith(prefix)&&/(?:^|:)(?:vector|predecessor-vector):/.test(row.key));
   for(const row of allVectorRows){
    try{
     let value=repositories.libra.get(row.space,row.key).value;
     if(typeof value==='string')value=JSON.parse(value);
     if(value&&typeof value==='object')collectLocalVectorKeys(value,otherReferencedLocalKeys);
    }catch(_){}
   }
  }
  const localVectorRows=[];
  for(const localKey of ownedLocalVectorKeys){
   if(otherReferencedLocalKeys.has(localKey))continue;
   const entry=repositories.libra.get('local',localKey);
   if(entry?.exists&&!entry.tombstone){
    localVectorRows.push({space:'local',key:localKey,revision:entry.revision,digest:entry.digest,tombstone:false,updatedAt:entry.updatedAt});
   }
  }
  return [...pluginRows,...localVectorRows].sort((a,b)=>(a.space+'\n'+a.key).localeCompare(b.space+'\n'+b.key));
 };
 const digest=rows=>crypto.createHash('sha256').update(JSON.stringify(rows.map(r=>[r.space,r.key]))).digest('hex');
 return async(principal,action,body,requestScopeId)=>{
  if(principal?.namespace!=='libra')throw Object.assign(Error('owner_scope_delete_forbidden'),{statusCode:403});
  const scopeId=String(requestScopeId||body?.scopeKey||'');
  if(!scopeId||scopeId.length>1200||/[\r\n\0]/.test(scopeId))fail('owner_scope_delete_scope_id_required');
  if(action==='plan'){
   const scopeKey=String(body.scopeKey||'');
   if(!scopeKey||scopeKey.length>512||/[\r\n\0]/.test(scopeKey))fail('owner_scope_delete_scope_invalid');
   const rows=inventory(scopeKey);
   const plan={planId:crypto.randomUUID(),scopeId,scopeKey,namespace:'libra',count:rows.filter(r=>!r.tombstone).length,records:rows.length,fingerprint:digest(rows),expiresAt:Date.now()+120000};
   for(const [id,p] of plans)if(p.expiresAt<Date.now())plans.delete(id);
   plans.set(plan.planId,plan);return plan;
  }
  if(action!=='execute')fail('owner_scope_delete_action_invalid');
  const plan=plans.get(String(body.planId));
  if(!plan||plan.expiresAt<Date.now()||body.scopeKey!==plan.scopeKey)fail('owner_scope_delete_plan_stale');
  if(busy||!canStart())fail('owner_scope_delete_busy');
  busy=true;
  try{
   const rows=inventory(plan.scopeKey);
   const batch=repositories.libra.applyDirectScopeCleanup(rows.map(r=>({kind:'remove',space:r.space,key:r.key})),{operationId:'scope-delete:'+plan.planId});
   try{onDeleted?.(plan.scopeKey);}catch(_){}
   plans.delete(plan.planId);
   return {ok:true,durable:true,verified:true,scopeId:plan.scopeId,scopeKey:plan.scopeKey,deleted:batch.receipts.length,backupId:'direct',reloadRequired:false};
  }finally{busy=false;}
 };
};
