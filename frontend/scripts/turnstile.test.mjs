import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('Turnstile renouvelle le jeton après un refus puis après une réussite', async () => {
  const resets = []
  const sent = []
  let challenge
  const window = {
    turnstile: {
      render: (_, options) => { challenge = options; return 'widget-login' },
      reset: id => resets.push(id),
    },
  }
  const react = {
    useRef: value => ({ current: value }),
    useState: value => [value, () => {}],
    useCallback: fn => fn,
    useEffect: fn => fn(),
    createElement: (_, props) => {
      if (props?.ref) props.ref.current = {}
    },
  }
  const modules = { react }
  function load(name) {
    const file = new URL('../src/components/auth/' + name, import.meta.url)
    const source = readFileSync(file, 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
    })
    const exports = {}
    const env = { NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'test-site-key' }
    new Function('exports', 'require', 'process', 'window', 'React', outputText)(
      exports, key => modules[key], { env }, window, react,
    )
    return exports
  }
  modules['./useTurnstile'] = load('useTurnstile.ts')
  const form = modules['./useTurnstile'].useTurnstile()
  load('TurnstileChallenge.tsx').default({ ...form.widget, action: 'login' })
  await Promise.resolve()
  challenge.callback('first')
  const request = form.run(async token => {
    sent.push(token)
    throw new Error('TURNSTILE_FAILED')
  })
  assert.throws(() => form.run(async token => sent.push(token)))
  await assert.rejects(request, /TURNSTILE_FAILED/)
  assert.deepEqual(resets, ['widget-login'])
  challenge.callback('first')
  assert.throws(() => form.run(async token => sent.push(token)))
  challenge.callback('second')
  await form.run(async token => sent.push(token))
  assert.deepEqual(sent, ['first', 'second'])
  assert.deepEqual(resets, ['widget-login', 'widget-login'])
})
