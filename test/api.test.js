/* Copyright © 2023-2026 Richard Rodger, MIT License. */
'use strict'

const { describe, test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { inspect } = require('node:util')

const Provider = require('../dist/provider')

const { makeApiServer } = require('./api-server')

const Seneca = require('seneca')


let server = null


describe('api', () => {


  before(async () => {
    server = makeApiServer()
  })

  after(async () => {
    server.close()
  })


  for (const method of ['getJSON', 'postJSON', 'deleteJSON']) {
    test(method + '-error-metadata', async () => {
      const seneca = makeSeneca({
        provider: {
          api: { keys: { main: { value: 'private-key' } } }
        }
      })
      await seneca.ready()

      const url = 'http://127.0.0.1:60101/failure'
      const utils = seneca.export('provider/makeUtils')({ name: 'api', url })
      const config = { headers: { Authorization: 'Bearer private-token' } }
      if ('postJSON' === method) {
        config.body = { data: 'private-request' }
      }

      const err = await utils[method](url + '?key=private-query', config)
        .catch(e => e)
      assert.ok(err instanceof Error)
      assert.equal(err.message, 'Provider api 500')
      assert.doesNotMatch(JSON.stringify(err), /private-/)
      assert.doesNotMatch(inspect(err, { depth: null }), /private-/)
      assert.deepEqual({ ...err.provider }, { name: 'api', status: 500, url })
      assert.equal('options' in err.provider, false)
      assert.equal('config' in err.provider, false)

      const response = err.provider.response
      assert.equal(response.status, 500)
      assert.equal(response.headers.get('X-Detail'), 'private-header')
      if ('getJSON' === method) {
        assert.equal('body' in err.provider, false)
        assert.deepEqual(await response.json(), { message: 'private-body' })
      } else {
        assert.deepEqual(err.provider.body, { message: 'private-body' })
      }
    })
  }


  test('error-url', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
    const seneca = makeSeneca()
    await seneca.ready()
    const { getJSON } = seneca.export('provider/makeUtils')({ name: 'api' })

    for (const [url, expected] of [
      ['https://user:private-pw@api.test/item?private-query#private-hash', 'https://api.test/item'],
      ['/relative?private-query', undefined],
      ['invalid private-url', undefined],
      ['data:text/plain,private-data', undefined],
    ]) {
      await assert.rejects(getJSON(url), err => {
        assert.equal(err.message, 'Provider api 503')
        assert.equal(err.provider.url, expected)
        assert.doesNotMatch(inspect(err, { depth: null }), /private-/)
        return true
      })
    }
  })


  test('retry-zed', async () => {
    const s0 = makeSeneca()
      .use(function ApiProvider() {
        const seneca = this
        const entityBuilder = seneca.export('provider/entityBuilder')
        const { makeUrl, getJSON } =
          seneca.export('provider/makeUtils')({
            name: 'api',
            url: 'http://127.0.0.1:60101/entity/zed/',
            retry: {
              config: {
                retryDelay: 100,
                retryOn: [500]
              }
            }
          })

        entityBuilder(seneca, {
          provider: {
            name: 'api'
          },
          entity: {
            zed: {
              cmd: {
                load: {
                  action: async function(entize, msg) {
                    const res = await getJSON(makeUrl(msg.q.id))

                    let load = res ? entize(res) : null

                    load.id = msg.q.id

                    return load
                  }
                }
              }
            }
          }
        })
      })

    let z0 = await s0.entity('provider/api/zed').load$('0')
    assert.partialDeepStrictEqual(z0, { id: '0', kind: 'bar' })
  })


  test('refresh-foo', async () => {
    const config = {
      headers: {
      }
    }

    const s0 = makeSeneca({
      provider: {
        api: {
          keys: {
            main: { value: 'KEY' },
          }
        }
      }
    })
      .use(function ApiProvider() {
        const seneca = this
        const entityBuilder = seneca.export('provider/entityBuilder')
        const prefix = 'http://127.0.0.1:60101/'
        let refreshToken = null

        const reqSeneca = seneca.root.delegate()

        const { makeUrl, getJSON, origFetcher, asyncLocalStorage } =
          seneca.export('provider/makeUtils')({
            name: 'api',
            url: prefix + 'entity/foo/',
            config,
            retry: {
              config: {
                retryDelay: 100,
                retryOn: async function(attempt, _error, response) {
                  if (4 <= attempt) {
                    return false
                  }

                  if (500 <= response.status && attempt <= 3) {
                    return true
                  }

                  if (401 === response.status) {
                    try {
                      if (null == refreshToken) {
                        // console.log('GET REFRESH', config.headers)

                        let keyspec =
                          await reqSeneca.post(
                            'sys:provider,get:key,provider:api,key:main')
                        let keyval = keyspec.value

                        let refreshResult =
                          await origFetcher(prefix + 'token/refresh', {
                            headers: {
                              // 'x-sp-key': 'KEY'
                              'x-sp-key': keyval
                            }
                          })
                        let refreshJSON = await refreshResult.json()
                        // console.log('refresh json', refreshJSON)

                        // TODO: don't store here
                        refreshToken = refreshJSON.refresh

                        return true
                      }
                      else {
                        // console.log('GET ACCESS', config.headers)

                        let accessResult = await origFetcher(prefix + 'token/access', {
                          headers: {
                            // TODO: get from provider
                            'x-sp-refresh': refreshToken
                          }
                        })

                        // HOW IS referesh token expiry indicated?

                        // console.log('access res', accessResult.status)
                        if (401 === accessResult.status) {
                          refreshToken = null
                          return true
                        }

                        let accessJSON = await accessResult.json()
                        // console.log('access json', accessJSON)

                        let store = asyncLocalStorage.getStore()
                        // console.log('store', store)
                        let currentConfig = store.config
                        currentConfig.headers['x-sp-access'] = accessJSON.access
                        config.headers['x-sp-access'] = accessJSON.access

                        // console.log('store end', store)

                        return true
                      }
                    }
                    catch (e) {
                      console.log('E401', e)
                      throw e
                    }
                  }
                }
              }
            }
          })

        entityBuilder(seneca, {
          provider: {
            name: 'api'
          },
          entity: {
            foo: {
              cmd: {
                load: {
                  action: async function(entize, msg) {
                    // console.log('LOAD foo', config)
                    const res = await getJSON(makeUrl(msg.q.id), config)
                    // console.log('LOAD res', res)

                    let load = res ? entize(res) : null
                    load.id = msg.q.id

                    load.a = config.headers['x-sp-access']
                    load.r = refreshToken

                    return load
                  }
                }
              }
            }
          }
        })
      })

    let f0 = await s0.entity('provider/api/foo').load$('0')
    assert.partialDeepStrictEqual(f0, { id: '0', kind: 'foo', a: 'A1', r: 'R1' })

    let f1 = await s0.entity('provider/api/foo').load$('1')
    assert.partialDeepStrictEqual(f1, { id: '1', kind: 'foo', a: 'A1', r: 'R1' })

    let f2 = await s0.entity('provider/api/foo').load$('2')
    assert.partialDeepStrictEqual(f2, { id: '2', kind: 'foo', a: 'A1', r: 'R1' })

    let f3 = await s0.entity('provider/api/foo').load$('3')
    assert.partialDeepStrictEqual(f3, { id: '3', kind: 'foo', a: 'A2', r: 'R1' })

    let f4 = await s0.entity('provider/api/foo').load$('4')
    assert.partialDeepStrictEqual(f4, { id: '4', kind: 'foo', a: 'A2', r: 'R1' })

    let f5 = await s0.entity('provider/api/foo').load$('5')
    assert.partialDeepStrictEqual(f5, { id: '5', kind: 'foo', a: 'A10', r: 'R2' })

    let f6 = await s0.entity('provider/api/foo').load$('6')
    assert.partialDeepStrictEqual(f6, { id: '6', kind: 'foo', a: 'A11', r: 'R2' })

    let f7 = await s0.entity('provider/api/foo').load$('7')
    assert.partialDeepStrictEqual(f7, { id: '7', kind: 'foo', a: 'A11', r: 'R2' })

  })

})


function makeSeneca(providerOptions) {
  const s0 = Seneca({ legacy: false })
    .test()
    // .quiet()
    .use('@seneca/entity')
    .use(Provider, providerOptions || {})
  return s0
}
