'use strict';
function createMediaCommandClient(send, {timeoutMs=5000,maxPending=12}={}) {
  const pending=new Map();let sequence=0;
  function request(op,payload={}) {
    if (!['select','seek','mediaPlayPause','mediaNext','mediaPrev'].includes(op) || (op!=='select' && !payload.sessionId)) return Promise.resolve({ok:false,reason:'no-session'});
    if(pending.size>=maxPending) return Promise.resolve({ok:false,reason:'busy'});
    const id=`${Date.now()}-${++sequence}`;
    return new Promise((resolve)=>{
      const finish=(result)=>{const entry=pending.get(id);if(!entry)return;clearTimeout(entry.timer);pending.delete(id);resolve(result);};
      const timer=setTimeout(()=>finish({ok:false,reason:'timeout'}),timeoutMs);
      pending.set(id,{finish,timer});
      try {if(send({id,op,...payload})===false) finish({ok:false,reason:'unavailable'});} catch {finish({ok:false,reason:'unavailable'});}
    });
  }
  function accept(message){const entry=message && pending.get(message.id);if(entry) entry.finish({ok:message.ok===true,reason:String(message.reason || '')});}
  function reset(){for(const entry of [...pending.values()])entry.finish({ok:false,reason:'unavailable'});}
  return {request,accept,reset};
}
module.exports={createMediaCommandClient};
