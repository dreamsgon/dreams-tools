"use client";
import {useRef,useState} from 'react';
import {ChevronLeft,ChevronRight,EyeOff} from 'lucide-react';
import type {Scene,Workspace} from '@/lib/model';
import {api} from '@/lib/api';
import {mapDiscordMessage} from '@/lib/map-discord-message';
import {advanceInitiative,getCurrentInitiativeEntry,getInitiativeEntries,getInitiativeRound,isInitiativeEntryActive} from '@/lib/initiative-tracker';
import {sceneInitials} from '@/lib/token-initials';
import TokenFace from './token-face';
import './map-initiative.css';
export function InitiativeField({value,label,onCommit,className}:{value:number|null|undefined;label:string;onCommit:(value:number|null)=>void;className?:string}){
 const [draft,setDraft]=useState<string|null>(null);
 return <input className={className} style={className?undefined:{width:82,minWidth:0,flexShrink:0}} title={label} placeholder="—" aria-label={label} inputMode="decimal" value={draft??value??''} onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}} onBlur={()=>{if(draft===null)return;const n=draft.trim()===''?null:Number(draft);if(n===null||(Number.isFinite(n)&&Math.abs(n)<=1000000))onCommit(n);setDraft(null);}}/>;
}
export default function MapInitiative({workspace,scene,campaignId,update,save,onSelect}:{workspace?:Workspace;scene:Scene;campaignId:string|null;update:(change:(scene:Scene)=>void)=>void;save?:()=>void|Promise<unknown>;onSelect?:(tokenId:string)=>void}){
 const [status,setStatus]=useState(''),[posting,setPosting]=useState(false);
 const sending=useRef(false);
 const entries=getInitiativeEntries(scene),current=getCurrentInitiativeEntry(scene),round=getInitiativeRound(scene);
 const rolled=entries.filter(e=>e.initiative!==null),unrolled=entries.filter(e=>e.initiative===null);
 const active=entries.filter(isInitiativeEntryActive),eligible=active.length>0;
 const at=current?active.findIndex(e=>e.id===current.id):-1;
 const next=at>=0&&active.length>1?active[(at+1)%active.length]:null;
 const initials=sceneInitials(scene.tokens.filter(t=>!t.pieceOf));
 let preview='Set initiative for at least one visible token.';
 if(workspace&&campaignId){try{preview=mapDiscordMessage(workspace,{kind:'initiative',sceneId:scene.id,campaignId}).content;}catch(error){preview=(error as Error).message;}}
 async function send(action:'post'|'update',direction?:-1|1){
  if(sending.current)return;sending.current=true;setPosting(true);setStatus('');
  try{
   if(direction)update(s=>advanceInitiative(s,direction));
   if(direction&&!scene.initiativeLiveDiscord)return;
   if(!save||await save()===false)throw Error('Save this scene successfully before posting initiative.');
   await api('/api/discord/message',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'initiative',action,sceneId:scene.id,campaignId})});
   setStatus(action==='update'?'Initiative message updated in Discord.':'Initiative posted to Discord.');
  }catch(e){setStatus((e as Error).message);}finally{sending.current=false;setPosting(false);}
 }
 return <section className="map-initiative" aria-label="Initiative tracker">
  <div className="initiative-turn-bar">
   <div className="initiative-round"><small>Round</small><strong>{round}</strong></div>
   <div className="initiative-now" aria-live="polite"><small>{current?'Now':'Turn'}</small><strong>{current?current.label:'Not started'}</strong>{next&&<small className="initiative-next">Next: {next.label}</small>}</div>
   <div className="initiative-actions">
    <button type="button" aria-label="Previous turn" title="Previous turn" disabled={!eligible||posting||!current} onClick={()=>void send('update',-1)}><ChevronLeft size={16} aria-hidden="true"/></button>
    <button type="button" className="primary" disabled={!eligible||posting} onClick={()=>void send('update',1)}>{current?'Next':'Start'}<ChevronRight size={16} aria-hidden="true"/></button>
   </div>
  </div>
  {rolled.length>0?<ol className="initiative-order" aria-label="Turn order">
   {rolled.map(entry=>{const isCurrent=current?.id===entry.id,skipped=!isInitiativeEntryActive(entry),lead=entry.tokens[0],group=entry.id.startsWith('group:');
    const face=(t:typeof lead)=>workspace&&<TokenFace token={t} workspace={workspace} campaignId={campaignId} initials={initials.get(t.id)??''} size={group?22:24}/>;
    const hidden=(hide:boolean)=>hide&&<EyeOff size={14} aria-label="Hidden from players" className="initiative-order-hidden"/>;
    const select=(t:typeof lead,body:React.ReactNode,className:string)=>onSelect?<button type="button" className={className} title={`Select ${t.name||'token'}`} onClick={()=>onSelect(t.id)}>{body}</button>:<div className={className}>{body}</div>;
    const rowClass=`initiative-order-row${isCurrent?' is-current':''}${skipped?' is-skipped':''}${group?' is-group':''}`;
    if(!group)return <li key={entry.id} className={rowClass} aria-current={isCurrent?'step':undefined}>
     {select(lead,<><span className="initiative-order-value">{entry.initiative}</span>{workspace&&<span className="initiative-order-faces">{face(lead)}</span>}<span className="initiative-order-name"><strong>{entry.label||'Unnamed token'}</strong></span>{hidden(!!lead.hidden)}{skipped&&<span className="initiative-order-tag">Skip</span>}</>,'initiative-order-button')}
    </li>;
    // A shared turn, listed like Avrae: the group's line with its initiative, then each member under it.
    return <li key={entry.id} className={rowClass} aria-current={isCurrent?'step':undefined}>
     <div className="initiative-order-button initiative-order-group-head"><span className="initiative-order-value">{entry.initiative}</span><span className="initiative-order-name"><strong>{entry.label}</strong><small>Group · {entry.tokens.length} {entry.tokens.length===1?'member':'members'}</small></span>{hidden(entry.tokens.every(t=>t.hidden))}{skipped&&<span className="initiative-order-tag">Skip</span>}</div>
     <ul className="initiative-order-members" aria-label={`${entry.label} members`}>{entry.tokens.map(t=><li key={t.id} className={t.skipInitiative?'is-skipped':undefined}>
      {select(t,<>{face(t)}<span className="initiative-order-name"><strong>{t.name||'Unnamed token'}</strong></span>{hidden(!!t.hidden)}{t.skipInitiative&&<span className="initiative-order-tag">Skip</span>}<span className="initiative-order-member-roll" title="Own roll">{t.initiative??'—'}</span></>,'initiative-order-member')}
     </li>)}</ul>
    </li>;})}
  </ol>:<p className="initiative-empty">Type a roll in a token&rsquo;s Init box and it joins the turn order here.</p>}
  {unrolled.length>0&&rolled.length>0&&<p className="initiative-unrolled"><span>No roll yet:</span> {unrolled.map(e=>e.label||'Unnamed token').join(', ')}</p>}
  <details><summary>Post to Discord</summary>{!campaignId&&<p>Move this scene into a campaign to post its initiative to Discord.</p>}
  <button type="button" disabled={!campaignId||posting} onClick={()=>void send('post')}>{posting?'Posting…':'Post initiative to Discord'}</button>
  <label className="initiative-live"><input type="checkbox" checked={scene.initiativeLiveDiscord??false} disabled={!campaignId||posting} onChange={e=>update(s=>{s.initiativeLiveDiscord=e.target.checked;})}/>Update the same message on Previous / Next</label><p>Post once, then turn on updates. Changing the campaign or Discord destination needs a new post.</p>
  <strong className="initiative-preview-label">Preview</strong><pre className="initiative-preview">{preview}</pre></details>{status&&<p role="status">{status}</p>}
 </section>;
}
