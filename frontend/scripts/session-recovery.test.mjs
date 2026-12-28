import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

function token(exp) {
  const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url')
  return `session.${payload}.signature`
}

test('un accès expiré déclenche une seule rotation et un refus terminal ferme la session', async () => {
  const expired = token(1)
  const renewed = token(Math.floor(Date.now() / 1000) + 600)
  const notices = []
  const modules = { '@/lib/toast': { showToast: message => notices.push(message) } }
  const browser = { addEventListener() {} }
  const navigator = { locks: { request: (_, callback) => callback() } }
  let calls = 0
  const fetch = async (url, options) => {
    assert.match(url, /\/auth\/refresh$/)
    assert.equal(options.credentials, 'include')
    calls += 1
    return calls === 1
      ? Response.json({ data: { access_token: renewed } })
      : Response.json({ code: 'REFRESH_EXPIRED' }, { status: 401 })
  }

  function load(name) {
    const source = readFileSync(new URL('../src/lib/' + name + '.ts', import.meta.url), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    })
    const exports = {}
    new Function('exports', 'require', 'window', 'navigator', 'fetch', 'BroadcastChannel', outputText)(
      exports, key => modules[key], browser, navigator, fetch, undefined,
    )
    modules['@/lib/' + name] = exports
    return exports
  }

  load('tokenStorage')
  load('apiBase')
  const { sessionCoordinator: session } = load('sessionCoordinator')
  session.setAuthenticated(expired)
  const results = await Promise.all([session.recoverAccessToken(), session.recoverAccessToken()])
  assert.deepEqual(results, [renewed, renewed])
  session.onMessage({ type: 'token-update', source: 'peer', accessToken: expired })
  assert.equal(session.getAccessToken(), renewed)
  assert.equal(await session.recoverAccessToken(expired), renewed)
  assert.equal(calls, 1)
  await assert.rejects(session.recoverAccessToken(renewed), { code: 'REFRESH_EXPIRED' })
  assert.equal(calls, 2)
  assert.equal(session.getSnapshot().status, 'visitor')
  assert.equal(session.getAccessToken(), null)
  assert.equal(notices.length, 1)
  assert.match(notices[0], /reconnecter/)
})
