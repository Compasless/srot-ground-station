const assert=require('node:assert/strict')
const {test}=require('node:test')
const {EventEmitter}=require('node:events')
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
const {root}=require('./register.cjs')

test('disconnect during serial open retires the late descriptor without toggling DTR or reviving the link',()=>{
  const ports=[]
  class FakePort extends EventEmitter {
    constructor(opts){super();this.baud=opts.baudRate;this.isOpen=false;this.writable=true;this.closes=0;this.sets=[];this.writes=[];ports.push(this)}
    open(done){this.finishOpen=()=>{this.isOpen=true;done(null)}}
    close(){this.closes++;this.isOpen=false;this.emit('close')}
    set(value,done){this.sets.push(value);done()}
    write(value){this.writes.push(value)}
  }
  const code=ts.transpileModule(fs.readFileSync(root+'/main/mavlink/serialLink.ts','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText
  const module={exports:{}}
  vm.runInNewContext(code,{module,exports:module.exports,require:n=>{if(n==='../../shared/protocol')return require(root+'/shared/protocol.ts');if(n==='serialport')return {SerialPort:FakePort};throw new Error(n)}})
  const statuses=[],data=[]
  const link=new module.exports.SerialLink({kind:'serial',path:'/dev/fake'},{onStatus:s=>statuses.push(s),onData:b=>data.push(b)})
  assert.equal(ports[0].baud,1000000)
  const bridge=new module.exports.SerialLink({kind:'serial',path:'/dev/bridge',baud:115200},{onStatus:()=>{},onData:()=>{}})
  assert.equal(ports[1].baud,115200)
  bridge.close()
  ports[1].finishOpen()
  link.close()
  ports[0].finishOpen()
  ports[0].emit('data',Buffer.from([1,2,3]))
  link.write(Buffer.from([4]))
  assert.equal(ports[0].isOpen,false)
  assert.equal(ports[0].closes,1)
  assert.equal(ports[0].sets.length,0)
  assert.equal(ports[0].writes.length,0)
  assert.equal(statuses.length,0)
  assert.equal(data.length,0)
})
