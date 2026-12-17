import { join } from 'node:path'

export interface RepoPaths {
  root: string
  workerDir: string
  webDir: string
  webDist: string
  stateFile: string
  workerConfigFile: string
  wranglerToml: string
}

export function repoPaths(root: string): RepoPaths {
  const workerDir = join(root, 'workers', 'api')
  const webDir = join(root, 'apps', 'web')
  return {
    root,
    workerDir,
    webDir,
    webDist: join(webDir, 'dist'),
    stateFile: join(root, '.selfhost.json'),
    workerConfigFile: join(workerDir, 'wrangler.selfhost.jsonc'),
    wranglerToml: join(workerDir, 'wrangler.toml'),
  }
}
