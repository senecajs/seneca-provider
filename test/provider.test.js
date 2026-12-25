/* Copyright © 2021-2026 Richard Rodger, MIT License. */
'use strict'

const { describe, test } = require('node:test')
const assert = require('node:assert/strict')
const Http = require('node:http')

const Provider = require('../dist/provider')
const ProviderDoc = require('../dist/provider-doc')

const { ProviderMessages } = require('../dist-test/provider.messages')

const Seneca = require('seneca')
const { Maintain } = require('@seneca/maintain')
const SenecaMsgTest = require('seneca-msg-test')



describe('provider', () => {

  test('happy', async () => {
    assert.ok(Provider)
    assert.ok(ProviderDoc)

    const seneca = Seneca({ legacy: false }).test().use(Provider)
    await seneca.ready()
  })



  test('env-vars', async () => {
    process.env.FOO = process.env.FOO || 'foo'
    const seneca = Seneca({ legacy: false })
      .test()
      .use('@seneca/env', {
        // debug: true,
        file: __dirname + '/env.json',
        var: {
          FOO: String,
          BAR: String,
        }
      })
      .use(Provider, {
        provider: {
          zed: {
            keys: {
              foo: { value: '$FOO' },
              bar: { value: '$BAR' },
            }
          }
        }
      })
    await seneca.ready()


    // Seneca 4 adds no init$ directive to the resolved options; Seneca 3
    // added init$: true to the defaults of every plugin.
    assert.deepEqual(seneca.find_plugin('provider').options, {
      entity: {
        pin: {
          sys: 'entity',
        },
      },
      provider: {
        zed: {
          keys: {
            bar: {
              value: 'bar',
            },
            foo: {
              value: 'foo',
            },
          },
          name: 'zed'
        }
      }
    })
  })


  test('maintain', async () => {
    const exclude = []

    // check_default proves the default branch is main by looking for
    // [branch "main"] in .git/config. Only a branch checkout records that
    // section: a pull_request build checks out the merge ref, and the
    // publish build checks out a tag as a detached HEAD. Neither says
    // anything about what the default branch is, so skip rather than fail.
    if ('pull_request' === process.env.GITHUB_EVENT_NAME ||
        'tag' === process.env.GITHUB_REF_TYPE) {
      exclude.push('check_default')
    }

    // url_pkgjson locates package.json by comparing process.cwd() + '/package.json'
    // against a path found with Filehound. On Windows those are the same file
    // spelt with different separators, so the url is never read.
    if ('win32' === process.platform) {
      exclude.push('url_pkgjson')
    }

    await Maintain({ exclude })
  })


  test('entity-pin-open', async () => {
    // entity.pin is a pass-through bag of pattern properties: extra
    // properties are accepted (Seneca 4 closes plain-object defaults).
    const seneca = Seneca({ legacy: false })
      .test()
      .use('@seneca/entity')
      .use(Provider, {
        entity: {
          pin: { sys: 'entity', tier: 'external' }
        }
      })
    await seneca.ready()

    assert.deepEqual(seneca.find_plugin('provider').options.entity, {
      pin: { sys: 'entity', tier: 'external' }
    })

    const entityBuilder = seneca.export('provider/entityBuilder')
    entityBuilder(seneca, {
      provider: { name: 'foo' },
      entity: {
        bar: {
          cmd: {
            load: {
              action: async function(entize, msg) {
                return entize({ id: msg.q.id, x: 1 })
              }
            }
          }
        }
      }
    })

    assert.deepEqual(seneca.list('sys:entity,tier:external'), [{
      base: 'foo',
      cmd: 'load',
      name: 'bar',
      sys: 'entity',
      tier: 'external',
      zone: 'provider',
    }])
  })


  test('messages', async () => {
    const seneca = Seneca({ legacy: false }).test().use(Provider, {
      provider: {
        foo: {
          keys: {
            red: {
              value: 'foo-red'
            },
            green: {
              value: 'foo-green'
            },
          }
        },
        bar: {
          keys: {
            red: {
              value: 'bar-red'
            },
            blue: {
              value: 'bar-blue'
            },
          }
        },
      }
    })
    await (SenecaMsgTest(seneca, ProviderMessages)())
  })


  test('child-provider', async (t) => {
    // Answers as the GitHub API does for a repository that exists and for one
    // that does not, so the test needs no network and no token.
    const server = Http.createServer((req, res) => {
      const found = '/repos/senecajs/seneca-provider' === req.url
      res.writeHead(found ? 200 : 404, { 'content-type': 'application/json' })
      res.end(JSON.stringify(found ?
        { full_name: 'senecajs/seneca-provider' } : { message: 'Not Found' }))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => { server.closeAllConnections(); server.close() })
    const url = `http://127.0.0.1:${server.address().port}/repos/senecajs/`

    const s0 = Seneca({ legacy: false })
      .test()
      .quiet()
      .use('@seneca/entity')
      .use(Provider, {})
      .use(function RepohomeProvider() {
        const seneca = this
        const entityBuilder = seneca.export('provider/entityBuilder')

        const { makeUrl, getJSON } =
          seneca.export('provider/makeUtils')({
            name: 'repohome',
            url,
          })

        entityBuilder(seneca, {
          provider: {
            name: 'repohome'
          },
          entity: {
            readme: {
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

    let rm0 = await s0.entity('provider/repohome/readme').load$('seneca-provider')
    assert.equal(rm0.id, 'seneca-provider')
    assert.equal(rm0.full_name, 'senecajs/seneca-provider')

    await assert.rejects(
      () => s0.entity('provider/repohome/readme').load$('not-a-seneca-plugin'),
      (e) => e.message.includes('Provider repohome 404')
    )
  })



  test('entityBuilder', async () => {
    const seneca = Seneca({ legacy: false }).test()
      .use('@seneca/entity')
      .use(Provider)
    await seneca.ready()

    const entityBuilder = seneca.export('provider/entityBuilder')

    entityBuilder(seneca, {
      provider: {
        name: 'foo'
      },
      entity: {
        bar: {
          cmd: {
            list: {
              action: async function(entize, msg) {
                let res = [{ x: 1 }, { x: 2 }]
                let list = res.map((data) => entize(data))
                return list
              }
            }
          }
        }
      }
    })

    assert.deepEqual(seneca.list('sys:entity')[0], {
      base: 'foo',
      cmd: 'list',
      name: 'bar',
      sys: 'entity',
      zone: 'provider',
    })

    assert.partialDeepStrictEqual(
      await seneca.entity('provider/foo/bar').list$(),
      [
        {
          "entity$": "provider/foo/bar",
          "x": 1,
        },
        {
          "entity$": "provider/foo/bar",
          "x": 2,
        },
      ])
  })


  test('intern.applyModifySpec', async () => {
    const applyModifySpec = Provider.intern.applyModifySpec
    assert.deepEqual(
      applyModifySpec({ x: 1 }, { field: { y: { src: 'x' } } }),
      { x: 1, y: 1 })
  })


  test('intern.makeEntize', async () => {
    const seneca = Seneca({ legacy: false }).test()
      .use('@seneca/entity')
      .use(Provider)
    await seneca.ready()


    const makeEntize = Provider.intern.makeEntize
    const entize = makeEntize(seneca, 'foo')

    let foo0 = entize({ x: 1 }, { field: { y: { src: 'x' } } })
    assert.deepEqual(foo0.data$(), {
      entity$: {
        base: undefined,
        name: 'foo',
        zone: undefined,
      }, x: 1, y: 1
    })

    let foo1 = entize(seneca.entity('foo').make$({ x: 1 }),
      { field: { y: { src: 'x' } } })
    assert.deepEqual(foo1, { x: 1, y: 1 })
  })

})
