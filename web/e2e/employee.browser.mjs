import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
const base = process.env.CIPHER_BROWSER_URL
if (!base || new URL(base).hostname !== '127.0.0.1' || !process.env.CIPHER_TEST_PASSWORD)
  throw Error('Start the temporary employee test server')
const screenshots = process.env.CIPHER_SCREENSHOTS
const errors = []
const browser = await chromium.launch({ channel: process.env.CIPHER_TEST_BROWSER || 'chrome' })
async function visit(user) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(9000)
  page.on('pageerror', (err) => errors.push(err.name))
  await page.goto(base)
  await page.getByLabel('Username', { exact: true }).fill(user)
  await page.getByLabel('Password', { exact: true }).fill(process.env.CIPHER_TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('navigation').waitFor()
  return page
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 950 })
    await page.waitForTimeout(350)
    if (screenshots)
      await page.screenshot({ path: screenshots + '/' + name + width + '.png', fullPage: true })
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    assert.ok(extra <= 1, name + ' overflows ' + width + ' by ' + extra)
  }
  await page.setViewportSize({ width: 1440, height: 950 })
}
try {
  if (screenshots) await mkdir(screenshots, { recursive: true })
  const support = await visit('arjun')
  await support.getByLabel('Search Saffron Bank').fill('Show contact details for CIF-007IS5OP')
  await button(support, 'Search').click()
  await support.getByText('Why you see this data').waitFor()
  assert.equal(await support.getByRole('link', { name: 'Console' }).count(), 0)
  await support.getByText('Audit evidence').click()
  await support.getByText('Event hash').waitFor()
  await support.getByText('Audit evidence').click()
  await capture(support, 'support')
  await support.getByRole('switch', { name: 'Light theme' }).click()
  await capture(support, 'dark')
  await support.getByLabel('Search Saffron Bank').fill('CIF-00000000')
  assert.equal(await button(support, 'Open case').count(), 0)
  await support.setViewportSize({ width: 390, height: 844 })
  await button(support, 'More').click()
  await button(support, 'Close').click()
  await support.getByLabel('Choose task').selectOption('contact')
  await support.getByLabel('Search Saffron Bank').fill('CIF-007IS5OP')
  await button(support, 'Search').click()
  await button(support, 'Open case').waitFor()
  await support.setViewportSize({ width: 1440, height: 950 })
  assert.ok(await button(support, 'Open case').isDisabled())
  await support.getByRole('group', { name: 'Case type' }).getByRole('button', { name: 'Dispute' }).click()
  await button(support, 'Open dispute case').click()
  // A newly opened case shows the request form already expanded.
  const access = support.locator('details', {
    has: support.getByText('Request temporary access', { exact: true }),
  })
  if ((await access.getAttribute('open')) === null)
    await support.getByText('Request temporary access', { exact: true }).click()
  await support
    .getByRole('group', { name: 'Fields to request' })
    .getByRole('button', { name: 'Mobile' })
    .click()
  await support.getByLabel('Business reason').selectOption('Verify callback')
  await button(support, 'Send request').click()
  await support.getByText('Pending', { exact: true }).waitFor()
  const admin = await visit('meera')
  for (const [link, marker] of [
    ['Discovery', 'Guided review'],
    ['Policies', 'Simulate impact'],
    ['Privacy timeline', 'Employee permissions'],
    ['Cases & access', 'Approve for 15 minutes'],
  ]) {
    await admin.getByRole('link', { name: link, exact: true }).click()
    await admin.getByText(marker, { exact: true }).filter({ visible: true }).first().waitFor()
    if (link === 'Policies') {
      await button(admin, 'Simulate impact').click()
      await admin.getByText(/effective rule changes/).waitFor()
    }
    await capture(admin, link.split(' ')[0])
    if (link === 'Discovery') {
      await admin.setViewportSize({ width: 390, height: 844 })
      const fields = admin.getByRole('list', { name: 'Fields' })
      assert.equal(await fields.getByRole('button').count(), 12)
      await button(admin, 'Show more').click()
      assert.ok((await fields.getByRole('button').count()) > 12)
      await fields.getByRole('button').first().click()
      assert.equal(
        await admin.evaluate(() => document.activeElement?.hasAttribute('data-field-detail')),
        true,
      )
      await admin.setViewportSize({ width: 1440, height: 950 })
    }
    if (link === 'Policies') {
      await admin.getByText('Compare policy matrix', { exact: true }).click()
      await admin.getByRole('columnheader', { name: 'Rule for', exact: true }).waitFor()
      await admin.getByText('Compare policy matrix', { exact: true }).click()
    }
  }
  await button(admin, 'Approve for 15 minutes').click()
  await button(support, 'Verify and reveal').waitFor()
  await support.bringToFront()
  await support.getByLabel('Confirm password').fill(process.env.CIPHER_TEST_PASSWORD)
  await button(support, 'Verify and reveal').click()
  await button(support, 'Hide now').waitFor()
  await button(admin, 'Revoke').click()
  await button(support, 'Hide now').waitFor({ state: 'detached' })
  await button(support, 'Verify and reveal').waitFor({ state: 'detached' })
  await support.getByRole('link', { name: 'Masking Playground' }).click()
  await support.getByText('Field simulator').waitFor()
  await support.getByText('Mobile · Decision path').waitFor()
  assert.equal(await button(support, 'Compare roles').count(), 0)
  await support.getByRole('button', { name: /^Email address/ }).click()
  await support.getByText('Email address · Decision path').waitFor()
  await support.getByText('What if the audit write fails?').click()
  await support.getByText(/Delivery stops/).waitFor()
  await support.setViewportSize({ width: 390, height: 844 })
  await support
    .locator('.inline-decision')
    .filter({ hasText: /Policy v/ })
    .waitFor()
  await capture(support, 'learn')
  await admin.getByRole('link', { name: 'Masking Playground' }).click()
  await button(admin, 'Compare roles').click()
  await admin.getByText('Mobile across roles').waitFor()
  await button(admin, 'Analyst').click()
  await admin.getByRole('button', { name: /^Balance/ }).click()
  await admin.getByText('Balance across roles').waitFor()
  await admin.getByText('Request one customer’s balance').click()
  await admin.getByText(/Suppressed. The minimum/).waitFor()
  await admin.getByRole('slider').press('End')
  await admin.getByText(/Other query checks/).waitFor()
  await capture(admin, 'playground')
  const go = async (name) => admin.getByRole('navigation').getByRole('link', { name, exact: true }).click()
  await go('Employee permissions')
  await admin.getByRole('heading', { name: 'Employee permissions' }).waitFor()
  await go('Compare')
  const cards = admin.getByLabel('Role outcomes')
  await cards.waitFor()
  assert.equal(await cards.getByRole('button').count(), 4)
  assert.equal(await cards.getByText('Denied').count(), 0)
  await capture(admin, 'compare')
  await button(admin, 'Include balance').click()
  await cards.getByText('Denied', { exact: true }).first().waitFor()
  await go('Integrity')
  await admin.getByText(/No baseline yet/).waitFor()
  await button(admin, 'Check now').click()
  await admin.getByText('Baseline required', { exact: true }).first().waitFor({ timeout: 45000 })
  await capture(admin, 'integrity')
  await go('Privacy timeline')
  const evidence = admin.waitForEvent('download')
  await button(admin, 'Export evidence').click()
  assert.equal((await evidence).suggestedFilename(), 'cipher-evidence.json')
  for (const [user, name] of [
    ['kavya', 'Balances by segment'],
    ['leela', 'Review queue'],
    ['farhan', 'Account totals'],
  ]) {
    const p = await visit(user)
    await button(p, name).click()
    await button(p, user === 'kavya' ? 'Run report' : 'Search').click()
    await p.getByText('Why you see this data').waitFor()
    await capture(p, user)
    if (user === 'kavya') {
      const receipt = p.waitForEvent('download')
      await button(p, 'Download full report as CSV').click()
      assert.match((await receipt).suggestedFilename(), /^cipher-report-\d+\.csv$/)
      await p.getByText(/Export recorded/).waitFor()
    }
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
