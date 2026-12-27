"use strict";
// Synthetic archive-only security and compatibility checks. Every path is under a new
// OS temp root; no real user files, application data, printer, or service is involved.
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),crypto=require("node:crypto"),cp=require("node:child_process");
const {Readable,Transform}=require("node:stream"),{pipeline}=require("node:stream/promises");
const tar=require("tar"),official=require("tar8");
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"hiprint-tar8-compat-")),facts=[];
function ok(v,label){assert.ok(v,label);facts.push(label);}
const dest=name=>{const p=path.join(root,name);fs.mkdirSync(p,{recursive:true});return p;};
const digest=b=>crypto.createHash("sha256").update(b).digest("hex");
const write=(p,b)=>fs.writeFileSync(p,b);
function header(name,size,flag="0",link=""){
 const b=Buffer.alloc(512);
 function field(value,offset,len){const s=Buffer.from(String(value));assert.ok(s.length<=len);s.copy(b,offset);}
 function oct(value,offset,len){field(value.toString(8).padStart(len-1,"0")+"\0",offset,len);}
 field(name,0,100);oct(0o644,100,8);oct(0,108,8);oct(0,116,8);oct(size,124,12);oct(0,136,12);
 b.fill(0x20,148,156);field(flag,156,1);field(link,157,100);field("ustar\0",257,6);field("00",263,2);
 field(b.reduce((a,c)=>a+c,0).toString(8).padStart(6,"0")+"\0 ",148,8);
 return b;
}
function member(name,body,flag="0",link=""){
 const data=Buffer.from(body||""),pad=Buffer.alloc((512-data.length%512)%512);
 return Buffer.concat([header(name,data.length,flag,link),data,pad]);
}
function archive(...members){return Buffer.concat([...members,Buffer.alloc(1024)]);}
function guardedOptions(out){return {cwd:out};}
async function main(){
 const original=require("tar/package.json"),upstream=require("tar8/package.json");
 ok(original.name==="hiprint-tar8-compat"&&upstream.name==="tar"&&upstream.version==="8.2.2","distinct adapter and real official parser identity");
 const src=dest("source"),content="synthetic header content \u6d4b\u8bd5\n";
 write(path.join(src,"normal.txt"),content);
 const gz=path.join(root,"valid.tar.gz"),plain=path.join(root,"valid.tar");
 await official.create({file:gz,cwd:src,gzip:true},["normal.txt"]);
 await official.create({file:plain,cwd:src},["normal.txt"]);
 const sync=dest("sync");
 tar.extract({sync:true,file:gz,cwd:sync});ok(fs.readFileSync(path.join(sync,"normal.txt"),"utf8")===content,"legacy sync returns only after official gzip extraction");
 const asyncDir=dest("async");await tar.extract({file:gz,cwd:asyncDir});ok(fs.readFileSync(path.join(asyncDir,"normal.txt"),"utf8")===content,"legacy promise file extraction");
 const tarFile=path.join(root,"builder.tar");await tar.create({file:tarFile,portable:true,cwd:src,prefix:"fixture"},["."]);
 const outCreate=dest("builder-create");await tar.extract({file:tarFile,cwd:outCreate});ok(fs.readFileSync(path.join(outCreate,"fixture","normal.txt"),"utf8")===content,"Linux builder tar create API + official extraction control");
 const streamDir=dest("stream"),allBytes=Buffer.concat([fs.readFileSync(plain),Buffer.alloc(192*1024)]),sha=crypto.createHash("sha256");
 let chunksSeen=0,finishedCount=0,closed=0,exhausted=false,bytesAtFinish=0;
 const sink=tar.extract({cwd:streamDir,filter:n=>n==="normal.txt"});
 sink.on("finish",()=>{finishedCount++;bytesAtFinish=chunksSeen});sink.on("close",()=>closed++);
 async function* feed(){for(let i=0;i<allBytes.length;i+=8192){yield allBytes.subarray(i,i+8192);if(i>fs.statSync(plain).size)await new Promise(r=>setTimeout(r,1));}exhausted=true;}
 const checksum=new Transform({transform(chunk,enc,done){chunksSeen+=chunk.length;sha.update(chunk);done(null,chunk);}});
 await pipeline(Readable.from(feed()),checksum,sink);
 ok(exhausted&&chunksSeen===allBytes.length&&bytesAtFinish===allBytes.length&&digest(allBytes)===sha.digest("hex"),"stream drains all trailing legal tar padding into checksum before completion");
 ok(finishedCount===1&&closed===1&&fs.readFileSync(path.join(streamDir,"normal.txt"),"utf8")===content,"stream once-only completion and exact valid content");
 for(const opts of [{...guardedOptions(sync),preservePaths:true},{...guardedOptions(sync),strict:false},{...guardedOptions(sync),P:true},{...guardedOptions(sync),input:Buffer.alloc(0)},{...guardedOptions(sync),fs:{}},{...guardedOptions(sync),strip:2},{...guardedOptions(sync),sync:true},{cwd:"."},{cwd:path.parse(root).root},{cwd:sync,filter:1},Object.assign(Object.create({foreign:true}),{cwd:sync})]){
  assert.throws(()=>tar.extract(opts));
 }
 const getter={cwd:sync};Object.defineProperty(getter,"file",{get(){throw Error("must not execute option getter")}});assert.throws(()=>tar.extract(getter),/Unsupported/);ok(true,"reject unsupported and unsafe extraction options/relative/root cwd/getters");
 const outside=dest("outside"),sentinel=path.join(outside,"sentinel.txt");const expect="untouched";write(sentinel,expect);
 const attackCases=[
  ["traversal",archive(member("../outside/new.txt","forbidden"))],
  ["symlink",archive(member("ln","", "2","../outside"),member("ln/sentinel.txt","overwrite"))],
  ["hardlink",archive(member("hl","", "1","../outside/sentinel.txt"),member("hl","overwrite"))],
  ["nested-symlink",archive(member("inside","a"),member("alias","", "2","../outside"),member("nested","", "2","alias/.."),member("nested/new.txt","forbidden"))],
  ["truncated",Buffer.concat([header("incomplete.bin",4096),Buffer.from("tiny")])]
 ];
 for(const [name,bytes]of attackCases){
  const out=dest("bad-"+name),file=path.join(root,name+".tar");write(file,bytes);
  let blocked=false;
  try{tar.extract({file,cwd:out,sync:true})}catch{blocked=true;}
  ok(blocked&&fs.readFileSync(sentinel,"utf8")===expect&&!fs.existsSync(path.join(outside,"new.txt")),name+" sync rejected with no outside write");
  const target=dest("bad-stream-"+name),badSink=tar.extract({cwd:target});let f=0;badSink.on("finish",()=>f++);
  await assert.rejects(pipeline(Readable.from([bytes]),badSink));
  ok(f===0&&fs.readFileSync(sentinel,"utf8")===expect&&!fs.existsSync(path.join(outside,"new.txt")),name+" stream rejected without false finish");
 }
 const faultSink=tar.extract({cwd:dest("stream-error")});let f=0;faultSink.on("finish",()=>f++);
 async function* failure(){yield allBytes.subarray(0,128);throw Error("synthetic upstream read failure")}
 await assert.rejects(pipeline(Readable.from(failure()),faultSink));ok(f===0,"upstream stream abort propagates and does not finish successfully");
 // Exercise the actual upstream sqlite3 extractor on its pinned packaged source.
 const sqliteDir=path.dirname(require.resolve("sqlite3/package.json")),deps=path.join(sqliteDir,"deps"),archives=fs.readdirSync(deps).filter(n=>/^sqlite-autoconf-.*\.tar\.gz$/.test(n));assert.equal(archives.length,1);
 const actualDest=dest("actual-sqlite"),realArchive=path.join(deps,archives[0]),r=cp.spawnSync(process.execPath,[path.join(deps,"extract.js"),realArchive,actualDest],{encoding:"utf8",windowsHide:true,timeout:30000});assert.equal(r.status,0,r.stderr);
 const base=path.join(actualDest,archives[0].replace(/\.tar\.gz$/,""));
 ok(fs.existsSync(path.join(base,"sqlite3.c"))&&fs.existsSync(path.join(base,"sqlite3.h"))&&!fs.existsSync(path.join(base,"VERSION")),"real sqlite3@6.0.1 source extraction and immediate VERSION handling");
 console.log(JSON.stringify({passed:true,checks:facts,officialTar:upstream.version,sqliteArchiveSha256:digest(fs.readFileSync(realArchive)),temporaryOnly:true},null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(os.tmpdir()));
 assert.match(path.basename(root),/^hiprint-tar8-compat-/);fs.rmSync(root,{recursive:true,force:true});
});
