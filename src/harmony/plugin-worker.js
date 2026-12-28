import { pluginRuntime } from './plugin-runtime.js'

let runtime
self.onmessage = async ({ data: { number, source, job } }) => {
  try {
    if (job.op === 'init') {
      if (runtime) throw Error('stale')
      runtime = await pluginRuntime(source)
    }
    const result = runtime.execute(job)
    self.postMessage({ number, result })
  } catch (error) {
    const code = ['plugin_timeout', 'too_large'].includes(error?.message) ? error.message : 'plugin_failed'
    self.postMessage({ number, error: code })
    self.close()
  }
}
