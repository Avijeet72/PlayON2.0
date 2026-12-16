/**
 * PlayON Remote Worker · Stage 5
 * Cloudflare Worker + Durable Objects (WebSocket Hibernation API)
 * Pairing code: 8 digits, 10-minute expiry; one remote controller per room.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'no-store'
    };
    if (request.method === 'OPTIONS') return new Response(null, {headers:cors});
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const roomId = randomToken(18);
      const id = env.PLAYON_ROOMS.idFromName(roomId);
      const stub = env.PLAYON_ROOMS.get(id);
      const result = await stub.fetch('https://room.internal/create', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({roomId})});
      return json(await result.json(), 200, cors);
    }
    const match = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9_-]+)\/(pair|ws)$/);
    if (match) {
      const roomId = match[1];
      const id = env.PLAYON_ROOMS.idFromName(roomId);
      const stub = env.PLAYON_ROOMS.get(id);
      const path = match[2] === 'pair' ? '/pair' : '/ws';
      const response = await stub.fetch(new Request('https://room.internal' + path + url.search, request));
      if (match[2] === 'ws') return response;
      return new Response(response.body, {status:response.status, statusText:response.statusText, headers:{...Object.fromEntries(response.headers), ...cors}});
    }
    return json({error:'Not found'},404,cors);
  }
};

export class PlayOnRoom {
  constructor(state, env) { this.state=state; this.env=env; this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping','pong')); }
  async fetch(request) {
    const url=new URL(request.url);
    if(url.pathname==='/create' && request.method==='POST') {
      const existing=await this.state.storage.get('createdAt');
      if(existing && Date.now()-existing<10*60*1000) return json({error:'Room already exists'},409);
      const body=await request.json().catch(()=>({}));
      const pairingCode=String(crypto.getRandomValues(new Uint32Array(1))[0]%100000000).padStart(8,'0');
      const hostToken=randomToken(32);
      await this.state.storage.put({createdAt:Date.now(),expiresAt:Date.now()+10*60*1000,pairingCodeHash:await hash(pairingCode),hostTokenHash:await hash(hostToken),remoteTokenHash:null,failedPairs:0,lockedUntil:0});
      await this.state.storage.setAlarm(Date.now()+10*60*1000);
      return json({roomId:String(body.roomId||''),pairingCode,hostToken,expiresIn:600});
    }
    if(url.pathname==='/pair' && request.method==='POST') {
      const data=await request.json().catch(()=>({}));const record=await this.state.storage.get(['expiresAt','pairingCodeHash','remoteTokenHash','failedPairs','lockedUntil']);
      if(!record.expiresAt || Date.now()>record.expiresAt) return json({error:'Room expired. Create a new room on PlayON.'},410);
      if(record.lockedUntil>Date.now()) return json({error:'Pairing temporarily locked. Try again later.'},429);
      if(record.remoteTokenHash) return json({error:'A remote device is already paired.'},409);
      const supplied=await hash(String(data.pairingCode||''));
      if(!constantTimeEqual(supplied,record.pairingCodeHash||'')) {
        const attempts=(record.failedPairs||0)+1;await this.state.storage.put({failedPairs:attempts,lockedUntil:attempts>=6?Date.now()+60*1000:0});
        return json({error:'Invalid pairing code.'},401);
      }
      const remoteToken=randomToken(32);await this.state.storage.put({remoteTokenHash:await hash(remoteToken),pairedAt:Date.now()});
      return json({remoteToken},200);
    }
    if(url.pathname==='/ws') {
      if(request.headers.get('Upgrade')!=='websocket')return new Response('WebSocket required',{status:426});
      const role=url.searchParams.get('role');const token=url.searchParams.get('token')||'';
      if(!['host','remote'].includes(role))return new Response('Forbidden',{status:403});
      const record=await this.state.storage.get(['expiresAt','hostTokenHash','remoteTokenHash']);
      if(!record.expiresAt || Date.now()>record.expiresAt)return new Response('Room expired',{status:410});
      const tokenHash=await hash(token);const valid=role==='host'?constantTimeEqual(tokenHash,record.hostTokenHash||''):constantTimeEqual(tokenHash,record.remoteTokenHash||'');
      if(!valid)return new Response('Unauthorized',{status:401});
      const pair=new WebSocketPair();const client=pair[0],server=pair[1];server.accept();server.serializeAttachment({role});
      const peers=this.state.getWebSockets();
      if(role==='host') {for(const ws of peers){const a=ws.deserializeAttachment();if(a?.role==='host')ws.close(4001,'Host replaced');}}
      if(role==='remote') {for(const ws of peers){const a=ws.deserializeAttachment();if(a?.role==='remote')ws.close(4002,'Remote replaced');}}
      server.addEventListener('message',event=>this.onMessage(server,event.data));
      server.addEventListener('close',()=>{if(role==='remote')this.broadcast({type:'remoteDisconnected'});});
      if(role==='remote')this.broadcast({type:'paired'});
      return new Response(null,{status:101,webSocket:client});
    }
    return new Response('Not found',{status:404});
  }
  onMessage(sender,raw) {
    let msg;try{msg=JSON.parse(raw);}catch{return;}
    const role=sender.deserializeAttachment()?.role;
    if(!['host','remote'].includes(role))return;
    if(role==='remote' && msg.type==='command') this.sendRole('host',{type:'command',command:sanitizeCommand(msg.command)});
    if(role==='remote' && msg.type==='requestCatalog') this.sendRole('host',{type:'requestCatalog'});
    if(role==='host' && ['catalog','state','searchResults'].includes(msg.type)) this.sendRole('remote',sanitizeHostMessage(msg));
  }
  sendRole(role,data){for(const ws of this.state.getWebSockets()){if(ws.readyState!==1)continue;const a=ws.deserializeAttachment();if(a?.role===role){try{ws.send(JSON.stringify(data));}catch{}}}}
  broadcast(data){for(const ws of this.state.getWebSockets()){if(ws.readyState===1){try{ws.send(JSON.stringify(data));}catch{}}}}
  async alarm(){for(const ws of this.state.getWebSockets())ws.close(4000,'Room expired');await this.state.storage.deleteAll();}
}
function sanitizeCommand(c){if(!c||typeof c!=='object')return {};const a=String(c.action||'');if(['playPause','play','pause','next','previous'].includes(a))return {action:a};if(a==='volume')return {action:a,value:Math.max(0,Math.min(1,Number(c.value)||0))};if(a==='mute')return {action:a,value:!!c.value};if(a==='select'&&Number.isInteger(c.index)&&c.index>=0&&c.index<100000)return {action:a,index:c.index};if(a==='search')return {action:a,query:String(c.query||'').slice(0,100)};return {};}
function sanitizeHostMessage(m){if(m.type==='catalog')return {type:'catalog',channels:Array.isArray(m.channels)?m.channels.slice(0,10000).map((c,i)=>({index:i,name:String(c.name||'').slice(0,120),group:String(c.group||'').slice(0,80),logo:''})):[],currentIndex:Number.isInteger(m.currentIndex)?m.currentIndex:-1};if(m.type==='state')return {type:'state',currentIndex:Number.isInteger(m.currentIndex)?m.currentIndex:-1,playing:!!m.playing,volume:Math.max(0,Math.min(1,Number(m.volume)||0)),muted:!!m.muted};return {type:'searchResults',channels:Array.isArray(m.channels)?m.channels.slice(0,100).map(c=>({index:c.index,name:String(c.name||'').slice(0,120),group:String(c.group||'').slice(0,80)})):[]};}
function randomToken(bytes=24){const a=crypto.getRandomValues(new Uint8Array(bytes));return [...a].map(x=>x.toString(16).padStart(2,'0')).join('');}
async function hash(value){const data=new TextEncoder().encode(value);const digest=await crypto.subtle.digest('SHA-256',data);return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');}
function constantTimeEqual(a,b){if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
function json(data,status=200,headers={}){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8',...headers}});}
