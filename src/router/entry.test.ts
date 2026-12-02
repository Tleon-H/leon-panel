import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { isHomeEntryHash, prefetchHomeRoute } from './prefetch.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

function source(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

function concreteRoutes(routerSource: string): string[] {
  return [...routerSource.matchAll(/path:\s*'([^']+)'/g)]
    .map(match => match[1])
    .filter(path => path !== '/' && !path.includes('pathMatch') && !path.includes(':') && !path.includes('*'))
}

test('hash routes and the Go entry list describe the same pages', () => {
  const routerSource = source('src/router/index.ts')
  const serverSource = source('service/router/web.go')
  assert.match(routerSource, /createWebHashHistory\(/)
  assert.doesNotMatch(routerSource, /createWebHistory\(/)

  const routes = concreteRoutes(routerSource)
  assert.deepEqual(routes, ['/login', '/404', '/500', '/test', '/clear'])
  const listed = serverSource.match(/hashFrontendRoutes = \[\]string\{([^}]+)\}/)
  assert.ok(listed)
  const serverRoutes = [...listed[1].matchAll(/"([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(serverRoutes, routes)
  assert.doesNotMatch(serverSource, /NoRoute/)
  assert.match(source('service/main.go'), /router\.InitRouters\(":" \+ httpPort\)/)
  assert.doesNotMatch(source('service/main.go'), /127\.0\.0\.1/)
})

test('startup entry preloads passively, awaits boot CSS and legacy assets before evaluating main, and bootstraps cleanly', async () => {
  const entrySource = source('src/entry.ts')
  const mainSource = source('src/main.ts')
  const routerSource = source('src/router/index.ts')

  assert.match(entrySource, /loadLegacyCustomAssets\(window\.location\)/)
  assert.match(entrySource, /prefetchHomeRoute\(window\.location,\s*preloadHomeNetworkAssets\)/)
  assert.match(entrySource, /await Promise\.all\(\[loadBootStylesNonBlocking\(\),\s*legacyPromise\]\)/)
  assert.match(entrySource, /const \{\s*bootstrap\s*\} = await import\(['"]\.\/main['"]\)/)
  assert.match(entrySource, /await bootstrap\(\)/)
  assert.doesNotMatch(entrySource, /import\(['"]\.\/views\/home\/index\.vue['"]\)/)
  const awaitGateIdx = entrySource.indexOf('await Promise.all([loadBootStylesNonBlocking(), legacyPromise])')
  const importMainIdx = entrySource.indexOf('await import(\'./main\')')
  assert.ok(awaitGateIdx !== -1 && importMainIdx > awaitGateIdx, 'main.ts must be imported only after legacyPromise settles')
  assert.match(mainSource, /export async function bootstrap\(/)
  assert.doesNotMatch(mainSource, /views\/home/)

  assert.match(routerSource, /isHomeEntryHash/)
  assert.match(routerSource, /export function prefetchHomeRoute\(/)

  for (const hash of ['', '#', '#/', '#/?safe=1']) {
    assert.equal(isHomeEntryHash(hash), true)
    let called = 0
    const res = await prefetchHomeRoute({ hash }, async () => {
      called++
      return 'home-mod'
    })
    assert.equal(called, 1)
    assert.equal(res, 'home-mod')
  }

  for (const hash of ['#/login', '#/login?next=%2F', '#/404', '#/clear']) {
    assert.equal(isHomeEntryHash(hash), false)
    let called = 0
    const res = prefetchHomeRoute({ hash }, async () => {
      called++
      return 'home-mod'
    })
    assert.equal(called, 0)
    assert.equal(res, undefined)
  }

  // Loader failure is swallowed cleanly during speculative prefetch
  const failed = await prefetchHomeRoute({ hash: '#/' }, async () => {
    throw new Error('network down')
  })
  assert.equal(failed, undefined)
})
