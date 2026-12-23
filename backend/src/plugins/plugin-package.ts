import { gunzipSync, gzipSync } from 'node:zlib';

import { PluginManifest, parseManifest } from './plugin-manifest';
import { PluginSignature } from './plugin-signature';

/**
 * The `.kplugin` file: one gzipped JSON envelope.
 *
 * A single file is what makes an add-on installable on a customer's server
 * without a build toolchain, a package manager, or a second copy of the
 * program. Gzip rather than zip because the program already carries zlib and
 * nothing else: a zip reader would be a new dependency shipped to every
 * installation to unpack a file only the frame ever reads.
 *
 * Layout:
 *
 *   { "format": 1, "manifest": {...}, "files": { "plugin.js": "...", "migrations/0001_init.sql": "..." } }
 *
 * Every file is UTF-8 text. An add-on's pictures and fonts are not in here
 * yet; when one needs them they get their own entry type rather than being
 * smuggled through a text field.
 */
export interface PluginPackage {
  /** The manifest as the file holds it, exactly as it was signed. */
  rawManifest: Record<string, unknown>;
  manifest: PluginManifest;
  files: Record<string, string>;
  /** Present only on a signed package; the install path verifies it. */
  signature: PluginSignature | null;
}

/** The one file every package must carry: the code the frame calls. */
export const PLUGIN_CODE_FILE = 'plugin.js';

const MAX_UNCOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 200;

export class PluginPackageError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluginPackageError';
  }
}

function badPackage(detail: string): PluginPackageError {
  return new PluginPackageError(
    'PLUGIN_PACKAGE_UNREADABLE',
    `الملف مش حزمة إضافة صالحة (${detail}). الإصلاح: اطلب من المورّد ملف .kplugin سليم وأعد التركيب.`,
  );
}

export function readPluginPackage(buffer: Buffer): PluginPackage {
  if (!buffer || buffer.length === 0) throw badPackage('الملف فاضي');
  let json: string;
  try {
    json = gunzipSync(buffer, { maxOutputLength: MAX_UNCOMPRESSED_BYTES }).toString('utf8');
  } catch {
    throw badPackage('تعذر فك الضغط');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw badPackage('المحتوى ليس JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw badPackage('المحتوى ليس كائن JSON');
  const envelope = parsed as Record<string, unknown>;

  if (Number(envelope.format) !== 1) {
    throw new PluginPackageError(
      'PLUGIN_PACKAGE_BAD_FORMAT',
      `صيغة حزمة الإضافة رقم ${String(envelope.format)} غير معروفة للنسخة المثبتة. الإصلاح: حدّث البرنامج ثم أعد تركيب الإضافة، أو اطلب نسخة من الإضافة بصيغة أحدث إصدار.`,
    );
  }

  const manifest = parseManifest(envelope.manifest);

  const filesRaw = envelope.files;
  if (!filesRaw || typeof filesRaw !== 'object' || Array.isArray(filesRaw)) {
    throw badPackage('قائمة الملفات ناقصة');
  }
  const files: Record<string, string> = {};
  const entries = Object.entries(filesRaw as Record<string, unknown>);
  if (entries.length > MAX_FILES) throw badPackage('عدد الملفات أكبر من المسموح');
  let total = 0;
  for (const [name, content] of entries) {
    if (typeof content !== 'string') throw badPackage(`الملف ${name} ليس نصاً`);
    if (!name || name.startsWith('/') || name.includes('..') || name.includes('\\')) {
      throw badPackage(`مسار ملف غير آمن: ${name}`);
    }
    total += content.length;
    if (total > MAX_UNCOMPRESSED_BYTES) throw badPackage('حجم المحتوى أكبر من المسموح');
    files[name] = content;
  }

  if (typeof files[PLUGIN_CODE_FILE] !== 'string' || files[PLUGIN_CODE_FILE].trim().length === 0) {
    throw badPackage(`ملف الكود ${PLUGIN_CODE_FILE} ناقص`);
  }
  for (const migration of manifest.migrations) {
    if (typeof files[`migrations/${migration}`] !== 'string') {
      throw badPackage(`ملف الترحيل migrations/${migration} مذكور في ملف التعريف وغير موجود في الحزمة`);
    }
  }

  // The signature is read here and verified by the caller, before anything is
  // unpacked. A malformed one is passed on as it is, so the verifier refuses it
  // with its own message instead of this reader guessing.
  const signature = (envelope.signature ?? null) as PluginSignature | null;

  return { rawManifest: envelope.manifest as Record<string, unknown>, manifest, files, signature };
}

/** Rebuilds the envelope. Used by the tests and by the packaging tool. */
export function writePluginPackage(
  manifest: PluginManifest,
  files: Record<string, string>,
  signature?: PluginSignature | null,
): Buffer {
  return gzipSync(
    Buffer.from(
      JSON.stringify({ format: 1, manifest, files, ...(signature ? { signature } : {}) }),
      'utf8',
    ),
  );
}
