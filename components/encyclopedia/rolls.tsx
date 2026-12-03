"use client";
import {createContext,useContext,useEffect,useRef,useState} from "react";
import {Dices,X,RotateCcw,Send,Check} from "lucide-react";
import {describeParts,type rollDice,type RollMode} from "@/lib/rolls";
import {rollWithMode} from "@/lib/encyclopedia/roll-mode";
import {announceRoll,markLocalRoll,recordLocalRoll} from "@/lib/local-roll-log";
import type {TableRoll} from "@/lib/encyclopedia/tables";
import type {TableResult} from "@/lib/encyclopedia/discord-table";
import {addBonus,askRoll,noteLabel} from "@/lib/roll-dialog";
import {throwOwnDice} from "@/lib/dice-throw";
import {bonusPart,partsSummary,rollParts,withPartBonus,type ActionPart,type ActionPartAsk,type Outcome} from "@/lib/roll-action";

/** A random table rolled from a page: what came up, how to roll it again, and what to post to Discord. */
export type TableRollShown={title:string;roll:TableRoll;again:()=>void;result:TableResult};
export type RollResult={id:number;title:string;formula:string;total:number;detail:string;at:number;/** Success or fail against a target the sheet set. */outcome?:{ok:boolean;text:string};/** How to work out the outcome again, for Roll again. */judge?:RollOptions['outcome'];table?:TableRollShown;logId?:string;base?:string;mode?:RollMode;/** Rolled and sent on the server: where it went, and how to roll it again. */server?:{note:string;again:()=>void};/** What the roll does, shown under the result and sent to Discord. */description?:string;/** An action: every part's result (Attack, Damage…). total and formula are then the first part's. */parts?:ActionPart[];/** How to roll the action again. */action?:{parts:ActionPartAsk[];outcomes?:ActionOptions['outcomes']}};
const EVENT="encyclopedia-roll";
/** Pages listen for this to mark the row that came up in a table shown on them. */
export const TABLE_ROLL_EVENT="encyclopedia-table-roll";
let sequence=0;

/** "14 + 5" or "(5, 4) + 3": each dice group in brackets when it has more than one die. Dropped, exploding, success and plus/minus dice read as described in lib/rolls. */
export function rollDetail(parts:ReturnType<typeof rollDice>["parts"]){return describeParts(parts);}
export type RollOptions={
  /** Roll twice and keep the higher or lower: advantage on a single d20, otherwise the whole formula twice. */
  mode?:RollMode;
  /** Also add the roll to the per-browser roll log (the one Maptable shows). */
  log?:boolean;
  /** Works out Success or Fail from the total (a sheet roll with a target). */
  outcome?:(total:number)=>{ok:boolean;text:string}|null;
  /** What the roll does, like a feature's effect: shown in the roll dialog, under the result and on Discord. */
  description?:string;
};
export type ActionOptions={log?:boolean;description?:string;/** Success or Fail for a part with a target. */outcomes?:(part:number,total:number)=>Outcome|null|undefined;mode?:RollMode};
/**
 * Asks about the roll in the roll dialog (bonus, Advantage, a note), then rolls it and shows the result card. Resolves
 * to the roll, or null when the dialog was cancelled. Rolls never change the encyclopedia.
 */
export async function rollInline(title:string,formula:string,options:RollOptions={}):Promise<RollResult|null>{
 const choice=await askRoll({title,formula,mode:options.mode,twice:true,...(options.description?{description:options.description}:{})});
 if(!choice)return null;
 return rollNow(noteLabel(title,choice.note),addBonus(formula,choice.bonus),{...options,mode:choice.mode,description:choice.description});
}

/**
 * An action: asks once in the roll dialog, then rolls every part together (like Attack and Damage) and shows one card
 * with each result and the description. Advantage applies to the d20 part. Null when the dialog was cancelled.
 */
