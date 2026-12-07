import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

/**
 * Where installed add-ons live on this machine.
 *
 * An explicit `KAYAN_PLUGINS_DIR` wins, which is what the installer sets and
 * what the tests use. Otherwise the folder sits next to the program: an
 * installation's add-ons belong to that installation and must survive an
 * update of the program itself, so they never sit inside the build output.
 */
export function pluginsRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.KAYAN_PLUGINS_DIR ?? '').trim();
  if (configured) {
    if (!isAbsolute(configured)) {
      throw new Error('KAYAN_PLUGINS_DIR must be an absolute path.');
    }
    return configured;
  }
  const candidates = [join(process.cwd(), 'plugins'), join(process.cwd(), '..', 'plugins')];
  const found = candidates.find((candidate) => existsSync(candidate));
  return found ?? candidates[0];
}

/** The folder one add-on owns: `<root>/<id>`. */
export function pluginDirectory(id: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!/^[a-z][a-z0-9_-]{2,31}$/.test(id)) {
    throw new Error(`Refusing an add-on id that is not a plain name: ${id}`);
  }
  return join(pluginsRoot(env), id);
}

export function ensurePluginDirectory(id: string, env: NodeJS.ProcessEnv = process.env): string {
  const directory = pluginDirectory(id, env);
  mkdirSync(directory, { recursive: true });
  return resolve(directory);
}
