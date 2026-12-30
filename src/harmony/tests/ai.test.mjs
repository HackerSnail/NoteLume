import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aiScope, chatBody, ChatStream, createAiTransport, migrateCredentials, requireEndpoint, protectConfig, obsoleteKeys } from '../ai.js'

const cfg = { baseUrl: 'https://qa.invalid:8443/v1', model: 'demo', reqId: 'r1',
  messages: [{ role: 'user', content: '测试', _local: 'never send' }] }
const token = 'nlkey:' + 'a'.repeat(64)
const packet = delta => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\r\n\r\n'
const bytes = data => Buffer.from(data).toString('base64')
const batches = text => Array.from(Buffer.from(text), (byte, i) => ({
  chunks: [bytes([byte])], done: i === Buffer.byteLength(text) - 1, code: 200,
}))

function setup(read) {
  const events = [], commands = []
  let session = { generation: 1 }
  const transport = createAiTransport({
    active: () => session, foreground: () => true, explain: x => x,
    publish: event => events.push(event),
    publishPull: event => events.push(event),
    async send(current, request) {
      commands.push(request)
      if (request.op === 'read') return read()
    },
  })
  return { events, commands, transport, switchVault() { session = { generation: 2 } } }
}

test('local runner lists installed models and tools without a URL, secret or conversation', async () => {
  const queue = batches(JSON.stringify({models:[
    {name:'local-写作',capabilities:[' ToOLs ','']}, {model:'another:1.0'},
  ]}))
  const {transport,commands} = setup(() => queue.shift())
  assert.deepEqual(await transport.probe(), {state:'ready',models:['another:1.0','local-写作'],toolModels:['local-写作'],hasCaps:true})
  assert.deepEqual(commands[0],{op:'ollamaProbe',id:commands[0].id})
  assert.equal(commands.at(-1).op,'cancel')
  for (const data of [{models:[{}]},{data:[]},{models:null}]) {
    await assert.rejects(setup(()=>({chunks:[bytes(JSON.stringify(data))],done:true,code:200})).transport.probe(), e=>e==='ai_format')
  }
  const empty = await setup(()=>({chunks:[bytes('{"models":[]}')],done:true,code:200})).transport.probe()
  assert.equal(empty.state,'no_models')
  const old = await setup(()=>({chunks:[bytes('{"models":[{"name":"old"}]}')],done:true,code:200})).transport.probe()
  assert.equal(old.hasCaps,false)
})

test('local model progress spans UTF-8 chunks, requires a success record and cannot relay server errors', async () => {
  const args = {...cfg,apiKey:'secret',model:'qwen3:1.7b'}
  const line = JSON.stringify({status:'阶段一',completed:32,total:100})+'\r\n'
  const queue = batches(line+'{"status":"success"}')
  const {transport,events,commands} = setup(()=>queue.shift())
  await transport.pull(args)
  assert.deepEqual(commands[0],{op:'ollamaPull',id:commands[0].id,model:args.model})
  assert.deepEqual(events.map(e=>e.kind),['progress','done'])
  assert.equal(events[0].completed,32)
  assert.equal(events[0].status,'阶段一')
  await assert.rejects(transport.pull({...args,model:'other'}), e=>e==='operation')
  for (const [body,code,expected] of [[line,200,'ai_truncated'],['{"status":"success"}',307,'ai_redirect'],
    ['{"error":"private details"}',200,'ai_provider'],['{"unknown":true}',200,'ai_format']]) {
    const run = setup(()=>({chunks:[bytes(body)],done:true,code}))
    await run.transport.pull(args)
    assert.equal(run.events.at(-1).kind,'error')
    assert.equal(run.events.at(-1).error,expected)
    assert.equal(run.commands.at(-1).op,'cancel')
  }
})

test('backgrounding a local download discards late progress and notifies the shared cancellation control', async () => {
  const waiting = Promise.withResolvers()
  const {transport,events,commands} = setup(()=>waiting.promise)
  const result = transport.pull({reqId:'local',model:'qwen3:1.7b'})
  await new Promise(resolve=>setImmediate(resolve))
  transport.cancelAll()
  waiting.resolve({chunks:[bytes('{"status":"success"}')],done:true,code:200})
  await result
  assert.deepEqual(events,[{reqId:'local',model:'qwen3:1.7b',kind:'error',error:'cancelled'}])
  assert.equal(commands.at(-1).op,'cancel')
})

