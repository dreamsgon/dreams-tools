import type {Scene, Token} from './model.ts';

export type InitiativeEntry = {id:string;label:string;tokens:Token[];initiative:number|null};
export const getInitiativeRound = (scene:Scene) => scene.initiativeState?.round ?? 1;
const finiteInitiative = (token:Token) => typeof token.initiative === 'number' && Number.isFinite(token.initiative);
export function getInitiativeEntries(scene:Scene):InitiativeEntry[] {
 const entries=new Map<string,InitiativeEntry>();
 for(const token of scene.tokens){
  const group=token.initiativeGroup?.trim(),id=group?`group:${group}`:token.id;
  let entry=entries.get(id);
  if(!entry){entry={id,label:group||token.name,tokens:[],initiative:null};entries.set(id,entry);}
  entry.tokens.push(token);
  if(finiteInitiative(token))entry.initiative=Math.max(entry.initiative??-Infinity,token.initiative!);
 }
 const byValue=(a:InitiativeEntry,b:InitiativeEntry)=>(b.initiative??-Infinity)-(a.initiative??-Infinity)||a.label.localeCompare(b.label);
 const saved=scene.initiativeState?.order??[];
 const all=[...entries.values()];
 if(!saved.length)return all.sort(byValue);
 // A manual order keeps its turns where the GM put them. Turns it doesn't name yet (a new token, or one whose
 // roll changed, see syncInitiativeOrder) slot in by their roll: before the first placed turn that rolled lower.
 const at=new Map(saved.map((id,index)=>[id,index]));
 const placed=all.filter(e=>at.has(e.id)).sort((a,b)=>at.get(a.id)!-at.get(b.id)!);
 for(const entry of all.filter(e=>!at.has(e.id)).sort(byValue)){
  const index=entry.initiative===null?-1:placed.findIndex(p=>(p.initiative??-Infinity)<entry.initiative!);
  placed.splice(index<0?placed.length:index,0,entry);
 }
 return placed;
}
export const isInitiativeEntryActive = (entry:InitiativeEntry) => entry.initiative!==null&&entry.tokens.some(t=>!t.skipInitiative);
export function getCurrentInitiativeEntry(scene:Scene):InitiativeEntry|null {
 return getInitiativeEntries(scene).find(e=>e.id===scene.initiativeState?.currentId&&isInitiativeEntryActive(e))??null;
}
export function advanceInitiative(scene:Scene,direction:1|-1) {
 const entries=getInitiativeEntries(scene).filter(isInitiativeEntryActive),round=getInitiativeRound(scene);
 const state=scene.initiativeState??={round,currentId:null,order:[]};
 if(!entries.length){state.currentId=null;return;}
 const index=entries.findIndex(e=>e.id===state.currentId);
 if(index<0){state.currentId=entries[direction===1?0:entries.length-1].id;return;}
 const next=index+direction;
 if(next>=entries.length)state.round++;
 if(next<0){if(state.round===1)return;state.round--;}
 state.currentId=entries[(next+entries.length)%entries.length].id;
}
export function reorderInitiative(scene:Scene,fromId:string,toId:string) {
 const ids=getInitiativeEntries(scene).map(e=>e.id),from=ids.indexOf(fromId),to=ids.indexOf(toId);
 if(from<0||to<0||from===to)return;
 ids.splice(from,1);ids.splice(to,0,fromId);
 const state=scene.initiativeState??={round:1,currentId:null,order:[]};state.order=ids;
}
const cleanGroup = (group?:string|null) => group?.trim()||undefined;
const remapState = (scene:Scene,before:string[],map:(id:string)=>string|null) => {
 const state=scene.initiativeState;if(!state)return;
 if(state.order.length){const next:string[]=[];for(const id of before){const m=map(id);if(m&&!next.includes(m))next.push(m);}state.order=next;}
 if(state.currentId){const m=map(state.currentId);state.currentId=m;}
};
/** Join (or leave, with an empty group) an initiative group, keeping order and currentId ids valid. */
export function setTokenInitiativeGroup(scene:Scene,tokenId:string,group:string|null|undefined) {
 const token=scene.tokens.find(t=>t.id===tokenId);if(!token)return;
 const next=cleanGroup(group),prev=cleanGroup(token.initiativeGroup);
 if(next===prev)return;
 const before=getInitiativeEntries(scene).map(e=>e.id);
 if(next)token.initiativeGroup=next;else delete token.initiativeGroup;
 const after=new Set(getInitiativeEntries(scene).map(e=>e.id));
 const oldId=prev?`group:${prev}`:token.id,newId=next?`group:${next}`:token.id;
 const ids:string[]=[];
 for(const id of before){
  ids.push(id);
  // a token leaving a group lands just after that group's slot
  if(id===oldId&&oldId!==newId&&after.has(newId)&&!before.includes(newId))ids.push(newId);
 }
 remapState(scene,ids,id=>{
  if(id===oldId&&!after.has(oldId))return after.has(newId)?newId:null;
  return after.has(id)?id:null;
 });
 const state=scene.initiativeState;
 if(state?.currentId&&!after.has(state.currentId))state.currentId=null;
}
/** Rename a group on all members; merges into an existing group of the same name. */
export function renameInitiativeGroup(scene:Scene,oldName:string,newName:string) {
 const from=cleanGroup(oldName),to=cleanGroup(newName);
 if(!from||!to||from===to)return;
 const members=scene.tokens.filter(t=>cleanGroup(t.initiativeGroup)===from);
 if(!members.length)return;
 const before=getInitiativeEntries(scene).map(e=>e.id);
 for(const t of members)t.initiativeGroup=to;
 const oldId=`group:${from}`,newId=`group:${to}`;
 remapState(scene,before,id=>id===oldId?newId:id);
}
/**
 * A changed roll re-places its turn: its id leaves the manual order, so getInitiativeEntries slots it in by the new
 * number instead of leaving it where the old number (or a drag) put it. Turns whose roll didn't change stay put.
 */
export function syncInitiativeOrder(scene:Scene,previousScene:Scene|undefined) {
 const state=scene.initiativeState;
 if(!previousScene||!state?.order.length)return;
 const was=new Map(previousScene.tokens.map(t=>[t.id,t.initiative??null]));
 const rerolled=new Set(scene.tokens.filter(t=>was.has(t.id)&&was.get(t.id)!==(t.initiative??null)).map(t=>t.id));
 if(!rerolled.size)return;
 // Only the roll that changed moves; joining or leaving a group keeps its place (setTokenInitiativeGroup).
 const changed=new Set(getInitiativeEntries(scene).filter(e=>e.tokens.some(t=>rerolled.has(t.id))).map(e=>e.id));
 if(changed.size)state.order=state.order.filter(id=>!changed.has(id));
}
/** Only observed additions receive a timestamp; legacy conditions keep unknown ages. */
export function syncConditionRounds(scene:Scene,previousScene:Scene|undefined) {
 const round=getInitiativeRound(scene);
 for(const token of scene.tokens){
  const before=previousScene?.tokens.find(t=>t.id===token.id),starts:Record<string,number>={};
  for(const id of token.conditions){
   const existing=token.conditionRounds?.[id];
   if(existing!==undefined)starts[id]=existing;
   else if(previousScene&&!before?.conditions.includes(id))starts[id]=round;
  }
  if(Object.keys(starts).length)token.conditionRounds=starts;else delete token.conditionRounds;
 }
}
export function conditionAge(token:Token,conditionId:string,round:number):number|null {
 const start=token.conditionRounds?.[conditionId];
 return token.conditions.includes(conditionId)&&start!==undefined?Math.max(0,round-start):null;
}
