const {test} = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const {Writable} = require('node:stream')
const {setTimeout: wait} = require('node:timers/promises')
const {fresh} = require('./register.cjs')
const {minimal, common} = require('mavlink-mappings')
const {send, MavLinkProtocolV2, MavLinkPacketSplitter, MavLinkPacketParser} = require('node-mavlink')
const {MavlinkConnection} = fresh('main/mavlink/connection.ts')
const {motorTestHold} = fresh('renderer/src/utils/motorTestHold.ts')
const host = '127.0.0.1'

async function until(fn, timeout=2000) {
  const end = performance.now()+timeout
  while (!fn()) {
    assert.ok(performance.now()<end, 'TCP condition timed out: '+fn)
    await wait(10)
  }
}
async function frame(mode, sys=1, comp=1) {
  const out=[]
  const w=new Writable({write(b,_,done){ out.push(b); done() }})
  const hb=new minimal.Heartbeat()
  hb.customMode=mode
  hb.mavlinkVersion=3
  await send(w,hb,new MavLinkProtocolV2(sys,comp))
  return Buffer.concat(out)
}
async function router(t) {
  const peers=[], clients=[]
  const server=net.createServer(socket=>{
    const sent=[]
    const peer={socket,sent,closed:false}
    peers.push(peer)
    const parser=socket.pipe(new MavLinkPacketSplitter()).pipe(new MavLinkPacketParser())
    socket.on('error',()=>{})
    socket.on('close',()=>{ peer.closed=true })
    parser.on('data',p=>{
      const c=minimal.REGISTRY[p.header.msgid] || common.REGISTRY[p.header.msgid]
      sent.push({name:c.MSG_NAME,header:p.header,f:p.protocol.data(p.payload,c)})
    })
  })
  async function listen(port=0) {
    await new Promise(resolve=>server.listen(port,host,resolve))
    return server.address().port
  }
  const port=await listen()
  function client() {
    const rx=[], states=[]
    const conn=new MavlinkConnection(m=>rx.push(m),s=>states.push(s))
    clients.push(conn)
    conn.connect({kind:'tcp',host,port})
    assert.doesNotMatch(conn.getStatus().error || '', /not implemented/)
    return {conn,rx,states}
  }
  t.after(()=>{
    clients.forEach(c=>c.disconnect())
    peers.forEach(p=>p.socket.destroy())
    server.close()
  })
  return {peers,client,server,port,listen}
}

