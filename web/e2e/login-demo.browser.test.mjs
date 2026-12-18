import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build, createServer } from 'vite'
import { examples } from '../src/components/signInQueries.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const button = (page, name) => page.getByRole('button', { name, exact: true })

async function openLogin(t, enabled) {
  process.env.NODE_ENV = 'development'
  process.env.VITE_QUERY_DEMO = enabled ? '1' : '0'
  const server = await createServer({
    root,
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: false },
  })
  t.after(() => server.close())
  await server.listen()
  const browser = await chromium.launch({ channel: process.env.CIPHER_TEST_BROWSER || 'chrome' })
  t.after(() => browser.close())
  const context = await browser.newContext({ reducedMotion: 'reduce' })
  context.setDefaultTimeout(15000)
  // No login credentials or database required. Fail if previewing initiates any other API call.
  const unexpected = []
  await context.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path !== '/api/auth/me') unexpected.push(path)
    return route.fulfill({ status: 401, json: { reason_code: 'UNAUTHENTICATED' } })
  })
  t.after(() => assert.deepEqual(unexpected, []))
  const page = await context.newPage()
  await page.goto(server.resolvedUrls.local[0] + (enabled ? '' : '?demo=queries'))
  await button(page, 'Sign in').waitFor()
  return page
}

test('presentation mode opens the right login and copies the selected example', async (t) => {
  const page = await openLogin(t, true)
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (sql) => {
          window.testSQL = sql
        },
      },
    }),
  )
  await button(page, 'Demo queries').press('Enter')
  for (const [name, username, role] of [
    ['Meera', 'meera', 'security_admin'],
    ['Arjun', 'arjun', 'support'],
    ['Kavya', 'kavya', 'analyst'],
    ['Farhan', 'farhan', 'auditor'],
    ['Leela', 'leela', 'kyc_officer'],
  ]) {
    await page.getByRole('button', { name: new RegExp(name) }).click()
    for (const query of examples[role]) {
      await button(page, query.title).click()
      await button(page, 'Copy SQL').click()
      await button(page, 'Copied').waitFor()
      assert.equal(await page.evaluate(() => window.testSQL), query.sql)
    }
    const destination = role === 'security_admin' ? 'Compare' : 'Console'
    const opened = page.context().waitForEvent('page')
    await page.getByRole('link', { name: 'Open ' + destination }).click()
    const login = await opened
    assert.equal(await login.getByLabel('Username', { exact: true }).inputValue(), username)
    assert.equal(new URL(login.url()).hash, '#/' + destination.toLowerCase())
    await login.close()
  }
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw Error('Blocked')
    }
  })
  await button(page, examples.kyc_officer[0].title).click()
  await button(page, 'Copy SQL').click()
  await page.getByRole('alert').waitFor()
  assert.equal(await page.locator('pre').innerText(), examples.kyc_officer[0].sql)
  await button(page, 'Sign in').click()
  assert.equal(await page.getByLabel('Username', { exact: true }).inputValue(), 'leela')
})

test('disabled presentation mode ignores a direct demo link', async (t) => {
  const page = await openLogin(t, false)
  await page.getByLabel('Username', { exact: true }).waitFor()
  assert.equal(await button(page, 'Demo queries').count(), 0)
  assert.equal(await page.getByRole('heading', { name: 'Demo queries' }).count(), 0)
})

test('production excludes presentation UI and examples even when explicitly enabled', async () => {
  process.env.NODE_ENV = 'production'
  process.env.VITE_QUERY_DEMO = '1'
  const result = await build({ root, logLevel: 'error', build: { write: false } })
  const chunks = [result]
    .flat()
    .flatMap((r) => r.output)
    .filter((o) => o.type === 'chunk')
  assert.ok(chunks.length)
  for (const chunk of chunks) {
    assert.ok(!/Demo queries|SignInDemo|CUST100001|CIF-007IS5OP/.test(chunk.code), chunk.fileName)
  }
})
