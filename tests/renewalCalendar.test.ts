import test from 'node:test'
import assert from 'node:assert/strict'
import { renewalCalendar } from '../src/files'
import { makeTranslator } from '../src/i18n'
import type { Renewal } from '../src/model'

const domain: Renewal = {
  kind: 'domain', id: 'web', name: 'example.org', notes: '', expiresOn: '2027-01-01',
  registrar: 'Example', autoRenew: false, annualCost: 12, projectId: null,
}
const subscription: Renewal = {
  kind: 'subscription', id: 'app', name: 'Cloud, Pro', notes: 'One; two\n' + '界'.repeat(50),
  provider: 'Example', cycle: 'Monthly', amount: 10, billsOn: '2027-02-15',
}

test('one calendar holds both all-day renewals with the same UIDs as individual exports', () => {
  const t = makeTranslator('en')
  const calendar = renewalCalendar([domain, subscription], t, 'en')
  assert.equal(calendar.match(/BEGIN:VCALENDAR/g)?.length, 1)
  assert.ok(calendar.endsWith('END:VCALENDAR\r\n'))
  assert.equal(calendar.match(/BEGIN:VEVENT/g)?.length, 2)
  assert.equal(calendar.match(/END:VEVENT/g)?.length, 2)
  assert.equal(calendar.match(/TRIGGER:-P7D/g)?.length, 2)
  for (const item of [domain, subscription]) {
    const single = renewalCalendar([item], t, 'en')
    const uid = single.match(/^UID:.+$/m)![0]
    assert.ok(calendar.includes(uid))
  }
  assert.ok(calendar.includes('DTSTART;VALUE=DATE:20270101\r\n'))
  assert.ok(calendar.includes('DTSTART;VALUE=DATE:20270215\r\n'))
  assert.ok(calendar.includes('Cloud\\, Pro'))
  assert.ok(calendar.replaceAll('\r\n ', '').includes('One\\; two\\n' + '界'.repeat(50)))
  for (const line of calendar.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75)
})