test('HTTPS or local loopback only, including manually requested model lists', () => {
  assert.equal(requireEndpoint(cfg.baseUrl).port, '8443')
  assert.equal(requireEndpoint('http://[::1]:9001/v1').hostname, '[::1]')
  for (const bad of ['https://user:pwd@qa.invalid', 'http://localhost.test/v1', 'file:///x',
    'http://192.168.0.5', 'https://qa.invalid/x?api_key=x', 'https://qa.invalid#test', 'https://a\\host/path']) {
    assert.throws(() => requireEndpoint(bad), e => e === 'ai_url')
  }
})

test('persist opaque references per host and remove only obsolete assets', async () => {
  const actions = []
  const save = async command => { actions.push(command); return token }
  const bound = await protectConfig({ ...cfg, apiKey: 'fake' }, save)
  assert.deepEqual(actions, [{ op: 'store', host: 'qa.invalid:8443', key: 'fake' }])
  assert.equal(JSON.stringify(bound).includes('fake'), false)
  assert.deepEqual(await protectConfig(bound, save), bound)
  assert.equal(actions.length, 1)
  assert.deepEqual(obsoleteKeys(bound, bound), [])
  assert.deepEqual(obsoleteKeys(bound, {}), [{ op: 'forget', host: 'qa.invalid:8443', token }])
  await assert.rejects(protectConfig({ ...cfg, apiKey: 'fake' }, async () => 'plaintext'), e => e === 'ai_key')
})

test('one-byte fragments preserve UTF-8, reasoning, tool IDs, arguments and final content', async () => {
  const data = ': ping\n' + packet({ reasoning_content: '先想' }) + packet({ content: '中文📝' })
    + packet({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'read_note', arguments: '{"pa' } }] })
    + packet({ tool_calls: [{ index: 0, function: { arguments: 'th":"一.md"}' } }] }) + 'data: [DONE]'
  const queue = batches(data)
  const { transport, events, commands } = setup(() => queue.shift())
  await transport.chat(cfg)
  assert.deepEqual(events, [
    { reqId: 'r1', kind: 'reasoning', delta: '先想' }, { reqId: 'r1', kind: 'chunk', delta: '中文📝' },
    { reqId: 'r1', kind: 'done', toolCalls: [{ id: 'call_a', name: 'read_note', arguments: '{"path":"一.md"}' }] },
  ])
  assert.deepEqual(commands[0].body, { stream: true, model: 'demo', messages: [{ role: 'user', content: '测试' }] })
  assert.equal(commands.at(-1).op, 'cancel')
})

test('tool responses, images and tool call IDs survive the next round without UI metadata', () => {
  const tool_calls = [{ id: 'c', type: 'function', function: { name: 'list_notes', arguments: '{}' } }]
  const messages = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } }] },
    { role: 'assistant', content: '', tool_calls }, { role: 'tool', tool_call_id: 'c', content: '[]' }]
  const body = chatBody({ ...cfg, messages, tools: [{ type: 'function' }], temperature: 0 })
  assert.deepEqual(body.messages, messages)
  assert.equal(body.temperature, 0)
  assert.equal(body.tools.length, 1)
})

test('migration errors preserve other settings, disable consent and clean up new assets', async () => {
  const original = { ai: { ...cfg, apiKey: 'fake' }, appearance: { theme: 'demo' }, harmonyAi: { doc: true } }
  const actions = []
  const migrated = await migrateCredentials(original, async request => {
    actions.push(request)
    return token
  }, async () => { throw 'storage' })
  assert.deepEqual(migrated.appearance, original.appearance)
  assert.equal(migrated.harmonyAi.migrationFailed, true)
  assert.equal(migrated.harmonyAi.doc, undefined)
  assert.equal(migrated.ai.apiKey, '')
  assert.ok(!JSON.stringify(migrated).includes('fake'))
  assert.deepEqual(actions.map(r => r.op), ['store', 'forget'])
  const ok = await migrateCredentials(original, async () => token, async changes => {
    assert.equal(changes[0].value, token)
    assert.ok(!JSON.stringify(changes).includes('fake'))
  })
  assert.equal(ok.ai.apiKey, token)
  assert.equal(ok.ai.keys['qa.invalid:8443'], token)
})

