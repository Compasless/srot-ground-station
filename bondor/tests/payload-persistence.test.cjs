const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const { root } = require('./register.cjs')

test('payload guidance distinguishes automatic persistence from a live read-back', () => {
  const view = fs.readFileSync(root + '/renderer/src/views/PayloadView.tsx', 'utf8')
  const text = view.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  assert.doesNotMatch(text, /lost on reboot/i)
  assert.match(text, /automatically/i)
  assert.match(text, /read-back/i)
  assert.match(text, /queued/i)
})
