import { KeyObject, sign, verify } from 'node:crypto';

import { PluginManifest } from './plugin-manifest';

/**
 * A `.kplugin` package is code that runs inside this server with the program's
 * own database access. Whoever can hand the operator a package can therefore
 * read and write everything the program can. So a package carries a signature
 * made by the vendor's key, and the server checks it before a single file is
 * unpacked.
 *
 * The signed text is the package content itself: the format number, the
 * manifest and every file, in a fixed order. Changing one byte of any file
 * changes the text and the signature no longer matches.
 *
 * The same key pair signs licences and packages. The `usage` field keeps them
 * apart: a licence key may never be presented as a package signature, and a
 * package signature may never be presented as a licence.
 */
export const PLUGIN_SIGNATURE_USAGE = 'plugin-package';
export const PLUGIN_SIGNATURE_FORMAT = 1;

export interface PluginSignature {
  format: number;
  usage: string;
  keyId: string;
  sig: string;
}

export class PluginSignatureError extends Error {
  constructor(
    readonly code:
      | 'PLUGIN_SIGNATURE_MISSING'
      | 'PLUGIN_SIGNATURE_INVALID'
      | 'PLUGIN_SIGNATURE_WRONG_USAGE',
    message: string,
  ) {
    super(message);
    this.name = 'PluginSignatureError';
  }
}

/** The exact bytes a package signature covers. */
/** The manifest as the package carries it: the vendor's own JSON, not a re-built one. */
export type SignedManifest = PluginManifest | Record<string, unknown>;

export function canonicalPackageText(
  manifest: SignedManifest,
  files: Record<string, string>,
): string {
  const orderedFiles: Record<string, string> = {};
  for (const name of Object.keys(files).sort()) orderedFiles[name] = files[name];
  return JSON.stringify({
    format: PLUGIN_SIGNATURE_FORMAT,
    usage: PLUGIN_SIGNATURE_USAGE,
    manifest,
    files: orderedFiles,
  });
}

/** Used by the packaging tool. The private key never leaves the vendor's PC. */
export function signPluginPackage(
  manifest: SignedManifest,
  files: Record<string, string>,
  privateKey: KeyObject,
  keyId: string,
): PluginSignature {
  // The manifest is signed exactly as the package carries it. The packager writes the manifest it
  // validated, and the tool that signs an existing package must not re-shape it: two normalizations of
  // the same file would have to agree byte for byte forever, and a reader that fills a new default
  // later would silently stop matching packages that were signed before it. The signature covers the
  // bytes in the file; parseManifest still decides what the program may do with them.
  const text = canonicalPackageText(manifest, files);
  const sig = sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url');
  return { format: PLUGIN_SIGNATURE_FORMAT, usage: PLUGIN_SIGNATURE_USAGE, keyId, sig };
}

/**
 * Refuses a package that is not signed by the vendor's key, and refuses a
 * signature that was made for something else.
 */
export function verifyPluginSignature(
  manifest: SignedManifest,
  files: Record<string, string>,
  signature: PluginSignature | null | undefined,
  publicKey: KeyObject | null,
): void {
  if (!signature || typeof signature !== 'object') {
    throw new PluginSignatureError(
      'PLUGIN_SIGNATURE_MISSING',
      'حزمة الإضافة دي مش موقّعة، ومينفعش تتثبت من غير توقيع المورّد. الإصلاح: اطلب من المورّد نسخة موقّعة من الإضافة.',
    );
  }
  if (signature.usage !== PLUGIN_SIGNATURE_USAGE || Number(signature.format) !== PLUGIN_SIGNATURE_FORMAT) {
    throw new PluginSignatureError(
      'PLUGIN_SIGNATURE_WRONG_USAGE',
      'التوقيع اللي على الحزمة دي مش توقيع حزمة إضافة. الإصلاح: اطلب نسخة موقّعة من المورّد.',
    );
  }
  if (!publicKey || typeof signature.sig !== 'string' || !signature.sig) {
    throw new PluginSignatureError(
      'PLUGIN_SIGNATURE_INVALID',
      'تعذر التحقق من توقيع الحزمة. الإصلاح: تأكد إن البرنامج بيحمل مفتاح المورّد، واطلب نسخة سليمة من الإضافة.',
    );
  }
  const text = canonicalPackageText(manifest, files);
  let ok = false;
  try {
    ok = verify(null, Buffer.from(text, 'utf8'), publicKey, Buffer.from(signature.sig, 'base64url'));
  } catch {
    ok = false;
  }
  if (!ok) {
    throw new PluginSignatureError(
      'PLUGIN_SIGNATURE_INVALID',
      'توقيع الحزمة مش مطابق لمحتواها. الإصلاح: الملف اتعدّل أو اتبوظ في النقل — اطلب نسخة جديدة من المورّد.',
    );
  }
}
