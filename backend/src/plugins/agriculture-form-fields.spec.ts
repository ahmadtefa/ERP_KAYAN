import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseManifest } from './plugin-manifest';

/**
 * The agriculture add-on's forms, as a person fills them in.
 *
 * A field that names something the add-on already holds - a land, a labour type
 * - is a choice from that list, never typed text: a typed name that does not
 * match a row is refused by the add-on, so typing it is only a way to be
 * refused after the fact. Ahmed hit exactly that on the new-cycle screen: the
 * land field asked him to type a name he had already registered.
 */
const manifest = parseManifest(
  JSON.parse(
    readFileSync(join(__dirname, '..', '..', '..', 'addons', 'agriculture', 'manifest.json'), 'utf8'),
  ),
);

function field(screenId: string, key: string) {
  const screen = (manifest.screens ?? []).find((entry) => entry.id === screenId);
  if (!screen) throw new Error(`the add-on has no screen ${screenId}`);
  const found = (screen.fields ?? []).find((entry) => entry.key === key);
  if (!found) throw new Error(`screen ${screenId} has no field ${key}`);
  return found as { key: string; type?: string; route?: string; optionValue?: string; required?: boolean };
}

describe('the agriculture forms choose what they already hold', () => {
  it('asks for the land by choosing from the lands list', () => {
    const land = field('new-cycle', 'landName');
    expect(land.type).toBe('selectRoute');
    expect(land.route).toBe('lands');
    // The add-on stores the land's name, so the choice stores the name too.
    expect(land.optionValue).toBe('nameAr');
    expect(land.required).toBe(true);
  });

  it('never offers a land as typed text on any screen', () => {
    const offenders: string[] = [];
    for (const screen of manifest.screens ?? []) {
      for (const entry of (screen.fields ?? []) as Array<{ key: string; type?: string }>) {
        if (entry.key !== 'landName') continue;
        if (entry.type !== 'selectRoute') offenders.push(`${screen.id}.${entry.key}=${entry.type ?? 'text'}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('asks for the labour type by choosing from the labour-type list', () => {
    const labour = field('add-expense', 'laborKind');
    expect(labour.type).toBe('selectRoute');
    expect(labour.route).toBe('labor-kinds');
    expect(labour.optionValue).toBe('nameAr');
  });

  it('asks for the labour type only when the expense is labour, and then requires it', () => {
    // An equipment expense has no labour type: the question is hidden, its
    // answer is cleared, and it never travels with the row.
    const labour = field('add-expense', 'laborKind') as unknown as {
      showWhenField?: string;
      showWhenValues?: string[];
      required?: boolean;
    };
    expect(labour.showWhenField).toBe('kind');
    expect(labour.showWhenValues).toEqual(['LABOR']);
    expect(labour.required).toBe(true);
  });

  it('keeps the crop on the program own item picker', () => {
    const crop = field('new-cycle', 'cropItemId');
    expect(crop.type).toBe('item');
    expect(crop.required).toBe(true);
  });
});
