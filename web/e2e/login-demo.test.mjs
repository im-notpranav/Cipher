// Run with Node 24+ from any directory using node --test <path to this file>.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { examples } from '../src/components/signInQueries.ts'

test('each employee has the two verified queries in presentation order', () => {
  const guide = readFileSync(new URL('../../docs/role-queries.md', import.meta.url), 'utf8')
  const sql = [...guide.replaceAll('\r\n', '\n').matchAll(/```sql\n([\s\S]*?)\n```/g)].map((m) => m[1])
  assert.equal(sql.length, 10)
  const roles = ['security_admin', 'support', 'analyst', 'auditor', 'kyc_officer']
  roles.forEach((role, index) => {
    const pair = examples[role]
    assert.deepEqual(
      pair.map((q) => q.sql),
      sql.slice(index * 2, index * 2 + 2),
    )
    assert.ok(pair.every((q) => q.title && q.explanation))
  })
  assert.match(examples.analyst[0].explanation, /AGGREGATE_REQUIRED/)
})
