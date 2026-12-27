"use strict";
// Replace a mirrored reducer with the actual shared production assembler.
const assert=require("node:assert/strict");
const {createFragmentAssembler,FRAGMENT_CAPABILITY}=require("../../../src/fragment-assembler");
let clock=0;
const timers={
 map:new Map(),
 setTimeout(fn,ms){const t={fn,end:clock+ms,unref(){}};this.map.set(t,t);return t;},
 clearTimeout(t){this.map.delete(t);},
 advance(ms){clock+=ms;for(const t of [...this.map.values()])if(t.end<=clock){this.map.delete(t);t.fn();}},
};
const base=(id,index,htmlFragment,other={})=>({id,total:3,index,htmlFragment,printer:"printer-A",templateId:"template-1",...other});
function setup(opts={}){
 const asm=createFragmentAssembler({...opts,timers});const queued=[],errors=[];
 const make=({conn={},transit=false,strict=false,sender="local",active=()=>true}={})=>({
   connection:conn,transit,strict,
   active,
   emit(event,data){errors.push({event,data,sender});},
   enqueue(payload){queued.push({payload,sender});},
 });
 const ctx=make();
 return {asm,queued,errors,make,ctx,send:(data,c=ctx)=>asm.receive(c,data),close(){for(const c of [ctx.connection])asm.disconnect(c);}};
}
const passed=[], check=(name,fn)=>{fn();passed.push(name);};
const route=(id,r="1",replyId="web-A")=>({id,requestId:"request-"+r,routeId:"route-"+r,replyId});
check("happy path: actual assembler all slots and join order",()=>{
 const x=setup();for(let i=0;i<3;i++)x.send(base("a",i,"ABC"[i]));assert.equal(x.queued.length,1);assert.equal(x.queued[0].payload.html,"ABC");assert.equal(x.queued[0].payload.printer,"printer-A");assert.deepEqual(x.asm.stats(),{connections:1,records:1,inFlight:0,cacheBytes:0});x.close();
});
check("duplicate index cannot inflate count or complete with hole",()=>{
 const x=setup();x.send(base("a",0,"A"));assert.equal(x.send(base("a",0,"A")).status,"duplicate");x.send(base("a",1,"B"));assert.equal(x.queued.length,0);assert.equal(x.asm.stats().inFlight,1);x.send(base("a",2,"C"));assert.equal(x.queued[0].payload.html,"ABC");x.close();
});
check("out-of-order all distinct slots",()=>{
 const x=setup();[2,0,1].forEach(i=>x.send(base("a",i,"ABC"[i])));assert.equal(x.queued[0].payload.html,"ABC");assert.ok(!x.queued[0].payload.html.includes("undefined"));x.close();
});
for(const [name,idx,total,content] of [["out of range",4,3,"Z"],["index string","1",3,"Z"],["negative",-1,3,"Z"],["float",1.5,3,"Z"],["zero-total",0,0,"A"],["oversized total",0,1025,"A"],["fractional total",0,2.5,"A"],["undefined content",1,3,undefined]]){
 check(name+" retires group and forbids all later valid replay",()=>{
  const x=setup();x.send(base("a",0,"A"));
  x.send(base("a",idx,content,{total}));assert.equal(x.errors.length,1);assert.equal(x.errors[0].data.code,"INVALID_PAYLOAD");
  for(let i=0;i<3;i++)x.send(base("a",i,"abc"[i]));assert.equal(x.queued.length,0);assert.equal(x.errors.length,1);x.close();
 });
}
check("empty string slot is valid but all-empty body fails",()=>{
 const x=setup();x.send(base("a",0,""));x.send(base("a",1,"B"));x.send(base("a",2,""));assert.equal(x.queued[0].payload.html,"B");
 for(let i=0;i<3;i++)x.send(base("b",i,""));assert.equal(x.errors.at(-1).data.code,"INVALID_PAYLOAD");assert.equal(x.queued.length,1);x.close();
});
check("two actual direct connection scopes same id never intermix",()=>{
 const x=setup(),b=x.make({sender:"B"});x.send(base("a",0,"A"));x.send(base("a",1,"Y"),b);x.send(base("a",2,"C"));
 assert.equal(x.queued.length,0);x.send(base("a",1,"B"));x.send(base("a",0,"X"),b);x.send(base("a",2,"Z"),b);
 assert.deepEqual(x.queued.map(q=>q.payload.html),["ABC","XYZ"]);x.asm.disconnect(b.connection);x.close();
});
check("same relay socket / different real replyId isolates groups",()=>{
 const x=setup(),conn={},a=x.make({conn,transit:true,sender:"A"}),b=x.make({conn,transit:true,sender:"B"});
 for(let i=2;i>=0;i--){x.send(base("same",i,"ABC"[i],{replyId:"A"}),a);x.send(base("same",i,"XYZ"[i],{replyId:"B"}),b);}
 assert.deepEqual(x.queued.map(q=>q.payload.html),["ABC","XYZ"]);x.asm.disconnect(conn);
});
for(const [label,patch] of [["all-otherFields/printer",{printer:"evil-target"}],["templateId",{templateId:"other-template"}],["total",{total:4}],["nested object",{other:{copies:2}}],["changed route forbidden",{routeId:"other-route"}]]){
 check(label+" conflict retires original group",()=>{
   const x=setup();x.send(base("a",0,"A",{other:{copies:1}}));x.send(base("a",1,"B",{other:{copies:1},...patch}));
   assert.equal(x.errors[0].data.code,"REQUEST_CONFLICT");x.send(base("a",2,"C",{other:{copies:1}}));assert.equal(x.queued.length,0);x.close();
 });
}
check("exact duplicate string comparison preserves lone surrogate distinction",()=>{
 const x=setup();x.send(base("a",0,"\uD800"));x.send(base("a",0,"\uD801"));
 assert.equal(x.errors[0].data.code,"REQUEST_CONFLICT");x.close();
});
check("first metadata cloned; nested object key order stable / original object mutations cannot change stored options",()=>{
 const x=setup(),obj={paper:{width:2,height:4},buf:Buffer.from([0,255])};
 x.send(base("a",0,"A",obj));obj.paper.width=100;obj.buf[0]=123;
 const reordered={buf:Buffer.from([0,255]),paper:{height:4,width:2}};
 x.send(base("a",1,"B",reordered));x.send(base("a",2,"C",reordered));
 assert.equal(x.queued[0].payload.paper.width,2);assert.deepEqual(x.queued[0].payload.buf,Buffer.from([0,255]));x.close();
});
check("changed duplicate never joins; replay after closure ignored",()=>{
 const x=setup();x.send(base("a",0,"A"));x.send(base("a",0,"X"));for(let i=0;i<3;i++)x.send(base("a",i,"ABC"[i]));
 assert.equal(x.errors[0].data.code,"REQUEST_CONFLICT");assert.equal(x.queued.length,0);assert.equal(x.errors.length,1);x.close();
});
check("whole-group replay cannot enqueue second copy including altered payload",()=>{
 const x=setup();for(let j=0;j<3;j++)for(let i=0;i<3;i++)x.send(base("a",i,"ABC"[i],{printer:j===2?"different":"printer-A"}));assert.equal(x.queued.length,1);assert.equal(x.errors.length,0);x.close();
});
check("strict relay freezes IDs and detects route/request reuse",()=>{
 const x=setup(),conn={},c=x.make({conn,transit:true,strict:true});
 x.send(base("a",0,"A",route("a")),c);
 x.send(base("b",0,"B",route("b")),c);assert.equal(x.errors.length,1);assert.equal(x.errors[0].data.code,"REQUEST_CONFLICT");
 for(const id of ["a","b"])for(let i=0;i<3;i++)x.send(base(id,i,"X",route(id)),c);
 assert.equal(x.queued.length,0);x.asm.disconnect(conn);
});
check("second conflicting route gets one terminal even if its packets retry repeatedly",()=>{
 const x=setup(),conn={},c=x.make({conn,transit:true,strict:true});
 x.send(base("a",0,"A",route("a","one")),c);
 for(let i=0;i<3;i++)x.send(base("a",i,"ABC"[i],route("a","two")),c);
 assert.equal(x.errors.length,2);assert.ok(x.errors.every(e=>e.data.code==="REQUEST_CONFLICT"));
 assert.equal(x.queued.length,0);x.asm.disconnect(conn);
});
check("strict relay missing triple closes valid caller's original incomplete group",()=>{
 const x=setup(),conn={},c=x.make({conn,transit:true,strict:true});
 x.send(base("a",0,"A",route("a")),c);
 x.send(base("a",1,"B",{...route("a"),requestId:undefined}),c);
 assert.equal(x.errors[0].data.code,"INVALID_PAYLOAD");
 for(let i=0;i<3;i++)x.send(base("a",i,"ABC"[i],route("a")),c);assert.equal(x.queued.length,0);x.asm.disconnect(conn);
});
check("strict relay successful group passes immutable full internal triple/id to queue; direct never trusts route fields",()=>{
 const x=setup(),conn={},c=x.make({conn,transit:true,strict:true});
 [1,2,0].forEach(i=>x.send(base("z",i,"ABC"[i],route("z","Z")),c));
 const p=x.queued[0].payload;for(const [k,v] of Object.entries(route("z","Z")))assert.equal(p[k],v);
 assert.ok(!("htmlFragment" in p));assert.ok(!("index" in p));assert.ok(!("total" in p));
 for(let i=0;i<3;i++)x.send(base("q",i,"Z",route("q")),x.ctx);
 assert.ok(!("routeId" in x.queued[1].payload));assert.ok(!("requestId" in x.queued[1].payload));x.asm.disconnect(conn);x.close();
});
check("cross-fragment surrogate pairs preserved and exact UTF8 at byte ceiling",()=>{
 const x=setup({maxBytes:6});
 x.send(base("a",0,"A\uD83D"));x.send(base("a",2,"Z"));x.send(base("a",1,"\uDE00"));
 assert.equal(x.queued[0].payload.html,"A😀Z");assert.equal(Buffer.byteLength(x.queued[0].payload.html),6);
 [0,1,2].forEach(i=>x.send(base("b",i,"字")));assert.equal(x.errors.at(-1).data.code,"TOO_LARGE");x.close();
});
check("max packet bound counted by UTF8 not UTF16; cumulative max+1 forbidden",()=>{
 const x=setup({maxBytes:4});x.send(base("a",0,"é"));x.send(base("a",1,"é"));x.send(base("a",2,"X"));assert.equal(x.errors[0].data.code,"TOO_LARGE");assert.equal(x.queued.length,0);x.close();
});
check("no HTML dual-field or oversized metadata",()=>{
 const x=setup({maxMetadataBytes:400});x.send(base("a",0,"X",{html:"alternative"}));x.send(base("b",0,"Y",{extra:"a".repeat(900)}));
 assert.ok(x.errors.every(e=>e.data.code==="INVALID_PAYLOAD"));assert.equal(x.queued.length,0);x.close();
});
check("idle timeout precise; repeats cannot extend TTL; tombstone prevents late tail",()=>{
 const x=setup({idleTimeoutMs:10});
 x.send(base("a",0,"A"));timers.advance(9);x.send(base("a",0,"A"));timers.advance(1);
 assert.equal(x.errors[0].data.code,"TIMEOUT");assert.equal(x.asm.stats().inFlight,0);assert.equal(x.asm.stats().cacheBytes,0);
 [0,1,2].forEach(i=>x.send(base("a",i,"ABC"[i])));assert.equal(x.queued.length,0);x.close();
});
check("unique progress resets idle timeout",()=>{
 const x=setup({idleTimeoutMs:10});x.send(base("a",0,"A"));timers.advance(9);x.send(base("a",1,"B"));timers.advance(9);assert.equal(x.errors.length,0);
 x.send(base("a",2,"C"));assert.equal(x.queued.length,1);assert.equal(x.errors.length,0);x.close();
});
check("active group quota/global & per sender; rejected ID tombstoned",()=>{
 const x=setup({maxInFlight:2,maxPerSender:1}),b=x.make(),c=x.make();
 x.send(base("one",0,"A"));x.send(base("two",0,"A"));x.send(base("one",0,"B"),b);x.send(base("one",0,"C"),c);
 assert.equal(x.errors.length,2);assert.ok(x.errors.every(e=>e.data.code==="BUSY"));
 x.asm.disconnect(b.connection);[0,1,2].forEach(i=>x.send(base("one",i,"X"),c));assert.equal(x.queued.length,0);
 x.asm.disconnect(c.connection);x.close();
});
check("aggregate UTF16/cache budget fails closed and frees bytes",()=>{
 const x=setup({maxCacheBytes:350});
 x.send(base("a",0,"A".repeat(500)));assert.equal(x.errors[0].data.code,"BUSY");assert.equal(x.asm.stats().cacheBytes,0);x.close();
});
check("bounded tombstones never evicted while connection active",()=>{
 const x=setup({maxRecords:1});[0,1,2].forEach(i=>x.send(base("first",i,"ABC"[i])));x.send(base("second",0,"Z"));
 assert.equal(x.errors[0].data.code,"BUSY");[0,1,2].forEach(i=>x.send(base("first",i,"ABC"[i])));
 assert.equal(x.queued.length,1);assert.equal(x.asm.stats().records,1);x.close();assert.equal(x.asm.stats().records,0);
});
check("only negotiated exact relay abort clears assembly; old direct abort cannot cancel; completed abort does not cancel",()=>{
 const x=setup(),conn={},c=x.make({conn,transit:true,strict:true});
 x.send(base("a",0,"A",route("a")),c);assert.equal(x.asm.abort(x.ctx,route("a")),false);
 assert.equal(x.asm.abort(c,route("a","wrong")),false);
 assert.equal(x.asm.abort(c,route("a")),true);[0,1,2].forEach(i=>x.send(base("a",i,"ABC"[i],route("a")),c));
 assert.equal(x.queued.length,0);assert.equal(x.errors.length,0);
 assert.equal(x.asm.abort(c,route("not-started","new")),true);[0,1,2].forEach(i=>x.send(base("not-started",i,"ABC"[i],route("not-started","new")),c));assert.equal(x.queued.length,0);
 [0,1,2].forEach(i=>x.send(base("done",i,"ABC"[i],route("done","newer")),c));assert.equal(x.asm.abort(c,route("done","newer")),false);assert.equal(x.queued.length,1);x.asm.disconnect(conn);
});
check("disconnect cleans timers/groups/metadata/tombstones; no stale timeout / generation reuse",()=>{
 const x=setup({idleTimeoutMs:10});x.send(base("a",0,"A"));x.close();timers.advance(20);assert.equal(x.errors.length,0);
 assert.deepEqual(x.asm.stats(),{connections:0,records:0,inFlight:0,cacheBytes:0});
 const q=x.make();for(let i=0;i<3;i++)x.send(base("a",i,"ABC"[i]),q);assert.equal(x.queued.length,1);x.asm.disconnect(q.connection);
});
check("enqueue exception returns unknown and tombstone, never automatically dispatch twice",()=>{
 const x=setup();let count=0;x.ctx.enqueue=()=>{count++;throw Error("synthetic");};
 for(let j=0;j<2;j++)for(let i=0;i<3;i++)x.send(base("a",i,"ABC"[i]));
 assert.equal(count,1);assert.equal(x.errors[0].data.code,"RESULT_UNKNOWN");x.close();
});
assert.equal(timers.map.size,0);
console.log(JSON.stringify({verdict:"PASS",count:passed.length,checks:passed},null,2));
