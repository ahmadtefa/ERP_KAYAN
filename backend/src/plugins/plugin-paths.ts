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

/**
 * Where an add-on's own Setup leaves its package for the program to install.
 *
 * The Setup cannot register an add-on - that means creating the add-on's schema
 * and recording it in the registry, which only the program does - so it puts
 * the package here and the program installs it on its next start, or as soon as
 * the add-ons screen is opened. `KAYAN_ADDONS_INBOX` names the folder outright;
 * otherwise it sits beside the add-ons themselves.
 */
/**
 * Where the add-ons this program was shipped with live.
 *
 * An edition program - «المروه للزراعة» - carries its activity inside its own
 * installer instead of asking the customer to run a second one. The folder sits
 * beside the program, and only the program names it: `KAYAN_BUNDLED_ADDONS` is
 * set by the shell that starts this server, never typed by a person.
 */
export function pluginBundledRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.KAYAN_BUNDLED_ADDONS ?? '').trim();
  if (configured) {
    if (!isAbsolute(configured)) {
      throw new Error('KAYAN_BUNDLED_ADDONS must be an absolute path.');
    }
    return configured;
  }
  return resolve(join(pluginsRoot(env), '..', 'bundled-addons'));
}

export function pluginInboxRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.KAYAN_ADDONS_INBOX ?? '').trim();
  if (configured) {
    if (!isAbsolute(configured)) {
      throw new Error('KAYAN_ADDONS_INBOX must be an absolute path.');
    }
    return configured;
  }
  return resolve(join(pluginsRoot(env), '..', 'addons-inbox'));
}