export async function rollActionInline(title:string,parts:ActionPartAsk[],options:ActionOptions={}):Promise<RollResult|null>{
 if(parts.length<2)return parts[0]?rollInline(title,parts[0].formula,{mode:options.mode,log:options.log,description:options.description,...(options.outcomes?{outcome:(t:number)=>options.outcomes!(0,t)??null}:{})}):null;
 const choice=await askRoll({title,formula:parts[0].formula,mode:options.mode,parts,...(options.description?{description:options.description}:{})});
 if(!choice)return null;
 return rollActionNow(noteLabel(title,choice.note),withPartBonus(parts,choice.bonus,choice.bonusTo??bonusPart(parts)),{...options,mode:choice.mode,description:choice.description});
}
/** Rolls an action straight away (Roll again, or after the dialog): each part goes in the roll log as its own line. */
export function rollActionNow(title:string,parts:ActionPartAsk[],options:ActionOptions={}){
 const {parts:done,rolled}=rollParts(parts,options.mode,Math.random,options.outcomes);
 let logId:string|undefined;
 done.forEach((p,i)=>{const entry={label:`${title} · ${p.name}`,total:p.total,breakdown:rolled[i].breakdown,formula:p.formula,...(p.outcome?{outcome:p.outcome.text}:{})};
  if(options.log){const l=recordLocalRoll(entry);logId??=l?.id;}else announceRoll(entry);});
 const first=done[0],description=options.description?.trim();
 const result:RollResult={id:++sequence,title,formula:first.formula,total:first.total,detail:partsSummary(done),at:Date.now(),parts:done,action:{parts,...(options.outcomes?{outcomes:options.outcomes}:{})},...(options.mode&&options.mode!=='normal'?{mode:options.mode}:{}),...(description?{description}:{}),...(logId?{logId}:{})};
 void throwOwnDice(rolled.flatMap(r=>r.dice)).then(()=>window.dispatchEvent(new CustomEvent<RollResult>(EVENT,{detail:result})));return result;
}
/** Rolls a formula straight away (Roll again, or after the dialog). The dice roll across the screen first when 3D dice are on. */
export function rollNow(title:string,formula:string,options:RollOptions={}){
 const rolled=rollWithMode(formula,options.mode),{mode,total,detail}=rolled;
 const logged=options.log?recordLocalRoll({label:title,total,breakdown:rolled.breakdown,formula:rolled.formula}):undefined;
 // Rolls that skip the log (statblock and page chips) still reach the dice link.
 if(!logged)announceRoll({label:title,total,breakdown:rolled.breakdown,formula:rolled.formula});
 const outcome=options.outcome?.(total)??undefined;
 const description=options.description?.trim();
 const result:RollResult={id:++sequence,title,formula:rolled.formula,total,detail,at:Date.now(),base:formula,...(description?{description}:{}),...(outcome?{outcome}:{}),...(options.outcome?{judge:options.outcome}:{}),...(mode?{mode}:{}),...(logged?{logId:logged.id}:{})};
 void throwOwnDice(rolled.dice).then(()=>window.dispatchEvent(new CustomEvent<RollResult>(EVENT,{detail:result})));return result;
}

/** Shows a roll the server made (a player's roll from their sheet). `note` says where it went; Roll again runs `again`. */
export function showServerRoll(r:{mode?:RollMode;title:string;formula:string;total:number;detail:string;note:string;again:()=>void;logId?:string;outcome?:{ok:boolean;text:string};description?:string;parts?:ActionPart[]}){
 const result:RollResult={id:++sequence,title:r.title,formula:r.formula,total:r.total,detail:r.detail,at:Date.now(),server:{note:r.note,again:r.again},...(r.description?{description:r.description}:{}),...(r.parts?.length?{parts:r.parts}:{}),...(r.outcome?{outcome:r.outcome}:{}),...(r.mode&&r.mode!=="normal"?{mode:r.mode}:{}),...(r.logId?{logId:r.logId}:{})};
 window.dispatchEvent(new CustomEvent<RollResult>(EVENT,{detail:result}));return result;
}

