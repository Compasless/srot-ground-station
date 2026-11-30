const assert = require('node:assert/strict')
const { test } = require('node:test')
const dgram = require('node:dgram')
const { Writable } = require('node:stream')
const { fresh } = require('./register.cjs')
const { send, MavLinkProtocolV2, MavLinkPacketSplitter, MavLinkPacketParser } = require('node-mavlink')
const { minimal, common, ardupilotmega } = require('mavlink-mappings')
const { MavlinkConnection } = fresh('main/mavlink/connection.ts')
const REGISTRY = {...minimal.REGISTRY,...common.REGISTRY,...ardupilotmega.REGISTRY}
const MAGIC = Object.fromEntries(Object.values(REGISTRY).map(c => [c.MSG_ID,c.MAGIC_NUMBER]))
async function encode(message, sysid=1, compid=1) {
  const buffers = []
  const tx = new Writable({write(buf,_enc,done){buffers.push(Buffer.from(buf));done()}})
  await send(tx,message,new MavLinkProtocolV2(sysid,compid))
  return Buffer.concat(buffers)
}
async function until(check, limit=1500) {
  const end=performance.now()+limit
  while(!check()) {
    if(performance.now()>end) throw new Error('loopback condition timed out')
    await new Promise(resolve=>setTimeout(resolve,10))
  }
}

test('actual loopback UDP and MAVLink codecs exchange heartbeat, command, scoped ACK and signed RPM', async t => {
  const peer=dgram.createSocket('udp4')
  await new Promise(resolve=>peer.bind(0,'127.0.0.1',resolve))
  const peerPort=peer.address().port
  const rx=[], tx=[]
  const splitter=new MavLinkPacketSplitter({}, {magicNumbers:MAGIC})
  const parser=new MavLinkPacketParser()
  splitter.pipe(parser)
  peer.on('message',buf=>splitter.write(buf))
  parser.on('data',packet=>{
    const clazz=REGISTRY[packet.header.msgid]
    tx.push({header:packet.header,data:packet.protocol.data(packet.payload,clazz),name:clazz.MSG_NAME})
  })
  const conn=new MavlinkConnection(m=>rx.push(m),()=>{})
  t.after(()=>{conn.disconnect();peer.close();splitter.destroy();parser.destroy()})
  conn.connect({kind:'udp',localPort:0,host:'127.0.0.1',port:peerPort})
  await until(()=>conn.getStatus().connected)
  const local=conn.link.socket.address().port
  await until(()=>tx.some(m=>m.name==='HEARTBEAT'))
  const outgoingHb=tx.find(m=>m.name==='HEARTBEAT')
  assert.equal(outgoingHb.header.sysid,255)
  assert.equal(outgoingHb.header.compid,190)
  const hb=new minimal.Heartbeat();hb.baseMode=128;hb.customMode=23
  const foreign=new minimal.Heartbeat();foreign.baseMode=0
  peer.send(await encode(hb),local,'127.0.0.1')
  peer.send(await encode(foreign,255,191),local,'127.0.0.1')
  conn.sendCommandLong({command:31000,params:[0,3,0.5,0,30]})
  await until(()=>tx.some(m=>m.name==='COMMAND_LONG'))
  const command=tx.find(m=>m.name==='COMMAND_LONG').data
  assert.equal(command.targetSystem,1)
  assert.equal(command.targetComponent,1)
  assert.equal(command.command,31000)
  assert.equal(command.param3,0.5)
  for(const component of [191,190]) {
    const ack=new common.CommandAck();ack.command=31000;ack.result=0;ack.progress=100
    ack.targetSystem=255;ack.targetComponent=component
    peer.send(await encode(ack),local,'127.0.0.1')
  }
  const EscStatus=REGISTRY[291]; const rpm=new EscStatus()
  rpm.index=0;rpm.rpm=[120,-80,0,200];rpm.timeUsec=123456n
  rpm.voltage=[0,0,0,0];rpm.current=[0,0,0,0]
  peer.send(await encode(rpm),local,'127.0.0.1')
  await until(()=>rx.some(m=>m.name==='ESC_STATUS'))
  assert.equal(rx.filter(m=>m.name==='HEARTBEAT').length,1)
  assert.equal(rx.filter(m=>m.name==='COMMAND_ACK').length,1)
  assert.deepEqual(rx.find(m=>m.name==='ESC_STATUS').fields.rpm,[120,-80,0,200])
  assert.ok(rx.every(m=>m.session===conn.getStatus().session))
})

test('Bondor refuses a shared UDP port and leaves every datagram with the incumbent companion', async t => {
  const {UdpLink}=fresh('main/mavlink/udpLink.ts')
  const incumbent=dgram.createSocket({type:'udp4',reuseAddr:true})
  const sender=dgram.createSocket('udp4')
  await new Promise(resolve=>incumbent.bind(0,'0.0.0.0',resolve))
  const port=incumbent.address().port
  const status=[];let incumbentCount=0,challengerCount=0
  incumbent.on('message',()=>incumbentCount++)
  const challenger=new UdpLink({kind:'udp',localPort:port},{onData:()=>challengerCount++,onStatus:s=>status.push(s)})
  t.after(()=>{challenger.close();incumbent.close();sender.close()})
  await until(()=>status.some(s=>s.conflict))
  for(let i=0;i<20;i++) await new Promise((resolve,reject)=>sender.send(Buffer.from([i]),port,'127.0.0.1',e=>e?reject(e):resolve()))
  await until(()=>incumbentCount+challengerCount===20)
  assert.equal(status.at(-1).connected,false)
  assert.equal(challengerCount,0)
  assert.equal(incumbentCount,20)
})
