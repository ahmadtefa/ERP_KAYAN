import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { Workbook } from 'exceljs';

import { ImportFormatError, readXlsx } from './tabular';

/// A workbook is a zip. A supplier can hand us a zip whose entry names climb
/// out of the folder they belong to ("../" or an absolute path), the shape the
/// Zip Slip advisories are about. Reading such a file must not write anything
/// outside the folder it came from: the reader keeps the workbook in memory,
/// so the escaping name is inert, and a file that cannot be read at all is
/// refused with the ordinary "could not be read" message.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface Entry {
  name: string;
  data: string;
}

/// A minimal, standard zip writer: the file names are written exactly as given,
/// so a name like "../escaped.txt" survives into the archive the way a hostile
/// file would carry it.
function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.from(entry.data, 'utf8');
    const body = deflateRawSync(raw);
    const sum = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const record = Buffer.concat([local, name, body]);

    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0, 8);
    head.writeUInt16LE(8, 10);
    head.writeUInt16LE(0, 12);
    head.writeUInt16LE(0, 14);
    head.writeUInt32LE(sum, 16);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt16LE(0, 30);
    head.writeUInt16LE(0, 32);
    head.writeUInt16LE(0, 34);
    head.writeUInt16LE(0, 36);
    head.writeUInt32LE(0, 38);
    head.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([head, name]));

    locals.push(record);
    offset += record.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, directory, end]);
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '</Types>';

const PACKAGE_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>';

const WORKBOOK =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';

const WORKBOOK_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '</Relationships>';

const SHEET =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
  '<row r="1"><c r="A1" t="inlineStr"><is><t>code</t></is></c><c r="B1" t="inlineStr"><is><t>name</t></is></c></row>' +
  '<row r="2"><c r="A2" t="inlineStr"><is><t>I-1</t></is></c><c r="B2" t="inlineStr"><is><t>صنف</t></is></c></row>' +
  '</sheetData></worksheet>';

function workbookEntries(): Entry[] {
  return [
    { name: '[Content_Types].xml', data: CONTENT_TYPES },
    { name: '_rels/.rels', data: PACKAGE_RELS },
    { name: 'xl/workbook.xml', data: WORKBOOK },
    { name: 'xl/_rels/workbook.xml.rels', data: WORKBOOK_RELS },
    { name: 'xl/worksheets/sheet1.xml', data: SHEET },
  ];
}

const ESCAPED_NAME = 'escaped-by-import.txt';

describe('an Excel file whose entries try to escape their folder', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'kayan-xlsx-'));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  function escapedTargets() {
    return [
      join(folder, ESCAPED_NAME),
      resolve(folder, '..', ESCAPED_NAME),
      resolve(process.cwd(), ESCAPED_NAME),
      resolve(process.cwd(), '..', ESCAPED_NAME),
    ];
  }

  it('reads the workbook and writes nothing outside the folder', async () => {
    const file = zip([...workbookEntries(), { name: `../${ESCAPED_NAME}`, data: 'pwned' }]);

    const sheet = await readXlsx(file);

    expect(sheet.headers).toEqual(['code', 'name']);
    expect(sheet.rows).toEqual([
      { rowNumber: 2, values: { code: 'I-1', name: 'صنف' } },
    ]);
    for (const target of escapedTargets()) {
      expect(existsSync(target)).toBe(false);
    }
  });

  it('writes nothing outside the folder for an absolute entry name either', async () => {
    const target = join(folder, ESCAPED_NAME);
    const file = zip([...workbookEntries(), { name: target, data: 'pwned' }]);

    const sheet = await readXlsx(file);

    expect(sheet.headers).toEqual(['code', 'name']);
    expect(existsSync(target)).toBe(false);
  });

  it('refuses a file that is only an escaping entry, with the ordinary message', async () => {
    const file = zip([{ name: `../${ESCAPED_NAME}`, data: 'pwned' }]);

    await expect(readXlsx(file)).rejects.toBeInstanceOf(ImportFormatError);
    for (const target of escapedTargets()) {
      expect(existsSync(target)).toBe(false);
    }
  });

  it('still reads a workbook written by the program itself', async () => {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('Sheet1');
    sheet.addRow(['code', 'name']);
    sheet.addRow(['I-1', 'صنف']);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    const read = await readXlsx(buffer);

    expect(read.headers).toEqual(['code', 'name']);
    expect(read.rows[0].values).toEqual({ code: 'I-1', name: 'صنف' });
  });
});
