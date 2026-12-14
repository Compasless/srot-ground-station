// Run after npm run build. Chromium loads only the compiled renderer, with no Electron bridge.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let browser
before(async () => {
  browser = await chromium.launch({
    channel: process.env.BONDOR_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chrome'),
    args: ['--allow-file-access-from-files']
  })
})
after(async () => browser?.close())

async function screen(t) {
  const page = await browser.newPage({ viewport: { width: 1264, height: 781 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  t.after(async () => { await page.close(); assert.deepEqual(errors, []) })
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => {
    window.bondor = {
      getSettings: async () => ({}), getStatus: async () => ({ connected: false }),
      onStatus: fn => { window.statusEvent = fn },
      onMessage: fn => {
        window.rx = (name, fields) => fn({ name, fields, ts: Date.now(), session: 1,
          sourceSystem: 1, sourceComponent: 1 })
      }
    }
  })
  await page.goto(pathToFileURL(path.resolve(__dirname, '../out/renderer/index.html')).href)
  await page.getByText('Connect', { exact: true }).waitFor()
  return page
}

async function feed(page) {
  await page.evaluate(() => {
    window.statusEvent({ connected: true, session: 1, kind: 'tcp' })
    const fields = ['ATC_RAT_RLL_IMAX', 'SERVO1_ROLE', 'SERVO1_FUNCTION']
    fields.forEach((paramId, paramIndex) => window.rx('PARAM_VALUE',
      { paramId, paramIndex, paramCount: fields.length, paramValue: paramIndex ? 1 : 0.444 }))
    window.rx('AUTOPILOT_VERSION', { middlewareSwVersion: 20 })
  })
  // Use the renderer clock so its earlier parameter flush runs before test heartbeats.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150)))
}

test('Dive centres level and moves the horizon opposite bow-up and right bank', async t => {
  const page = await screen(t)
  await feed(page)
  for (const [pitch, roll] of [[0, 0], [10, 15], [-10, -15]]) {
    await page.evaluate(([pitch, roll]) => {
      window.rx('HEARTBEAT', { baseMode: 81, customMode: 19 })
      window.rx('ATTITUDE', { pitch: pitch * Math.PI / 180, roll: roll * Math.PI / 180, yaw: 0 })
    }, [pitch, roll])
    await page.getByText('R ' + roll + '° · P ' + pitch + '°').waitFor()
    const { y, size, angle } = await page.locator('svg g[transform] > rect[fill="#4a7fb5"]').evaluate(rect => {
      const svg = rect.ownerSVGElement
      const m = new DOMMatrix(getComputedStyle(svg.parentElement).transform)
      return { y: rect.parentElement.transform.baseVal[0].matrix.f, size: svg.viewBox.baseVal.height,
        angle: Math.atan2(m.b, m.a) * 180 / Math.PI }
    })
    assert.ok(Math.abs(y - size * (0.5 + pitch / 60)) < 0.01, 'pitch ' + pitch + ' horizon at ' + y)
    assert.ok(Math.abs(angle + roll) < 0.01)
  }
})

test('Setup motor controls require explicit CLEAR and stop offering tests on unknown Hall data', async t => {
  const page = await screen(t)
  await feed(page)
  await page.evaluate(() => {
    window.rx('HEARTBEAT', {baseMode: 209, customMode: 19})
    window.rx('NAMED_VALUE_FLOAT', { name: 'FRAME_ACT', value: 4 })
  })
  await page.getByText('Setup', {exact: true}).click()
  await page.getByRole('tab', {name:'Motors'}).click()
  const motor = page.getByRole('button', {name: /^M1\b/})
  const all = page.getByRole('button', {name:'Run all'})
  const named = (name, value) => page.evaluate(([name, value]) => {
    window.rx('HEARTBEAT', {baseMode: 209, customMode: 19})
    window.rx('NAMED_VALUE_FLOAT', {name, value})
  }, [name, value])
  await motor.waitFor()
  assert.ok(await motor.isDisabled() && await all.isDisabled())
  await named('KILL', 0)
  assert.ok(await motor.isDisabled())
  await named('KILL_FAULT', 0)
  assert.ok(await motor.isEnabled() && await all.isEnabled())
  await named('KILL_FAULT', NaN)
  assert.ok(await motor.isDisabled())
  await named('KILL_FAULT', 0)
  await named('KILL', 1)
  assert.ok(await motor.isDisabled() && await all.isDisabled())
  assert.ok(await page.getByRole('button', {name:'Disarm', exact:true}).isEnabled())
})

test('Tuning IMAX help stays inside its column', async t => {
  const page = await screen(t)
  await feed(page)
  await page.getByText('Tuning', { exact: true }).click()
  const help = page.getByText(/^ATC_RAT_RLL_IMAX/)
  assert.ok(await help.evaluate(e => e.getBoundingClientRect().right <= e.parentElement.getBoundingClientRect().right + 1))
})

test('Parameters displays the board defaults version without an editable input', async t => {
  const page = await screen(t)
  await feed(page)
  await page.evaluate(() => {
    window.rx('HEARTBEAT', {baseMode: 81, customMode: 19})
    window.rx('PARAM_VALUE', {paramId:'SYS_PARAM_VER',paramIndex:3,paramCount:4,paramValue:4})
  })
  await page.getByText('Parameters', {exact:true}).click()
  await page.getByText('Other', {exact:true}).click()
  const row = page.locator('.MuiStack-root').filter({has:page.getByText('Parameter defaults version', {exact:true})}).last()
  assert.equal(await row.locator('input').inputValue(), '4')
  assert.ok(await row.locator('input').isDisabled())
  assert.ok(await page.getByRole('button', {name:'Export', exact:true}).isEnabled())
})

test('Payload function selector fits inside its channel card', async t => {
  const page = await screen(t)
  await feed(page)
  await page.getByText('Payload', { exact: true }).click()
  const field = page.getByRole('combobox', { name: 'Function' }).first()
  assert.ok(await field.evaluate(e => e.getBoundingClientRect().right <= e.closest('.MuiCard-root').getBoundingClientRect().right))
})

test('Modes gates moves and manoeuvres on the most recent board heartbeat', async t => {
  const page = await screen(t)
  await feed(page)
  await page.getByText('Modes', {exact:true}).click()
  const move = page.getByRole('button', {name:'Send move'})
  const spin = page.getByRole('button', {name:'Yaw spin'})
  const pattern = page.getByRole('button', {name:'Pattern'})
  for (const [armed, customMode, moves, spins] of [
    [false, 19, false, false], [true, 9, false, false], [true, 19, true, true],
    [true, 23, true, false], [false, 9, false, false]
  ]) {
    await page.evaluate(([armed, customMode]) => window.rx('HEARTBEAT',
      {baseMode:armed ? 209 : 81, customMode}), [armed, customMode])
    await page.getByText(armed ? 'ARMED' : 'DISARMED', {exact:true}).waitFor()
    assert.equal(await move.isEnabled(), moves)
    assert.equal(await spin.isEnabled(), spins)
    assert.equal(await pattern.isEnabled(), spins)
    assert.ok(await page.getByRole('button', {name:'Surface', exact:true}).isEnabled())
  }
})

test('Analyze keeps Record visible when the signal list grows', async t => {
  const page = await screen(t)
  await feed(page)
  await page.getByText('Analyze', { exact: true }).click()
  const record = page.getByRole('button', { name: 'Record', exact: true })
  await record.click()
  const stop = page.getByRole('button', { name: 'Stop and save' })
  const y = await stop.evaluate(e => e.getBoundingClientRect().top)
  await page.evaluate(() => {
    for (let i = 0; i < 120; i++) window.rx('NAMED_VALUE_FLOAT', { name: 'SENSOR_' + i, value: i })
  })
  await page.getByText('SENSOR_119', { exact: true }).waitFor()
  assert.equal(await stop.evaluate(e => e.getBoundingClientRect().top), y)
  assert.ok(await stop.evaluate(e => e.getBoundingClientRect().bottom <= innerHeight))
  await page.getByText('SENSOR_119', { exact: true }).scrollIntoViewIfNeeded()
  await page.getByText('Parameters', { exact: true }).click()
  await page.getByText('Analyze', { exact: true }).click()
  assert.equal(await stop.evaluate(e => e.getBoundingClientRect().top), y)
})

test('Connect transfers focus before hiding the invoking button and restores it on cancel', async t => {
  const page = await screen(t)
  const button = page.getByRole('button', { name: 'Connect', exact: true })
  await page.evaluate(() => {
    const set = Element.prototype.setAttribute
    Element.prototype.setAttribute = function (key, value) {
      if (key === 'aria-hidden' && String(value) === 'true' && this.contains(document.activeElement))
        window.hiddenFocus = true
      return set.call(this, key, value)
    }
  })
  await button.click()
  await page.getByText('Cancel').click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => !!window.hiddenFocus), false)
  assert.ok(await button.evaluate(e => document.activeElement === e))
})

