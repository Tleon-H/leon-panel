// These flows use a disposable server. Never load images or catalogs from
// other origins while exercising the file, wallpaper and gallery controls.
export async function useLocalAssets(page, baseUrl) {
  const origin = new URL(baseUrl).origin
  await page.setRequestInterception(true)
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol))
      return req.continue()
    return req.abort()
  })
}

export async function openApps(page) {
  if (!await page.$('.leon-starter-collapse-btn')) {
    await page.waitForSelector('[data-testid=home-open-settings]')
    await page.click('[data-testid=home-open-settings]')
  }
  const toggle = await page.waitForSelector('.leon-starter-collapse-btn')
  if (await toggle.evaluate(el => el.getAttribute('aria-expanded') === 'false'))
    await toggle.click()
  await page.waitForSelector('.leon-starter-nav:not([inert])')
}

export async function openApp(page, name) {
  await openApps(page)
  await page.evaluate((label) => {
    const button = [...document.querySelectorAll('.leon-starter-nav-item')].find(el => el.textContent.trim() === label)
    if (!button)
      throw new Error('Missing application: ' + label)
    button.click()
  }, name)
  await page.waitForFunction(label => document.querySelector('.leon-starter-active-label')?.textContent.trim() === label, {}, name)
}
