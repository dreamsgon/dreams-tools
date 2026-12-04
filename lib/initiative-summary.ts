import type {Token,Condition,Scene} from './model';
import {conditionAge,getInitiativeEntries,getInitiativeRound,getCurrentInitiativeEntry} from './initiative-tracker.ts';

// Match Avrae's public health bands; explicit unconscious/dead state takes precedence.
export function tokenHealth(token:Token):string {
 if(token.status==='dead')return 'Dead';
 if(token.status==='unconscious')return 'Unconscious';
 if(token.hp<=0)return token.zeroHpStatus==='unconscious'?'Unconscious':'Dead';
 const ratio=token.hp/token.maxHp;
 return ratio>=1?'Healthy':ratio>0.5?'Injured':ratio>0.15?'Bloodied':'Critical';
}
export function discordHpDisplay(token:Token):'exact'|'health'|'hidden' {
 if(token.discordHpDisplay==='hidden')return 'hidden';
 if(token.discordHpDisplay==='health')return 'health';
 const monster=token.rosterRole==='npc'||token.disposition==='enemy';
 if(token.discordHpDisplay!=='exact'&&monster)return 'health';
 if(!token.showHp||token.hpVisibility==='hide')return 'hidden';
 return 'exact';
}
// A user-entered name cannot close the code fence or inject additional summary rows.
export const plain=(value:string)=>value.replace(/[`\r\n\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
export type InitiativeRow={initiative:string;name:string;skipped:boolean;active:boolean;stats:string[];detail:string;kind?:'group'|'member'};
/**
 * The rows of an initiative post: what players may see, in turn order. A shared turn (initiative group) is listed the
 * way Avrae lists one: a `group` row with the group's name and initiative, then its visible tokens as `member` rows.
 * A group whose tokens are all hidden is left out, name and all.
 */
export function initiativeView(tokens:Token[],conditions:Condition[],scene?:Scene){
 const visibleToken=(t:Token)=>!t.hidden&&typeof t.initiative==='number'&&Number.isFinite(t.initiative);
 const entries=scene?getInitiativeEntries({...scene,tokens}):null;
 const current=scene?getCurrentInitiativeEntry(scene):null;
 const shown=(t:Token)=>t.showName&&t.nameVisibility!=='hide'?plain(t.name):'Unknown';
 const tokenRow=(t:Token,kind?:'member'):InitiativeRow=>{
  const hp=discordHpDisplay(t),stats:string[]=[];
  if(hp==='exact')stats.push(`${t.hp}/${t.maxHp} HP`);
  if(hp==='health')stats.push(tokenHealth(t));
  for(const [label,value,show] of [['AC',t.ac,t.showAc],['DC',t.dc,t.showDc],['PP',t.passivePerception,t.showPassivePerception],['Temp HP',t.tempHp,t.showTempHp]] as const){
   if(show&&typeof value==='number'&&Number.isFinite(value))stats.push(`${label} ${value}`);
  }
  const detail=t.showDiscordConditions?t.conditions.flatMap(id=>{const name=conditions.find(c=>c.id===id)?.name;if(!name)return [];const age=scene?conditionAge(t,id,getInitiativeRound(scene)):null;return [plain(name)+(age!==null?` (${age} rounds)`:'')];}).join(', '):'';
  const active=!!current?.tokens.some(token=>token.id===t.id)&&!t.skipInitiative;
  return {initiative:String(t.initiative),name:shown(t),skipped:!!t.skipInitiative,active,stats,detail,...(kind?{kind}:{})};
 };
 const rows:InitiativeRow[]=[];
 let currentLabel=current?'Hidden turn':'Not started';
 if(entries){
  for(const entry of entries){
   const members=entry.tokens.filter(visibleToken);
   if(!members.length)continue;
   const isCurrent=current?.id===entry.id,visibleCurrent=members.filter(t=>!t.skipInitiative);
   if(entry.id.startsWith('group:')){
    const active=isCurrent&&visibleCurrent.length>0;
    rows.push({initiative:String(entry.initiative),name:plain(entry.label),skipped:members.every(t=>t.skipInitiative),active,stats:[],detail:'',kind:'group'});
    for(const t of members)rows.push({...tokenRow(t,'member'),active:false});
    if(active)currentLabel=plain(entry.label);
   }else{
    rows.push(tokenRow(members[0]));
    if(isCurrent&&visibleCurrent.length)currentLabel=shown(members[0]);
   }
  }
 }else rows.push(...[...tokens].sort((a,b)=>(b.initiative??-Infinity)-(a.initiative??-Infinity)||a.name.localeCompare(b.name)).filter(visibleToken).map(t=>tokenRow(t)));
 if(!rows.length)throw Error('No visible tokens have initiative.');
 // Next is the next turn, so a group's members don't count on their own.
 const turns=rows.filter(r=>r.kind!=='member'),at=turns.findIndex(r=>r.active);
 const next=at>=0?turns.slice(at+1).concat(turns.slice(0,at)).find(r=>!r.active&&!r.skipped)?.name??null:null;
 return {round:scene?getInitiativeRound(scene):null,current:currentLabel,next,rows};
}
export function initiativeSummary(sceneName:string,tokens:Token[],conditions:Condition[],scene?:Scene):string {
 const view=initiativeView(tokens,conditions,scene);
 const width=Math.max(...view.rows.filter(r=>r.kind!=='member').map(r=>r.initiative.length));
 const info=(r:InitiativeRow)=>`${r.stats.length?' <'+r.stats.join(' | ')+'>':''}${r.detail?' ['+r.detail+']':''}`;
 const lines=view.rows.map(r=>{
  const name=r.name+(r.skipped?' (skipped)':'')+info(r);
  if(r.kind==='member')return `${' '.repeat(width+2)}- ${name}`;
  return `${r.initiative.padStart(width)}: ${r.active?'▶ ':''}${name}`;
 });
 const tracking=scene?`Round ${view.round} | Current: ${view.current}\n`:'';
 return '```text\n'+plain(sceneName)+' — Initiative\n'+tracking+lines.join('\n')+'\n```';
}