test('a new credential switches chats and consent only applies to this vault', () => {
  const current = { session: { vaultId: 'qa' } }
  const prior = { account: 'account-a' }
  const a = aiScope(current, prior, cfg, cfg, true, true)
  assert.equal(a.account, prior.account)
  assert.equal(a.vaultId, 'qa')
  assert.equal(a.vault, true)
  const b = aiScope(current, a, cfg, { ...cfg, apiKey: token }, false, true)
  assert.notEqual(a.account, b.account)
  assert.equal(b.vault, false)
  assert.ok(!JSON.stringify(b).includes(token))
})

test('abort, switch and late events cannot complete a previous chat', async () => {
  for (const act of ['stop', 'switch', 'all']) {
    const read = Promise.withResolvers()
    const { transport, events, switchVault, commands } = setup(() => read.promise)
    const running = transport.chat(cfg)
    await new Promise(resolve => setImmediate(resolve))
    if (act === 'stop') transport.cancel(cfg.reqId)
    if (act === 'switch') switchVault()
    if (act === 'all') transport.cancelAll()
    read.resolve({ done: true, chunks: [bytes(packet({ content: 'late' }) + 'data: [DONE]')], code: 200 })
    await running
    assert.ok(events.every(e => e.kind === 'error' && e.error === 'cancelled'))
    assert.equal(commands.at(-1).op, 'cancel')
  }
})

test('model list, server failure, incomplete SSE and HTTP redirects have distinct outcomes', async () => {
  const queue = batches(JSON.stringify({ data: [{ id: '中' }, { id: 'a' }, { id: 'a' }] }))
  assert.deepEqual(await setup(() => queue.shift()).transport.models(cfg), ['a','中'])
  for (const [code, data, error] of [
    [302, '', 'ai_redirect'], [401, 'secret from server', 'HTTP 401'],
    [200, 'data: {"error":{"message":"secret"}}', 'ai_provider'],
    [200, packet({ content: '一半' }), 'ai_truncated'], [200, 'data: [DONE]', 'ai_format'],
  ]) {
    const { transport, events } = setup(() => ({ done: true, code, chunks: [bytes(data)] }))
    await transport.chat(cfg)
    assert.equal(events.at(-1).error, error)
    assert.ok(!JSON.stringify(events).includes('secret'))
    assert.ok(!events.some(e => e.kind === 'done'))
  }
})

test('legacy loopback streams can show only numeric progress until the final HTTP status arrives', async () => {
  const secret = '{"status":"not for display","completed":37,"total":100}\n{"status":"private"}\n{"status":"success"}\n'
  for (const code of [200,503]) {
    const queue = [
      {done:false,code:0,progressOnly:true,chunks:[bytes(secret)]},
      {done:true,code,chunks:[]},
    ]
    const {transport,events} = setup(()=>queue.shift())
    await transport.pull({reqId:'test',model:'qwen3:1.7b'})
    assert.deepEqual(events.map(e=>e.kind),['progress',code===200?'done':'error'])
    assert.equal(events[0].status,'')
    assert.equal(events[0].completed,37)
    if (code===503) assert.equal(events[1].error,'HTTP 503')
  }
})

test('a native heartbeat is allowed but an unverified response cannot render progress or text', async () => {
  for (const kind of ['chat', 'pull']) {
    const text = kind === 'chat' ? packet({ content: 'private' }) : '{"status":"private"}\n'
    const queue = [{done:false,code:0,chunks:[]},{done:false,code:0,chunks:[bytes(text)]}]
    const {transport,events} = setup(()=>queue.shift())
    await transport[kind]({...cfg,model:'qwen3:1.7b'})
    assert.equal(queue.length,0)
    assert.deepEqual(events.map(e=>e.kind),['error'])
    assert.equal(events[0].error,'ai_network')
  }
})

test('non-streaming fallback and object-shaped tool arguments are supported', () => {
  let text = ''
  const stream = new ChatStream(e => { text += e.delta })
  stream.push(JSON.stringify({ choices: [{ message: { content: 'ok',
    tool_calls: [{ function: { name: 'query_tag', arguments: { tag: '测试' } } }] } }] }))
  assert.equal(stream.finish().toolCalls[0].arguments, '{"tag":"测试"}')
  assert.equal(text, 'ok')
})