test('Modes keeps drafts separate across incompatible move units', async t => {
  const page = await screen(t)
  await feed(page)
  await page.getByText('Modes', { exact: true }).click()
  const choose = async name => {
    await page.getByRole('combobox', { name: 'Move' }).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  const field = name => page.getByRole('textbox', { name, exact: true })
  const send = page.getByRole('button', { name: 'Send move' })
  // The renderer has a synthetic IPC sink only, with no Electron or vehicle connection.
  const heartbeat = () => page.evaluate(() => {
    window.bondor.sendCommandLong = msg => { window.lastParams = msg.params }
    window.rx('HEARTBEAT', { baseMode: 209, customMode: 19 })
  })
  const speed = field('speed 0..1')
  await speed.fill('0.3')
  await choose('Turn')
  const yaw = field('yaw rate deg/s (0 = default)')
  assert.equal(await yaw.inputValue(), '0')
  await heartbeat()
  await page.getByText('ARMED', { exact: true }).waitFor()
  await yaw.fill('0.5')
  assert.ok(await send.isDisabled())
  assert.equal(await yaw.getAttribute('aria-invalid'), 'true')
  await yaw.fill('30')
  assert.equal(await yaw.getAttribute('aria-invalid'), 'false')
  await field('degrees').fill('90')
  await choose('Measured distance')
  await field('Velocity cap (m/s)').fill('0.2')
  await choose('Forward')
  assert.equal(await speed.inputValue(), '0.3')
  assert.equal(await field('duration s').inputValue(), '3')
  await choose('Turn')
  assert.equal(await yaw.inputValue(), '30')
  assert.equal(await field('degrees').inputValue(), '90')
  await heartbeat()
  await send.click()
  assert.deepEqual(await page.evaluate(() => window.lastParams), [4, 90, 30, 0, 30])
  await choose('Forward')
  await heartbeat()
  await send.click()
  assert.deepEqual(await page.evaluate(() => window.lastParams), [0, 3, 0.3, 0, 30])
})
