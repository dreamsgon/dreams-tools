import test from 'node:test';
import assert from 'node:assert/strict';
import {newScene,newToken,sceneSchema,initialWorkspace} from '../lib/model.ts';
import {advanceInitiative,getCurrentInitiativeEntry,getInitiativeEntries,reorderInitiative,setTokenInitiativeGroup,renameInitiativeGroup,syncConditionRounds,conditionAge} from '../lib/initiative-tracker.ts';
import {initiativeSummary,initiativeView} from '../lib/initiative-summary.ts';
import {initiativePost} from '../lib/discord/cards.ts';
import {editWorkspace} from '../lib/maptable-commit.ts';
import {syncInitiativeOrder} from '../lib/initiative-tracker.ts';
const fixture=()=>{const s=newScene();s.tokens=[{...newToken('Ada'),id:'a',initiative:20},{...newToken('Bat'),id:'b',initiative:10},{...newToken('Cat'),id:'c',initiative:5}];return s;};
test('turns wrap round, reverse, skip and stop at round one',()=>{
 const s=fixture();s.tokens[1].skipInitiative=true;
 advanceInitiative(s,1);assert.equal(s.initiativeState.currentId,'a');
 advanceInitiative(s,-1);assert.equal(s.initiativeState.currentId,'a');
 advanceInitiative(s,1);assert.equal(s.initiativeState.currentId,'c');
 advanceInitiative(s,1);assert.equal(s.initiativeState.round,2);
 advanceInitiative(s,-1);assert.equal(s.initiativeState.currentId,'c');assert.equal(s.initiativeState.round,1);
 s.tokens.forEach(t=>t.skipInitiative=true);advanceInitiative(s,1);assert.equal(s.initiativeState.currentId,null);assert.equal(s.initiativeState.round,1);
});
test('shared turns, unrolled entries and drag ordering survive schema parsing',()=>{
 const s=fixture();s.tokens[0].initiativeGroup='Swarm';s.tokens[1].initiativeGroup='Swarm';s.tokens.push({...newToken('Unrolled'),id:'d'});
 assert.equal(getInitiativeEntries(s).length,3);advanceInitiative(s,1);assert.equal(getCurrentInitiativeEntry(s).tokens.length,2);
 reorderInitiative(s,'c','group:Swarm');assert.deepEqual(getInitiativeEntries(s).map(e=>e.id),['c','group:Swarm','d']);
 assert.deepEqual(sceneSchema.parse(s).initiativeState,s.initiativeState);
});
test('condition timestamps distinguish additions, removals and unknown legacy ages',()=>{
 const s=fixture();s.tokens[0].conditions=['legacy'];const before=structuredClone(s);
 s.initiativeState={round:3,currentId:null,order:[]};s.tokens[0].conditions.push('new');syncConditionRounds(s,before);
 assert.equal(conditionAge(s.tokens[0],'legacy',5),null);assert.equal(conditionAge(s.tokens[0],'new',5),2);
 const previous=structuredClone(s);s.tokens[0].conditions=[];syncConditionRounds(s,previous);assert.equal(s.tokens[0].conditionRounds,undefined);
});
test('Discord includes current turn and condition age without hidden group names',()=>{
 const s=fixture();s.tokens[0].hidden=true;s.tokens[0].name='SECRET';s.tokens[0].initiativeGroup='SECRET GROUP';advanceInitiative(s,1);
 s.tokens[1].showDiscordConditions=true;s.tokens[1].conditions=['poison'];s.tokens[1].conditionRounds={poison:1};s.initiativeState.round=3;
 const content=initiativeSummary(s.name,s.tokens,[{id:'poison',name:'Poisoned',icon:'!',color:'#ff0000'}],s);
 assert.match(content,/Round 3 \| Current: Hidden turn/);assert.match(content,/Poisoned \(2 rounds\)/);assert.doesNotMatch(content,/SECRET/);
});
test('joining and leaving a group keeps order and currentId valid',()=>{
 const s=fixture();s.initiativeState={round:1,currentId:'b',order:['c','a','b']};
 setTokenInitiativeGroup(s,'b','  Swarm ');assert.equal(s.tokens[1].initiativeGroup,'Swarm');
 assert.deepEqual(s.initiativeState.order,['c','a','group:Swarm']);assert.equal(s.initiativeState.currentId,'group:Swarm');
 setTokenInitiativeGroup(s,'a','Swarm');assert.deepEqual(s.initiativeState.order,['c','group:Swarm']);
 setTokenInitiativeGroup(s,'b','');assert.equal(s.tokens[1].initiativeGroup,undefined);
 assert.deepEqual(getInitiativeEntries(s).map(e=>e.id).sort(),['b','c','group:Swarm']);
 for(const id of s.initiativeState.order)assert.ok(getInitiativeEntries(s).some(e=>e.id===id));
 setTokenInitiativeGroup(s,'a',undefined);setTokenInitiativeGroup(s,'b','Solo');setTokenInitiativeGroup(s,'b',undefined);
 assert.equal(getInitiativeEntries(s).length,3);
});
test('leaving the last member drops the group and moves currentId to the token',()=>{
 const s=fixture();setTokenInitiativeGroup(s,'a','G');s.initiativeState={round:1,currentId:'group:G',order:['group:G','b','c']};
 setTokenInitiativeGroup(s,'a',undefined);
 assert.deepEqual(s.initiativeState.order,['a','b','c']);assert.equal(s.initiativeState.currentId,'a');
});
test('renaming a group maps order and currentId, and merges into an existing group',()=>{
 const s=fixture();s.tokens[0].initiativeGroup='Old';s.tokens[1].initiativeGroup='Old';
 s.initiativeState={round:1,currentId:'group:Old',order:['c','group:Old']};
 renameInitiativeGroup(s,'Old','New');
 assert.deepEqual(s.tokens.map(t=>t.initiativeGroup),['New','New',undefined]);
 assert.deepEqual(s.initiativeState.order,['c','group:New']);assert.equal(s.initiativeState.currentId,'group:New');
 s.tokens[2].initiativeGroup='Other';s.initiativeState.order=['group:Other','group:New'];
 renameInitiativeGroup(s,'New','Other');
 assert.deepEqual(s.tokens.map(t=>t.initiativeGroup),['Other','Other','Other']);
 assert.deepEqual(s.initiativeState.order,['group:Other']);assert.equal(s.initiativeState.currentId,'group:Other');
});

