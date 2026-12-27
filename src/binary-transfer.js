"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
const { relayEndpoint }=require("./relay-session");
const BINARY_CAPABILITY=Object.freeze({enabled:true,requestRouting:true,maxBytes:50*1024*1024,maxChunkBytes:256*1024,window:2});
const valid=id=>typeof id==="string"&&id.trim()&&id.length<=128&&!/[\x00-\x1f\x7f]/.test(id);
const sha=b=>crypto.createHash("sha256").update(b).digest("hex");
const safeError=(code,msg,reported=false)=>Object.assign(Error(msg),{code,transferReported:reported});
function createBinaryTransfers({
  idleTimeoutMs=30000,maxBytes=BINARY_CAPABILITY.maxBytes,maxChunkBytes=BINARY_CAPABILITY.maxChunkBytes,
  maxTransfers=4,maxAggregateBytes=100*1024*1024,maxRecords=1024,smallPacketBytes=512*1024,
  timers=globalThis,tempParent=()=>fs.realpathSync.native(os.tmpdir()),
}={}){
  const states=new Map(),live=new Set();
  let reserved=0;
  function stateFor(generation){
    let state=states.get(generation);
    if(!state){state={active:new Map(),seen:new Map(),requests:new Set()};states.set(generation,state);}
    return state;
  }
  function ids(data){return [data?.transferId,data?.requestId,data?.routeId,data?.replyId].every(valid);}
  function same(row,data){return row.transferId===data?.transferId&&row.requestId===data.requestId&&row.routeId===data.routeId&&row.replyId===data.replyId;}
  function base(row){return {transferId:row.transferId,requestId:row.requestId};}
  const chunkLimit=endpoint=>Math.min(maxChunkBytes,
    Number.isSafeInteger(endpoint.binaryLimits?.maxChunkBytes)&&endpoint.binaryLimits.maxChunkBytes>0?endpoint.binaryLimits.maxChunkBytes:maxChunkBytes);
  const byteLimit=endpoint=>Math.min(maxBytes,
    Number.isSafeInteger(endpoint.binaryLimits?.maxBytes)&&endpoint.binaryLimits.maxBytes>0?endpoint.binaryLimits.maxBytes:maxBytes);
  function allowed(endpoint){return endpoint?.v2&&endpoint.binarySupported&&endpoint.active()&&endpoint.generation;}
  function shape(data,endpoint){
    const chunkBytes=data?.chunkBytes===undefined?chunkLimit(endpoint):data.chunkBytes;
    return ids(data)&&Number.isSafeInteger(data.totalBytes)&&data.totalBytes>0&&data.totalBytes<=byteLimit(endpoint)&&
      Number.isSafeInteger(chunkBytes)&&chunkBytes>0&&chunkBytes<=chunkLimit(endpoint)&&
      Number.isSafeInteger(data.chunkCount)&&data.chunkCount>0&&data.chunkCount<=1024&&
      data.chunkCount===Math.ceil(data.totalBytes/chunkBytes)&&typeof data.sha256==="string"&&/^[a-f0-9]{64}$/i.test(data.sha256)
      ?chunkBytes:null;
  }
  function terminalAbort(endpoint,data,code,msg){
    if (!endpoint?.active()) return false;
    try{return endpoint.emit("transfer.abort",{transferId:data?.transferId,requestId:data?.requestId,code,msg})!==false;}catch{return false;}
  }
  function clear(row){
    if(row.closed)return false;
    row.closed=true;
    if(row.timer!=null)timers.clearTimeout(row.timer);
    row.state.active.delete(row.transferId);live.delete(row);reserved-=row.totalBytes;
    row.state.seen.set(row.transferId,{requestId:row.requestId,routeId:row.routeId,replyId:row.replyId});
    if(row.fd!==undefined){try{fs.closeSync(row.fd);}catch{}row.fd=undefined;}
    if(row.dir){
      try{
        if(fs.realpathSync.native(row.dir)===row.dir&&path.dirname(row.dir)===row.parent){
          if(row.filename&&fs.existsSync(row.filename))fs.unlinkSync(row.filename);fs.rmdirSync(row.dir);
        }
      }catch{try{console.error("Transfer temporary file cleanup incomplete");}catch{}}
    }
    row.buffer=null;row.digests=null;row.hash=null;
    return true;
  }
  function stop(row,code,msg,{notify=true}={}){
    if(!clear(row))return;
    const sent=notify?terminalAbort(row.endpoint,row,code,msg):true;
    const reported=sent||!row.endpoint.active();
    if(row.direction==="download"&&reported)row.endpoint.completeTransferFailure?.(code);
    if(row.reject)row.reject(safeError(code,msg,reported));
  }
  function arm(row){
    if(row.timer!=null)timers.clearTimeout(row.timer);
    row.timer=timers.setTimeout(()=>stop(row,row.endSent?"RESULT_UNKNOWN":"TIMEOUT","分块传输等待超时，勿自动重发"),idleTimeoutMs);
    row.timer?.unref?.();
  }
  function send(row,event,extra){
    if(row.closed||!row.endpoint.active()){
      stop(row,"RESULT_UNKNOWN","分块传输连接已断开",{notify:false});return false;
    }
    try{
      if(row.endpoint.emit(event,{...base(row),...extra})===false){
        stop(row,"RESULT_UNKNOWN","分块传输连接已断开",{notify:false});return false;
      }
      return true;
    }catch{stop(row,"RESULT_UNKNOWN","分块传输发送失败");return false;}
  }
  function reserve(endpoint,data,direction){
    const state=stateFor(endpoint.generation);
    const requestKey=JSON.stringify([data.replyId,data.operation,data.requestId]);
    if(state.active.has(data.transferId)||state.seen.has(data.transferId)||state.requests.has(requestKey)||state.active.size+state.seen.size>=maxRecords||
      live.size>=maxTransfers||reserved+data.totalBytes>maxAggregateBytes)return null;
    const row={state,endpoint,direction,transferId:data.transferId,requestId:data.requestId,routeId:data.routeId,replyId:data.replyId,
      operation:data.operation,totalBytes:data.totalBytes,chunkBytes:data.chunkBytes,chunkCount:data.chunkCount,sha256:data.sha256.toLowerCase(),
      closed:false,timer:null,next:0,received:0};
    state.active.set(row.transferId,row);state.requests.add(requestKey);live.add(row);reserved+=row.totalBytes;
    return row;
  }
  function get(endpoint,data,direction){
    if(!allowed(endpoint)||!ids(data))return null;
    const row=states.get(endpoint.generation)?.active.get(data.transferId);
    return row&&same(row,data)&&(!direction||row.direction===direction)?row:null;
  }
  function attachTemp(row){
    row.parent=fs.realpathSync.native(tempParent());row.dir=fs.mkdtempSync(path.join(row.parent,"hiprint-transfer-"));
    if(path.dirname(fs.realpathSync.native(row.dir))!==row.parent)throw Error("temp scope");
    row.dir=fs.realpathSync.native(row.dir);
    row.filename=path.join(row.dir,"payload.bin");row.fd=fs.openSync(row.filename,"wx+",0o600);
    row.hash=crypto.createHash("sha256");row.digests=[];
  }
  function startUpload(endpoint,data,validate,commit){
    if(!allowed(endpoint))return;
    const chunkBytes=shape(data,endpoint);
    if(!chunkBytes||data.operation!=="file.export"||!valid(data.taskId)||data.mode!=="binary"||
       Object.hasOwn(data,"payload")||Object.hasOwn(data,"data")){
      terminalAbort(endpoint,data,"INVALID_PAYLOAD","分块文件开始参数无效");return;
    }
    const old=states.get(endpoint.generation)?.active.get(data.transferId);
    if(old){
      if(same(old,data)&&old.direction==="upload"&&old.next===0&&old.totalBytes===data.totalBytes&&old.sha256===data.sha256.toLowerCase()&&old.chunkBytes===chunkBytes&&
        old.task.taskId===data.taskId&&old.task.fileName===data.fileName&&old.task.conflictPolicy===data.conflictPolicy)
        send(old,"transfer.ack",{index:-1,status:"STARTED"});
      else if(same(old,data))stop(old,"REQUEST_CONFLICT","分块开始参数冲突");
      return;
    }
    const task={taskId:data.taskId,fileName:data.fileName,mode:"binary",size:data.totalBytes,sha256:data.sha256.toLowerCase(),
      requestId:data.requestId,routeId:data.routeId,replyId:data.replyId,...(data.conflictPolicy!==undefined&&{conflictPolicy:data.conflictPolicy})};
    try{validate(task);}catch(err){terminalAbort(endpoint,data,err.exportError?err.code:"FILE_EXPORT_FAILED",err.exportError?err.message:"导出授权无法验证");return;}
    const row=reserve(endpoint,{...data,chunkBytes},"upload");
    if(!row){terminalAbort(endpoint,data,"BUSY","分块容量或传输编号不可用");return;}
    row.task=task;row.commit=commit;
    try{attachTemp(row);arm(row);send(row,"transfer.ack",{index:-1,status:"STARTED"});}
    catch{stop(row,"FILE_EXPORT_FAILED","分块临时文件无法创建");}
  }
  function chunkUpload(endpoint,data){
    const row=get(endpoint,data,"upload");if(!row)return;
    if(!Number.isSafeInteger(data.index)||data.index<0||data.index>=row.chunkCount||!Buffer.isBuffer(data.data)){
      stop(row,"INVALID_PAYLOAD","分块索引或二进制内容无效");return;
    }
    const expected=data.index===row.chunkCount-1?row.totalBytes-row.chunkBytes*(row.chunkCount-1):row.chunkBytes;
    if(data.data.length!==expected){stop(row,"SIZE_MISMATCH","分块大小不一致");return;}
    const digest=sha(data.data);
    if(data.index<row.next){
      if(row.digests[data.index]!==digest){stop(row,"REQUEST_CONFLICT","重复分块内容冲突");return;}
      send(row,"transfer.ack",{index:data.index,status:"CHUNK"});return;
    }
    if(data.index!==row.next){stop(row,"INVALID_PAYLOAD","分块乱序或跳过索引");return;}
    try{
      let offset=0;
      while(offset<data.data.length){const n=fs.writeSync(row.fd,data.data,offset,data.data.length-offset,row.received+offset);if(n<=0)throw Error("write");offset+=n;}
      row.hash.update(data.data);row.digests.push(digest);row.received+=data.data.length;row.next++;
      arm(row);send(row,"transfer.ack",{index:data.index,status:"CHUNK"});
    }catch{stop(row,"FILE_EXPORT_FAILED","分块临时文件写入失败");}
  }
  function endUpload(endpoint,data){
    const row=get(endpoint,data,"upload");if(!row)return;
    if(row.next!==row.chunkCount||row.received!==row.totalBytes){stop(row,"SIZE_MISMATCH","分块数量或总大小不完整");return;}
    let digest;
    try{fs.fsyncSync(row.fd);digest=row.hash.digest("hex");}
    catch{stop(row,"FILE_EXPORT_FAILED","分块临时文件无法验证");return;}
    if(digest!==row.sha256){stop(row,"CHECKSUM_MISMATCH","完整分块SHA256不一致");return;}
    let result;
    try{result=row.commit(row.task,{fd:row.fd,byteLength:row.totalBytes,digest},row.endpoint);}
    catch{stop(row,"RESULT_UNKNOWN","完整文件提交结果未知，勿自动重发");return;}
    if(result?.kind!=="success"){
      stop(row,result?.body?.code||"RESULT_UNKNOWN",result?.body?.message||"完整文件提交未确认");return;
    }
    // Final VERIFIED is emitted only after the same authorized export path has
    // committed and independently read back bytes/hash. Failure to notify cannot
    // transform a successful local commit into another write.
    const sent=send(row,"transfer.ack",{index:row.chunkCount,status:"VERIFIED"});
    if(sent&&row.endpoint.active()){
      try{row.endpoint.emit("file.export.success",{...result.body,transferId:row.transferId});}catch{}
    }
    clear(row);
  }
  function pump(row){
    if(row.closed)return;
    if(!row.alive()){stop(row,"RESULT_UNKNOWN","渲染任务已结束，分块结果未确认");return;}
    while(!row.closed&&row.nextSend<row.chunkCount&&row.nextSend-row.acks.size<2){
      const index=row.nextSend++,data=row.buffer.subarray(index*row.chunkBytes,Math.min(row.totalBytes,(index+1)*row.chunkBytes));
      if(!send(row,"transfer.chunk",{index,data}))return;
    }
    if(!row.closed&&row.acks.size===row.chunkCount&&!row.endSent){
      row.endSent=true;send(row,"transfer.end",{});
    }
  }
  function ackDownload(endpoint,data){
    const row=get(endpoint,data,"download");if(!row)return;
    if(!row.alive()){stop(row,"RESULT_UNKNOWN","渲染任务已结束，分块结果未确认");return;}
    if(data.status==="STARTED"&&data.index===-1){
      if(row.started)return;
      row.started=true;arm(row);pump(row);return;
    }
    if(data.status==="CHUNK"&&Number.isSafeInteger(data.index)&&row.started){
      if(data.index>=0&&data.index<row.nextSend){
        if(row.acks.has(data.index))return;
        row.acks.add(data.index);arm(row);pump(row);return;
      }
    }
    if(data.status==="VERIFIED"&&data.index===row.chunkCount&&row.endSent&&row.acks.size===row.chunkCount){
      const value={transferId:row.transferId,bytes:row.totalBytes,sha256:row.sha256};
      if(clear(row))row.resolve(value);return;
    }
    stop(row,"INVALID_PAYLOAD","分块确认顺序或状态无效");
  }
  function peerAbort(endpoint,data){
    const row=get(endpoint,data);if(!row)return;
    stop(row,"RESULT_UNKNOWN","接收方中止分块传输，勿自动重发",{notify:false});
  }
  function disconnect(generation){
    const state=states.get(generation);if(!state)return;
    for(const row of [...state.active.values()])stop(row,"RESULT_UNKNOWN","分块传输连接断开",{notify:false});
    states.delete(generation);
  }
  function sendRender(endpoint,task,operation,body,lease){
    const buffer=body.buffer;
    if(!Buffer.isBuffer(buffer))return Promise.reject(safeError("INVALID_PAYLOAD","渲染结果不是二进制"));
    if(!endpoint?.generation)return Promise.resolve(body); // local transport unchanged
    const negotiated=allowed(endpoint)&&task.binaryChunks===true;
    const packetLimit=Math.min(900000,(endpoint.maxPacketBytes||1000000)-8192);
    const commonMax=Number.isSafeInteger(task.binaryMaxBytes)&&task.binaryMaxBytes>0?Math.min(byteLimit(endpoint),task.binaryMaxBytes):byteLimit(endpoint);
    // A negotiated maximum constrains the whole result, not just the chunked
    // branch. A small raw packet must not bypass the receiver's explicit cap.
    if(negotiated&&(!buffer.length||buffer.length>commonMax))
      return Promise.reject(safeError("TOO_LARGE","渲染结果超出协商大小限制"));
    if(!negotiated||buffer.length<=smallPacketBytes&&buffer.length<=packetLimit){
      if(buffer.length>packetLimit)return Promise.reject(safeError("TOO_LARGE","结果超出中转小包上限，双方未启用分块"));
      return Promise.resolve(body);
    }
    const chunkBytes=Number.isSafeInteger(task.binaryChunkBytes)&&task.binaryChunkBytes>0?Math.min(chunkLimit(endpoint),task.binaryChunkBytes):chunkLimit(endpoint);
    const chunkCount=Math.ceil(buffer.length/chunkBytes);
    if(chunkCount>1024)return Promise.reject(safeError("TOO_LARGE","渲染结果超出分块数量限制"));
    const taskData={transferId:crypto.randomUUID(),requestId:task.requestId,routeId:task.routeId,replyId:task.replyId,
      operation,totalBytes:buffer.length,chunkBytes,chunkCount,sha256:sha(buffer)};
    const row=reserve(endpoint,taskData,"download");
    if(!row)return Promise.reject(safeError("BUSY","分块传输容量达到上限"));
    row.buffer=buffer;row.nextSend=0;row.acks=new Set();row.started=false;row.endSent=false;row.alive=lease.isAlive;
    return new Promise((resolve,reject)=>{
      row.resolve=value=>{const {buffer:_,...meta}=body;resolve({...meta,...value});};row.reject=reject;
      lease.onClose?.(()=>stop(row,"RESULT_UNKNOWN","渲染执行已结束，分块回执未确认",{notify:false}));
      arm(row);
      send(row,"transfer.start",{operation,totalBytes:row.totalBytes,chunkBytes,chunkCount,sha256:row.sha256,templateId:body.templateId});
    });
  }
  function bind(socket,{validateUpload,commitUpload}){
    let generation;
    const endpointFor=data=>{
      // All transfer data is accepted only from the real authenticated relay,
      // with the canonical file/export/render route's complete three identifiers.
      const endpoint=relayEndpoint(socket,data,"file.export");
      if(generation&&generation!==endpoint.generation)disconnect(generation);
      generation=endpoint.generation;
      return endpoint;
    };
    socket.on("serverInfo",()=>endpointFor(null));
    socket.on("transfer.start",data=>startUpload(endpointFor(data),data,validateUpload,commitUpload));
    socket.on("transfer.chunk",data=>chunkUpload(endpointFor(data),data));
    socket.on("transfer.end",data=>endUpload(endpointFor(data),data));
    socket.on("transfer.ack",data=>ackDownload(endpointFor(data),data));
    socket.on("transfer.abort",data=>peerAbort(endpointFor(data),data));
    socket.on("disconnect",()=>{if(generation)disconnect(generation);generation=null;});
  }
  return {bind,sendRender,startUpload,chunkUpload,endUpload,ackDownload,peerAbort,disconnect,stats:()=>({active:live.size,reserved})};
}
const binaryTransfers=createBinaryTransfers();
module.exports={BINARY_CAPABILITY,createBinaryTransfers,binaryTransfers};
