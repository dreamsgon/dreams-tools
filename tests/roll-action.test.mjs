import test from 'node:test';
import assert from 'node:assert/strict';
const A=await import('../lib/roll-action.ts');
const D=await import('../lib/roll-dialog.ts');
const {statAction,statRows}=await import('../lib/encyclopedia/stat-rolls.ts');
const {rollPost}=await import('../lib/discord/cards.ts');
const {discordRollSchema,discordRollMessage}=await import('../lib/encyclopedia/discord-roll.ts');
const {statFieldSchema}=await import('../lib/encyclopedia/world-model.ts');

const seq=(...v)=>{let i=0;return()=>v[i++%v.length];};
const parts=[{name:'Attack',formula:'1d20+9'},{name:'Damage',formula:'1d6+5'}];

test('actions: advantage goes on the d20 part, the bonus on the part picked',()=>{
 assert.equal(A.modePart(parts),0);assert.equal(A.bonusPart(parts),0);
 assert.equal(A.modePart([{name:'Damage',formula:'2d6'},{name:'Attack',formula:'1d20+2'}]),1);
 assert.equal(A.bonusPart([{name:'A',formula:'2d6'},{name:'B',formula:'1d8'}]),0);
 assert.deepEqual(A.withPartBonus(parts,'+1d4',1).map(p=>p.formula),['1d20+9','1d6+5+1d4']);
 assert.throws(()=>A.withPartBonus(parts,'bless',0),/dice or a number/);
 const {parts:done,rolled}=A.rollParts(parts,'high',seq(0.75,0.1,0.99));
 assert.equal(done[0].formula,'2d20kh1+9');assert.equal(done[0].mode,'high');assert.equal(done[1].formula,'1d6+5');assert.equal(done[1].mode,undefined);
 assert.equal(rolled.length,2);assert.ok(rolled.every(r=>r.dice.length));
 assert.equal(A.partsSummary(done),`Attack ${done[0].total} · Damage ${done[1].total}`);
 const judged=A.rollParts(parts,'normal',seq(0.5),(i,t)=>i===0?{ok:t>=15,text:'x'}:null);
 assert.ok(judged.parts[0].outcome);assert.equal(judged.parts[1].outcome,undefined);
});

test('actions: descriptions keep their line breaks and stay short',()=>{
 assert.equal(A.cleanDescription('  One\r\n\r\n\r\nTwo  \n'),'One\n\nTwo');
 assert.equal(A.cleanDescription(undefined),'');
 assert.equal(A.cleanDescription('x'.repeat(3000)).length,2000);
 assert.deepEqual(D.plainChoice({title:'x',formula:'1d20',description:'Zap'}),{bonus:'',mode:'normal',note:'',description:'Zap'});
 assert.equal(D.plainChoice({title:'x',formula:'1d6',parts:[{name:'D',formula:'1d6'},{name:'A',formula:'1d20'}]}).bonusTo,1);
});

test('actions: a stat set to roll together, and saved stats without the setting',()=>{
 assert.deepEqual(statAction(true,[{name:'Attack',dice:'1d20+9'},{name:'Damage',dice:'1d6+5'}]),parts);
 assert.equal(statAction(false,[{name:'Attack',dice:'1d20'},{name:'Damage',dice:'1d6'}]),null);
 assert.equal(statAction(true,[{name:'Attack',dice:'1d20'}]),null,'one roll is just a roll');
 assert.equal(statAction(true,[{name:'Attack',dice:'1d20'},{name:'Damage',dice:null}]),null,'a roll that can’t roll yet shows on its own');
 const base={id:'b',label:'Bolt',section:'',type:'none',options:[],visibility:'players',archived:false,rolls:[{name:'Attack',formula:'1d20+2'},{name:'Damage',formula:'1d6'}]};
 assert.equal(statFieldSchema.parse(base).together,undefined,'older forms read as before');
 assert.equal(statFieldSchema.parse({...base,together:true}).together,true);
 assert.equal(statRows([{...base,together:true}],{})[0].together,true);
 assert.equal(statRows([{...base,together:true,rolls:[base.rolls[0]]}],{})[0].together,undefined);
});

test('actions on Discord: one card with every part and the description as a quote',()=>{
 const post=rollPost({title:'Levina · Lightning Launcher',formula:'1d20+9',total:25,detail:'Attack 25 · Damage 11',who:'Levina',
  parts:[{name:'Attack',formula:'1d20+9',total:25,detail:'16 + 9'},{name:'Damage',formula:'1d6+5',total:11,detail:'6 + 5'}],
  description:'A gemlike node appears on your fist.\nIt deals *1d6* lightning.'});
 const e=post.embeds[0];
 assert.match(e.description,/\*\*Attack\*\* · \*\*25\*\*\n`1d20\+9` · 16 \\- 9|\*\*Attack\*\* · \*\*25\*\*\n`1d20\+9` · 16 \+ 9/);
 assert.match(e.description,/\*\*Damage\*\* · \*\*11\*\*/);
 assert.match(e.description,/\n\n> A gemlike node appears on your fist\.\n> It deals \\\*1d6\\\* lightning\./,'markdown in the description shows as written');
 assert.ok(!e.description.includes('## '),'no single big total for an action');
 const crit=rollPost({title:'x',formula:'1d6',total:3,detail:'',parts:[{name:'Damage',formula:'1d6',total:3,detail:'3'},{name:'Attack',formula:'1d20+1',total:21,detail:'20 + 1'}]});
 assert.match(crit.embeds[0].title,/Natural 20/,'the d20 part decides a natural 20');
 const plain=rollPost({title:'x',formula:'1d20',total:7,detail:'7',description:'Hello'});
 assert.match(plain.embeds[0].description,/^## 7\n`1d20` · 7\n\n> Hello$/);
});

test('actions: the Send to Discord body takes parts and a description, within limits',()=>{
 const body={campaignId:'c',title:'Levina · Bolt',formula:'1d20+9',total:25,detail:'Attack 25 · Damage 11',description:'Zap',parts:[{name:'Attack',formula:'1d20+9',total:25,detail:'16 + 9'},{name:'Damage',formula:'1d6+5',total:11,detail:'6 + 5'}]};
 assert.ok(discordRollSchema.safeParse(body).success);
 assert.ok(!discordRollSchema.safeParse({...body,description:'x'.repeat(2001)}).success);
 assert.ok(!discordRollSchema.safeParse({...body,parts:[body.parts[0]]}).success,'an action has at least two parts');
 assert.ok(!discordRollSchema.safeParse({...body,parts:Array(7).fill(body.parts[0])}).success);
 assert.equal(discordRollMessage(body),'🎲 Levina · Bolt\nAttack: 1d20+9 = **25** (16 + 9)\nDamage: 1d6+5 = **11** (6 + 5)\n> Zap');
});