test('after a manual reorder, new and re-rolled turns slot in by their roll',()=>{
 const s=fixture();reorderInitiative(s,'c','b');assert.deepEqual(getInitiativeEntries(s).map(e=>e.id),['a','c','b']);
 s.tokens.push({...newToken('Dax'),id:'d',initiative:15});
 assert.deepEqual(getInitiativeEntries(s).map(e=>e.id),['a','d','c','b'],'a new roll goes before the first lower placed turn, not to the bottom');
 s.tokens.push({...newToken('Eel'),id:'e'});assert.equal(getInitiativeEntries(s).at(-1).id,'e','unrolled turns stay last');
 const before=structuredClone(s);s.tokens.find(t=>t.id==='b').initiative=25;syncInitiativeOrder(s,before);
 assert.deepEqual(getInitiativeEntries(s).map(e=>e.id),['b','a','d','c','e'],'changing a roll re-places that turn');
 const kept=structuredClone(s);s.tokens.find(t=>t.id==='a').hp=1;syncInitiativeOrder(s,kept);assert.deepEqual(s.initiativeState.order,kept.initiativeState.order,'other edits keep the order');
});
test('every Maptable edit re-places a re-rolled turn and keeps a dragged one',()=>{
 const s=fixture();const w={...initialWorkspace(),activeId:s.id,scenes:[s]};
 const dragged=editWorkspace(w,x=>reorderInitiative(x.scenes[0],'c','a'),s.id);
 assert.deepEqual(getInitiativeEntries(dragged.scenes[0]).map(e=>e.id),['c','a','b']);
 const rerolled=editWorkspace(dragged,x=>{x.scenes[0].tokens.find(t=>t.id==='c').initiative=12;},s.id);
 assert.deepEqual(getInitiativeEntries(rerolled.scenes[0]).map(e=>e.id),['a','c','b']);
 const grouped=editWorkspace(dragged,x=>setTokenInitiativeGroup(x.scenes[0],'b','Pack'),s.id);
 assert.deepEqual(getInitiativeEntries(grouped.scenes[0]).map(e=>e.id),['c','a','group:Pack'],'joining a group is not a re-roll');
});

test('a shared turn is listed as a group with its members under it, like Avrae',()=>{
 const s=fixture();s.tokens[1].initiativeGroup='Bandits';s.tokens[2].initiativeGroup='Bandits';s.tokens[2].initiative=4;
 for(const t of s.tokens){t.showName=true;t.nameVisibility='show';}
 s.tokens.push({...newToken('Lurker'),id:'h',initiative:9,initiativeGroup:'Bandits',hidden:true});
 advanceInitiative(s,1);advanceInitiative(s,1);
 const view=initiativeView(s.tokens,[],s);
 assert.deepEqual(view.rows.map(r=>[r.kind??'token',r.name,r.initiative]),[['token','Ada','20'],['group','Bandits','10'],['member','Bat','10'],['member','Cat','4']],'hidden members stay out');
 assert.equal(view.current,'Bandits');assert.equal(view.next,'Ada');assert.ok(view.rows[1].active);
 const text=initiativeSummary(s.name,s.tokens,[],s);
 assert.match(text,/10: ▶ Bandits\n +- Bat <[^>]*>\n +- Cat/);assert.doesNotMatch(text,/Lurker/);
 const card=initiativePost(s.name,view).embeds[0].description;
 assert.match(card,/▶ \*\*Bandits\*\*\n\u2003\u2003– Bat/);
 s.tokens[1].hidden=true;s.tokens[2].hidden=true;
 assert.doesNotMatch(initiativeSummary(s.name,s.tokens,[],s),/Bandits/,'an all-hidden group is left out, name and all');
});