/** Shows a table's result in the roll card. */
export function showTableRoll(t:TableRollShown){
 const result:RollResult={id:++sequence,title:t.title,formula:t.roll.roll,total:NaN,detail:t.roll.steps.map(s=>`${s.table}: ${s.text}`).join(" · "),at:Date.now(),table:t};
 window.dispatchEvent(new CustomEvent<RollResult>(EVENT,{detail:result}));window.dispatchEvent(new CustomEvent<TableRollShown>(TABLE_ROLL_EVENT,{detail:t}));return result;
}
/** Posts a table or oracle result to Discord: for an Encyclopedia campaign, or the Maptable campaign of the open scene. */
export async function postTableResult(where:{campaignId:string}|{maptableCampaignId:string},result:TableResult){
 const res=await fetch("/api/encyclopedia/discord-table",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...where,result})});
 const body=await res.json().catch(()=>({})) as {skipped?:boolean;error?:string};
 if(!res.ok)throw new Error(body.error??"Discord did not accept the result.");
 if(body.skipped)throw new Error("Dice rolls are set to “Don’t post” in Connections › Discord.");
}

/** Where chips send their rolls. The Encyclopedia shows its own result card; Maptable passes rolls to its dice tray. */
export const RollHandler=createContext<((title:string,formula:string)=>void)|null>(null);

export function RollChip({title,formula,label,context}:{title:string;formula:string;label:string|null;context?:string}){
 const what=[context,label].filter(Boolean).join(" "),handler=useContext(RollHandler);
 return <button type="button" className="roll-chip" title={`Roll ${formula}`} onClick={()=>void (handler??rollInline)(what?`${title} · ${what}`:title,formula)}><Dices size={12} aria-hidden="true"/>{label??formula}</button>;
}

const short=(text:string)=>text.length>28?text.slice(0,27).trimEnd()+"…":text;
const earlierText=(r:RollResult)=>r.table?short(r.table.roll.text):r.parts?short(partsSummary(r.parts)):String(r.total);

/** A roll's description under its result: a few lines, with More to read the rest. */
function RollDescription({text}:{text:string}){
 const [all,setAll]=useState(false),long=text.length>220||text.split("\n").length>4;
 return <div className={`roll-result-description${all||!long?" open":""}`}><p>{text}</p>{long&&<button type="button" className="text-button" aria-expanded={all} onClick={()=>setAll(!all)}>{all?"Less":"More"}</button>}</div>;
}
export type DiscordTarget={campaignId:string;label:string};
type Sent={id:number;state:"sending"|"sent"|"error";message?:string};
const autoKey=(campaignId:string)=>`encyclopedia:discord-auto:${campaignId}`;

