import { app } from 'electron'
import { report, runAll } from './scenario.mjs'

app.whenReady().then(async () => {
  try {
    const result = await runAll()
    report(result)
    app.exit(result.ok ? 0 : 1)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
