import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import {newScene, newToken, initialWorkspace} from '../lib/model.ts';
// Same harness as render-overlays.test.mjs: render.ts with its imports pointed at the .ts files and a recording canvas.
const source=fs.readFileSync(new URL('../lib/render.ts',import.meta.url),'utf8');
const javascript=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/from "\.\/(model|effects|map-drawing|map-style|map-light|token-defaults|token-initials|token-name|token-display-layout)"/g,(_,name)=>`from "${new URL('../lib/'+name+'.ts',import.meta.url).href}"`);
const {renderScene,drawGrid}=await import('data:text/javascript;base64,'+Buffer.from(javascript).toString('base64'));
function context(){const calls=[];return new Proxy({calls,measureText:()=>({width:20})},{get:(o,k)=>k in o?o[k]:(...args)=>calls.push([k,...args]),set:(o,k,v)=>{o[k]=v;calls.push(['set',k,v]);return true;}});}
const moves=ctx=>ctx.calls.filter(c=>c[0]==='moveTo').map(c=>`${c[1]},${c[2]}`);

test('the board draws only the grid lines on screen; exports still draw them all',()=>{
 const scene=newScene();scene.width=7000;scene.height=7000;scene.grid.size=70;scene.grid.offsetX=10;scene.grid.offsetY=-20;
 const all=context();drawGrid(all,scene);
 const area={x:1400,y:2100,width:1000,height:700};
 const part=context();drawGrid(part,scene,area);
 assert.ok(moves(part).length<moves(all).length/4,'far fewer lines');
 // Every vertical and horizontal line crossing the area is still drawn.
 for(let x=10;x<=7000;x+=70) if(x>=area.x&&x<=area.x+area.width) assert.ok(part.calls.some(c=>c[0]==='moveTo'&&c[1]===x),`line at x=${x}`);
 for(let y=50;y<=7000;y+=70) if(y>=area.y&&y<=area.y+area.height) assert.ok(part.calls.some(c=>c[0]==='moveTo'&&c[2]===y),`line at y=${y}`);
});

test('hex grids keep every hex that reaches the screen',()=>{
 for(const type of ['hex-pointy','hex-flat']){
  const scene=newScene();scene.width=6000;scene.height=6000;scene.grid.type=type;scene.grid.size=50;
  const all=context();drawGrid(all,scene);
  const area={x:2000,y:1500,width:900,height:600};
  const part=context();drawGrid(part,scene,area);
  const kept=new Set(moves(part));
  assert.ok(kept.size<moves(all).length/4,`${type}: far fewer hexes`);
  // A hex's first corner is 50 from its centre: every hex whose centre is within reach of the area is drawn.
  const corners=all.calls.filter(c=>c[0]==='moveTo');
  for(const [,x,y] of corners){
   const cx=x-(type==='hex-flat'?50:50*Math.cos(Math.PI/6)), cy=y-(type==='hex-flat'?0:50*Math.sin(Math.PI/6));
   if(cx>area.x-50&&cx<area.x+area.width+50&&cy>area.y-50&&cy<area.y+area.height+50) assert.ok(kept.has(`${x},${y}`),`${type}: hex at ${cx},${cy}`);
  }
 }
});

test('tokens off screen are skipped on the board, and kept in exports',()=>{
 const workspace=initialWorkspace(),scene=workspace.scenes[0];scene.width=7000;scene.height=7000;scene.grid.type='none';scene.fog.enabled=false;
 const near={...newToken('Near'),x:500,y:500},edge={...newToken('Edge'),x:1060,y:500},far={...newToken('Far'),x:5000,y:5000};
 scene.tokens=[near,edge,far];
 const drawnAt=ctx=>new Set(ctx.calls.filter(c=>c[0]==='arc').map(c=>`${c[1]},${c[2]}`));
 const board=context();renderScene(board,scene,workspace,new Map(),{area:{x:0,y:0,width:1000,height:1000}});
 const seen=drawnAt(board);
 assert.ok(seen.has('500,500'));
 assert.ok(seen.has('1060,500'),'a token just past the edge still draws (its ring and name can show)');
 assert.ok(!seen.has('5000,5000'));
 const exported=context();renderScene(exported,scene,workspace,new Map(),{});
 assert.ok(drawnAt(exported).has('5000,5000'));
});