/** The latest roll, bottom right, with the few before it. Can send rolls to the campaign's Discord channel. */
export function RollResults({discord,onSetupDiscord}:{discord:DiscordTarget|null;onSetupDiscord?:()=>void}){
 const [rolls,setRolls]=useState<RollResult[]>([]),[sent,setSent]=useState<Sent|null>(null),[auto,setAuto]=useState(false);
 const target=useRef(discord);target.current=discord;const autoRef=useRef(auto);autoRef.current=auto;
 useEffect(()=>{let value=false;try{value=!!discord&&localStorage.getItem(autoKey(discord.campaignId))==="1";}catch{/* optional */}setAuto(value);},[discord]);
 const send=async(r:RollResult)=>{const d=target.current;if(!d)return;setSent({id:r.id,state:"sending"});
  try{if(r.table){await postTableResult({campaignId:d.campaignId},r.table.result);setSent({id:r.id,state:"sent"});return;}
   const res=await fetch("/api/encyclopedia/discord-roll",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({campaignId:d.campaignId,title:r.title,formula:r.formula,total:r.total,detail:[r.detail,r.outcome?.text].filter(Boolean).join(" · ").slice(0,400),...(r.description?{description:r.description}:{}),...(r.parts?{parts:r.parts.map(p=>({name:p.name,formula:p.formula,total:p.total,detail:[p.detail,p.outcome?.text].filter(Boolean).join(" · ").slice(0,400)}))}:{})})});const v=await res.json().catch(()=>({})) as {error?:string};if(!res.ok)throw new Error(v.error??"Discord did not accept the roll.");setSent({id:r.id,state:"sent"});if(r.logId)markLocalRoll(r.logId,"Posted to Discord");}
  catch(e){setSent({id:r.id,state:"error",message:e instanceof Error?e.message:"Could not send to Discord."});}};
 useEffect(()=>{const on=(e:Event)=>{const r=(e as CustomEvent<RollResult>).detail;setRolls(old=>[r,...old].slice(0,6));if(autoRef.current&&target.current&&!r.server)void send(r);};window.addEventListener(EVENT,on);return()=>window.removeEventListener(EVENT,on);},[]);
 const [latest,...earlier]=rolls;if(!latest)return null;
 const status=sent?.id===latest.id?sent:null;
 return <div className="roll-result" role="status" aria-live="polite">
  <div className="roll-result-main"><div className="roll-result-head"><span>{latest.title}</span><button className="icon-button" aria-label="Close roll result" onClick={()=>setRolls([])}><X size={14}/></button></div>
   {latest.table?<><p className="roll-result-text" key={latest.id}>{latest.table.roll.text}</p>
    <div className="roll-result-detail">{[latest.formula,latest.detail].filter(Boolean).join(" · ")}{earlier.length?` · Earlier: ${earlier.slice(0,3).map(earlierText).join(", ")}`:""}</div></>
   :latest.parts?<><ul className="roll-result-parts" key={latest.id}>{latest.parts.map((p,i)=><li key={i}><span className="roll-result-part-name">{p.name}</span><strong>{p.total}</strong><span className="roll-result-part-dice"><code>{p.formula}</code> {p.detail}</span>{p.outcome&&<em className={`roll-result-outcome ${p.outcome.ok?"ok":"fail"}`}>{p.outcome.text}</em>}</li>)}</ul>
    {earlier.length>0&&<div className="roll-result-detail">Earlier: {earlier.slice(0,3).map(earlierText).join(", ")}</div>}</>
   :<><div className="roll-result-total"><strong key={latest.id}>{latest.total}</strong><span>{latest.formula}</span></div>
   <div className="roll-result-detail">{latest.mode?"":"Rolled "}{latest.detail}{earlier.length?` · Earlier: ${earlier.slice(0,4).map(earlierText).join(", ")}`:""}</div>
   {latest.outcome&&<p className={`roll-result-outcome ${latest.outcome.ok?"ok":"fail"}`}>{latest.outcome.text}</p>}</>}
   {latest.description&&<RollDescription key={`d${latest.id}`} text={latest.description}/>}
   {status?.state==="error"&&<p className="roll-result-error" role="alert">{status.message}</p>}</div>
  <div className="roll-result-foot">
   {latest.server?<span className="roll-sent"><Check size={13}/> {latest.server.note}</span>:discord?(status?.state==="sent"?<span className="roll-sent"><Check size={13}/> Sent to {discord.label}</span>:<button disabled={status?.state==="sending"} onClick={()=>void send(latest)}><Send size={13}/> {status?.state==="sending"?"Sending…":"Send to Discord"}</button>)
    :onSetupDiscord?<button onClick={onSetupDiscord}><Send size={13}/> Set up Discord</button>:<span>Only you see this roll</span>}
   <span className="spacer"/>
   {discord&&<label className="roll-auto" title="Send every roll from this campaign to Discord"><input type="checkbox" checked={auto} onChange={e=>{setAuto(e.target.checked);try{localStorage.setItem(autoKey(discord.campaignId),e.target.checked?"1":"0");}catch{/* optional */}}}/> Always</label>}
   <button onClick={()=>latest.server?latest.server.again():latest.table?latest.table.again():latest.action?rollActionNow(latest.title,latest.action.parts,{mode:latest.mode,log:!!latest.logId,description:latest.description,outcomes:latest.action.outcomes}):rollNow(latest.title,latest.base??latest.formula,{mode:latest.mode,log:!!latest.logId,outcome:latest.judge,description:latest.description})}><RotateCcw size={13}/> Roll again</button></div>
 </div>;
}
