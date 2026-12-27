"use strict";
const crypto = require("node:crypto");
const sessions = new WeakMap();
const MAX_RECORDS = 4096;
const validId = s => typeof s === "string" && s.trim() && s.length <= 128 && !/[\x00-\x1f\x7f]/.test(s);
const ipps = {ippPrint:"ippPrinterCallback",ippRequest:"ippRequestCallback"};
const omit = new Set(["routeId","requestId","replyId","socketId","clientType","taskId","pageNum"]);
const terminalEvent = (operation, failed) => ipps[operation] ||
  (operation.startsWith("render-") ? operation + (failed ? "-error":"-success") : failed ? "error":"success");
function fingerprint(data) {
  const hash = crypto.createHash("sha256");
  let nodes=0;
  function walk(value, depth, top=false) {
    if (++nodes > 100000 || depth > 64) throw Error("request complexity");
    if (Buffer.isBuffer(value)) {
      hash.update("B:"+value.length+":");hash.update(value);return;
    }
    if (typeof value==="string"){hash.update("S:"+JSON.stringify(value)+":");return;}
    if (value==null || typeof value==="number"&&Number.isFinite(value) || typeof value==="boolean" || value===undefined) {
      hash.update("P:"+String(value)+":");return;
    }
    if(Array.isArray(value)){hash.update("A[");for(const x of value)walk(x,depth+1);hash.update("]");return;}
    if(typeof value!=="object"||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error("request type");
    hash.update("O{");
    for(const k of Object.keys(value).sort()) {
      if(top&&omit.has(k))continue;
      hash.update(JSON.stringify(k)+":");walk(value[k],depth+1);
    }
    hash.update("}");
  }
  walk(data,0,true);
  return hash.digest("hex");
}
function stateFor(generation) {
  let record=sessions.get(generation);
  if(!record){record={requests:new Map(),routes:new Map()};sessions.set(generation,record);}
  return record;
}
const key=(...a)=>JSON.stringify(a);
function fail(endpoint, data, operation, code, msg) {
  const first={code,msg,templateId:data?.templateId,...(operation==="printByFragments"&&{id:data?.id})};
  if(ipps[operation]) endpoint.emit(ipps[operation],{...first,type:code},null);
  else endpoint.emit(terminalEvent(operation,true),first);
}
function protectRequest(endpoint,data,operation) {
  if(!endpoint?.v2)return endpoint;
  if(!endpoint.generation || !endpoint.active())return null;
  const {replyId,requestId,routeId}=data||{};
  if(![replyId,requestId,routeId].every(validId)){
    fail(endpoint,data,operation,"INVALID_PAYLOAD","新版请求关联编号无效");
    return null;
  }
  let digest;
  try{digest=fingerprint(data);}catch{
    fail(endpoint,data,operation,"INVALID_PAYLOAD","请求内容无法稳定校验");
    return null;
  }
  const state=stateFor(endpoint.generation), requestKey=key(replyId,operation,requestId), routeKey=key(replyId,routeId);
  const previous=state.requests.get(requestKey), route=state.routes.get(routeKey);
  if((previous&&previous.digest!==digest)||(route&&route!==previous)){
    fail(endpoint,data,operation,"REQUEST_CONFLICT","请求编号已被不同内容或操作占用");
    return null;
  }
  if(previous){
    if(!route && state.routes.size<MAX_RECORDS*2)state.routes.set(routeKey,previous);
    if(previous.terminal)endpoint.emit(previous.terminal.event,{...previous.terminal.body},...previous.terminal.rest);
    else if(endpoint.queueStatusSupported) endpoint.emit("requestStatus",{event:operation,status:previous.status,...(operation==="printByFragments"&&{id:data.id})});
    return null;
  }
  if(state.requests.size>=MAX_RECORDS){
    fail(endpoint,data,operation,"BUSY","连接请求回执记录已达上限，勿盲目重试");
    return null;
  }
  const record={digest,operation,requestId,replyId,status:ipps[operation]?"RUNNING":"QUEUED",terminal:null};
  state.requests.set(requestKey,record);state.routes.set(routeKey,record);
  const statusBody=status=>({event:operation,status,...(operation==="printByFragments"&&{id:data.id})});
  let ippTimer;
  const guarded = {...endpoint,
    completeTransferFailure(code){
      if(record.finished||!["render-pdf","render-jpeg"].includes(operation))return;
      record.finished=true;
      record.status=code==="RESULT_UNKNOWN"?"RESULT_UNKNOWN":"FAILED";
    },
    state(status){
      if(record.finished || !["QUEUED","RUNNING"].includes(status))return;
      record.status=status;
      if(endpoint.queueStatusSupported && !ipps[operation]) endpoint.emit("requestStatus",statusBody(status));
    },
    emit(event,first,...rest){
      const isTerminal=event===terminalEvent(operation,false)||event===terminalEvent(operation,true);
      if(isTerminal){
        if(record.finished)return false;
        record.finished=true;
        if(ippTimer)clearTimeout(ippTimer);
        const failed=ipps[operation]?!!(first?.type||first?.code||first?.msg):event==="error"||event.endsWith("-error");
        record.status= first?.code==="RESULT_UNKNOWN"?"RESULT_UNKNOWN":
          first?.code==="QUEUE_EXPIRED"?"QUEUE_EXPIRED":failed?"FAILED":"SUCCESS";
        // Never cache a rendered document or an arbitrary IPP response. Replay
        // compact unambiguous terminal metadata only; otherwise expose state.
        if((!ipps[operation] && !first?.buffer) || (ipps[operation] && failed && rest.every(x=>x==null))){
          const body={...first};
          try{if(Buffer.byteLength(JSON.stringify(body))<=8192)record.terminal={event,body,rest};}catch{}
        }
      }
      return endpoint.emit(event,first,...rest);
    },
  };
  if(ipps[operation]) {
    ippTimer=setTimeout(()=>guarded.emit(ipps[operation],{type:"RESULT_UNKNOWN",code:"RESULT_UNKNOWN",msg:"IPP请求结果未知，请人工核对，勿自动重发"},null),120000);
    ippTimer.unref?.();
  }
  return guarded;
}
function ownStatuses(generation,replyId,ids){
  const state=sessions.get(generation);
  if(!state)return [];
  const allowed=new Set(ids);
  return [...state.requests.values()].filter(r=>["news","render-print","printByFragments"].includes(r.operation)&&r.replyId===replyId&&allowed.has(r.requestId))
    .map(r=>({requestId:r.requestId,operation:r.operation,status:r.status}));
}
module.exports={protectRequest,ownStatuses};
