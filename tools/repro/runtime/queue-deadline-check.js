"use strict";
const assert=require("node:assert/strict"),{EventEmitter}=require("node:events");
const Runner=require("concurrent-tasks");
const {dispatchQueued,claimTask}=require("../../../src/print-task-lease");
const {protectRequest,ownStatuses}=require("../../../src/request-receipts");
const passed=[],turn=()=>new Promise(r=>setImmediate(r));
let time=0;
const timers={map:new Map(),setTimeout(fn,ms){const t={fn,end:time+ms,unref(){}};this.map.set(t,t);return t;},clearTimeout(t){this.map.delete(t);},advance(ms,fire=true){time+=ms;if(fire){for(const t of [...this.map.values()])if(t.end<=time){this.map.delete(t);t.fn();}}}};
function setup(){
 const runner=new Runner({concurrency:1}),doneMap={},opens=[],replies=[],states=[],senders={};
 function add(id,maxQueued=128){return dispatchQueued({runner,doneMap,payload:{taskId:id,html:id},channel:"print-new",now:()=>time,queueTimeout:45,timeout:120,timers,maxQueued,
   onState:status=>states.push([id,status]),onFailure:(d,msg,status,code)=>replies.push({id:d.taskId,status,code}),
   open:()=>{opens.push(id);const w=new EventEmitter();w.isDestroyed=()=>false;w.destroy=()=>w.emit("closed");w.webContents=new EventEmitter();w.webContents.send=()=>{};senders[id]=w.webContents;return w;}
 });}
 return {runner,doneMap,opens,replies,states,senders,add};
}
(async()=>{
 let x=setup();
 x.add("first");x.add("late");timers.advance(46,false);x.doneMap.first();await turn();
 assert.deepEqual(x.opens,["first"]);assert.deepEqual(x.replies,[{id:"late",status:"failed",code:"QUEUE_EXPIRED"}]);
 assert.deepEqual(x.states,[["first","QUEUED"],["first","RUNNING"],["late","QUEUED"]]);assert.equal(x.runner.isBusy(),false);
 passed.push("real FIFO out-of-dequeue monotonic cutoff even when timer callback delayed");
 x=setup();x.add("hold");x.add("expire");timers.advance(45);
 assert.deepEqual(x.opens,["hold"]);assert.equal(x.replies[0].code,"QUEUE_EXPIRED");
 x.doneMap.hold();await turn();assert.equal(x.runner.isBusy(),false);assert.equal(x.replies.length,1);
 passed.push("waiting timer expires without opening window and eventual FIFO noop releases once");
 x=setup();x.add("a");timers.advance(40);x.add("b");timers.advance(44);x.doneMap.a();await turn();assert.deepEqual(x.opens,["a","b"]);
 timers.advance(119);assert.equal(x.replies.length,0);const lease=claimTask(x.doneMap,{taskId:"b"},{sender:x.senders.b},"print-new");assert.ok(lease.markSubmitted());
 timers.advance(1);await turn();assert.equal(x.replies[0].status,"unknown");assert.equal(x.replies[0].code,"RESULT_UNKNOWN");assert.equal(lease.isAlive(),false);passed.push("execution independent 120ms after actual start; submitted timeout unknown never reclaims");
 x=setup();x.add("untouched");timers.advance(120);await turn();assert.deepEqual(x.replies,[{id:"untouched",status:"failed",code:"TIMEOUT"}]);passed.push("execution timeout before submit reports TIMEOUT not QUEUE_EXPIRED or unknown");
 x=setup();x.add("first");x.add("pending",1);x.add("busy",1);assert.equal(x.replies[0].code,"BUSY");x.doneMap.first();await turn();x.doneMap.pending();await turn();assert.equal(x.runner.isBusy(),false);passed.push("bounded FIFO pending count, BUSY does not open native");
 const events=[],g={},g2={};const ep=(generation)=>({v2:true,generation,active:()=>true,queueStatusSupported:true,emit:(...args)=>events.push(args)});
 const p={requestId:"q",routeId:"r",replyId:"web",html:"one"};
 let r=protectRequest(ep(g),p,"news");assert.ok(r);r.state("QUEUED");r.state("RUNNING");
 assert.equal(protectRequest(ep(g),{...p,routeId:"r2"},"news"),null);assert.equal(events.at(-1)[0],"requestStatus");assert.equal(events.at(-1)[1].status,"RUNNING");
 r.emit("success",{msg:"done",templateId:"tpl"});assert.equal(protectRequest(ep(g),p,"news"),null);assert.equal(events.at(-1)[0],"success");
 assert.equal(protectRequest(ep(g),{...p,html:"different"},"news"),null);assert.equal(events.at(-1)[1].code,"REQUEST_CONFLICT");
 assert.ok(protectRequest(ep(g2),p,"news"));assert.equal(ownStatuses(g,"another",["q"]).length,0);assert.deepEqual(ownStatuses(g,"web",["q"]),[{requestId:"q",operation:"news",status:"SUCCESS"}]);
 passed.push("same authorized generation/operation/source/request stable digest dedups, conflict rejected; another generation independently scoped");
 let jpeg=protectRequest(ep(g),{...p,requestId:"jpeg",routeId:"img"},"render-jpeg");jpeg.emit("render-jpeg-success",{buffer:Buffer.alloc(100000)});
 assert.equal(protectRequest(ep(g),{...p,requestId:"jpeg",routeId:"img"},"render-jpeg"),null);assert.equal(events.at(-1)[0],"requestStatus");assert.equal(events.at(-1)[1].status,"SUCCESS");assert.ok(!events.at(-1)[1].buffer);
 passed.push("large render body never cached or replayed as new binary terminal; only compact known state");
 assert.equal(timers.map.size,0);console.log(JSON.stringify({verdict:"PASS",count:passed.length,checks:passed},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