test('split and joined TCP frames use the common codec and 255/190 heartbeat',async t=>{
  const {client,peers}=await router(t)
  const {rx}=client()
  await until(()=>peers.length)
  const p=peers[0], first=await frame(19)
  for (const part of [first.subarray(0,1),first.subarray(1,9),first.subarray(9)]) {
    p.socket.write(part)
    await wait(25)
  }
  p.socket.write(Buffer.concat([await frame(2),await frame(9)]))
  await until(()=>rx.length===3)
  assert.deepEqual(rx.map(m=>m.fields.customMode),[19,2,9])
  await until(()=>p.sent.length>=2,2500)
  assert.ok(p.sent.every(m=>m.name==='HEARTBEAT' && m.header.sysid===255 && m.header.compid===190))
})
test('garbage and a bad CRC between good frames are discarded',async t=>{
  const {client,peers}=await router(t)
  const {rx}=client()
  await until(()=>peers.length)
  const bad=await frame(5)
  bad[bad.length-1]^=42
  peers[0].socket.write(Buffer.concat([await frame(19),Buffer.from('rubbish'),bad,await frame(23)]))
  await until(()=>rx.length>=2)
  assert.deepEqual(rx.map(m=>m.fields.customMode),[19,23])
})
test('no board heartbeat for 3 s retires a busy socket, decoder and session',async t=>{
  const {client,peers}=await router(t)
  const {conn,rx,states}=client()
  await until(()=>peers.length)
  const wire=peers[0].socket
  wire.write(await frame(19))
  await until(()=>rx.length)
  const session=conn.getStatus().session
  const echo=await frame(3,255,191)
  const interval=setInterval(()=>{ if(!wire.destroyed) wire.write(echo) },200)
  t.after(()=>clearInterval(interval))
  await wait(1800)
  assert.equal(peers.length,1)
  await until(()=>peers.length===2,4000)
  assert.ok(states.some(s=>!s.connected && s.waiting && s.session!==session))
  assert.ok(peers[0].closed)
  const p=peers[1]
  p.socket.write(await frame(2))
  await until(()=>rx.length===2)
  assert.notEqual(rx[1].session,session)
  conn.sendCommandLong({session,command:400,params:[1]})
  conn.sendParamSet({session,id:'TEST',value:1})
  conn.sendManualControl({session,x:100,y:0,z:500,r:0,buttons:0})
  await wait(150)
  assert.ok(p.sent.length && p.sent.every(m=>m.name==='HEARTBEAT'))
})
test('refused connection retries, Disconnect cancels the next retry',async t=>{
  const {client,server,listen,port,peers}=await router(t)
  await new Promise(resolve=>server.close(resolve))
  const {states,conn}=client()
  await until(()=>states.some(s=>s.error && s.waiting))
  await listen(port)
  await until(()=>peers.length)
  peers[0].socket.destroy()
  await until(()=>!conn.getStatus().connected)
  conn.disconnect()
  await wait(1400)
  assert.equal(peers.length,1)
  assert.equal(conn.getStatus().waiting,undefined)
})
test('Disconnect stops an active simulated motor test and stick stream before FIN',async t=>{
  const {client,peers}=await router(t)
  const {conn,rx}=client()
  await until(()=>peers.length)
  const p=peers[0]
  p.socket.write(await frame(19))
  await until(()=>rx.length)
  const session=rx[0].session
  const hold=motorTestHold(()=>({session:conn.getStatus().session,ready:conn.getStatus().connected}),
    (i,v,s)=>conn.sendCommandLong({session:s,command:209,params:[i,0,v,1]}))
  t.after(()=>hold.stop())
  hold.start(1,10)
  conn.sendManualControl({session,x:100,y:0,z:500,r:0,buttons:0})
  await until(()=>p.sent.some(m=>m.name==='MANUAL_CONTROL'))
  conn.disconnect()
  await until(()=>p.closed)
  assert.deepEqual(p.sent.filter(m=>m.name==='COMMAND_LONG').map(m=>m.f.param3),[10,0])
  assert.deepEqual(p.sent.filter(m=>m.name==='MANUAL_CONTROL').map(m=>m.f.x),[100,0])
  await wait(600)
  assert.equal(peers.length,1)
  assert.equal(conn.hbTimer,null)
})
test('two TCP clients receive full independent streams, losing one leaves the other intact',async t=>{
  const {client,peers}=await router(t)
  const a=client()
  await until(()=>peers.length===1)
  const b=client()
  await until(()=>peers.length===2)
  const stream=Buffer.concat(await Promise.all([19,0,2].map(n=>frame(n))))
  for (const p of peers) p.socket.write(stream)
  await until(()=>a.rx.length===3 && b.rx.length===3)
  a.conn.disconnect()
  peers[1].socket.write(await frame(19))
  await until(()=>b.rx.length===4)
  assert.deepEqual(a.rx.map(m=>m.fields.customMode),[19,0,2])
  assert.deepEqual(b.rx.map(m=>m.fields.customMode),[19,0,2,19])
})

test('open socket without a board heartbeat blocks new commands but preserves explicit Disarm',async t=>{
  const {client,peers}=await router(t)
  const {conn}=client()
  await until(()=>peers[0]?.sent.length)
  const session=conn.getStatus().session
  conn.sendCommandLong({session,command:400,params:[1]})
  conn.sendManualControl({session,x:42,y:0,z:500,r:0,buttons:0})
  conn.sendParamSet({session,id:'TEST',value:1})
  conn.sendCommandLong({session,command:400,params:[0]})
  await wait(120)
  assert.deepEqual(peers[0].sent.filter(m=>m.name!=='HEARTBEAT').map(m=>[m.name,m.f.command,m.f.param1]),
    [['COMMAND_LONG',400,0]])
})

test('a second socket cannot inherit a partial frame or interrupted motor test',async t=>{
  const {client,peers}=await router(t)
  const {conn,rx}=client()
  await until(()=>peers.length)
  const hb=await frame(19)
  peers[0].socket.write(Buffer.concat([hb,hb.subarray(0,7)]))
  await until(()=>rx.length===1)
  const hold=motorTestHold(()=>({session:conn.getStatus().session,ready:conn.getStatus().connected}),
    (i,v,s)=>conn.sendCommandLong({session:s,command:209,params:[i,0,v,1]}))
  t.after(()=>hold.stop())
  hold.start(1,10)
  await until(()=>peers[0].sent.some(m=>m.name==='COMMAND_LONG'))
  peers[0].socket.destroy()
  await until(()=>peers.length===2)
  peers[1].socket.write(Buffer.concat([hb.subarray(7),await frame(0)]))
  await until(()=>rx.length>=2)
  await wait(350)
  assert.deepEqual(rx.map(m=>m.fields.customMode),[19,0])
  assert.deepEqual(peers[1].sent.map(m=>m.name),['HEARTBEAT'])
})
