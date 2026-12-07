import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

/**
 * The key that turns an add-on on for one company.
 *
 * Same shape and same issuer identity as the licence key: an Ed25519 signature
 * over the literal text of the payload, verified by the public key this
 * installation already trusts. Nothing is compiled into the program that could
 * mint one, so an add-on cannot be enabled by editing the database or the
 * files on disk - only by a key the supplier signed for that company.
 *
 *     KYNP1.<base64url(payload JSON)>.<base64url(signature)>
 */
export const PLUGIN_KEY_PREFIX = 'KYNP1';

export interface PluginActivationPayload {
  v: 1;
  kind: 'PLUGIN';
  /** The add-on this key turns on. */
  plugin: string;
  /** The company it is issued for, by id. */
  company: string;
  /** Optional last day it is valid, `YYYY-MM-DD`. Absent means no expiry. */
  exp?: string;
}

export class PluginKeyError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluginKeyError';
  }
}

function b64url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(value: string): Buffer {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded + '='.repeat((4 - (padded.length % 4)) % 4), 'base64');
}

function parse(raw: string): { payload: PluginActivationPayload; message: string; signature: Buffer } {
  const text = String(raw ?? '').trim();
  const parts = text.split('.');
  if (parts.length !== 3 || parts[0] !== PLUGIN_KEY_PREFIX) {
    throw new PluginKeyError(
      'PLUGIN_KEY_MALFORMED',
      'مفتاح تفعيل الإضافة غير صالح: لازم يكون المفتاح اللي وصلك من المورّد كما هو، بدون مسافات أو تعديل. ' +
        'الإصلاح: انسخ المفتاح كامل من رسالة المورّد وأعد المحاولة.',
    );
  }
  let payload: PluginActivationPayload;
  try {
    payload = JSON.parse(fromB64url(parts[1]).toString('utf8')) as PluginActivationPayload;
  } catch {
    throw new PluginKeyError(
      'PLUGIN_KEY_MALFORMED',
      'مفتاح تفعيل الإضافة تالف: المحتوى مش مقروء. الإصلاح: اطلب من المورّد إعادة إرسال المفتاح كما هو وأعد المحاولة.',
    );
  }
  return { payload, message: `${parts[0]}.${parts[1]}`, signature: fromB64url(parts[2]) };
}

/**
 * Verifies a key against the public keys this installation trusts, and checks
 * that it was issued for exactly this add-on and this company.
 */
export function verifyPluginKey(
  raw: string,
  trustedPublicPems: string[],
  expected: { plugin: string; company: string },
  today: Date = new Date(),
): PluginActivationPayload {
  const { payload, message, signature } = parse(raw);

  if (!trustedPublicPems || trustedPublicPems.length === 0) {
    throw new PluginKeyError(
      'PLUGIN_KEY_NO_VERIFIER',
      'مفيش مفتاح تحقق مثبت على البرنامج، فمش ممكن التأكد من أي مفتاح تفعيل. ' +
        'الإصلاح: راجع تثبيت البرنامج (ملف مفتاح الترخيص) أو تواصل مع المورّد.',
    );
  }

  let trusted = false;
  for (const pem of trustedPublicPems) {
    try {
      if (verify(null, Buffer.from(message, 'utf8'), createPublicKey(pem), signature)) {
        trusted = true;
        break;
      }
    } catch {
      // A key file that cannot be read is not a signature match; try the next.
    }
  }
  if (!trusted) {
    throw new PluginKeyError(
      'PLUGIN_KEY_BAD_SIGNATURE',
      'توقيع مفتاح التفعيل مش مطابق للمفتاح المعتمد على البرنامج. ' +
        'الإصلاح: تأكد أن المفتاح صادر من المورّد لنفس البرنامج، واطلب مفتاحاً جديداً لو الشك مستمر.',
    );
  }

  if (payload.kind !== 'PLUGIN' || payload.v !== 1) {
    throw new PluginKeyError(
      'PLUGIN_KEY_WRONG_KIND',
      'المفتاح ده مش مفتاح تفعيل إضافة. الإصلاح: استخدم مفتاح تفعيل الإضافة اللي أرسله المورّد.',
    );
  }
  if (payload.plugin !== expected.plugin) {
    throw new PluginKeyError(
      'PLUGIN_KEY_WRONG_PLUGIN',
      `المفتاح ده صادر لإضافة «${payload.plugin}» مش للإضافة «${expected.plugin}». ` +
        'الإصلاح: اطلب من المورّد مفتاح تفعيل للإضافة الصح.',
    );
  }
  if (payload.company !== expected.company) {
    throw new PluginKeyError(
      'PLUGIN_KEY_WRONG_COMPANY',
      'المفتاح ده صادر لشركة تانية، مش للشركة اللي بتحاول تفعّل عليها. ' +
        'الإصلاح: اطلب من المورّد مفتاح تفعيل بنفس رقم الشركة اللي في شاشة الشركات.',
    );
  }
  if (payload.exp) {
    const lastDay = new Date(`${payload.exp}T23:59:59.999Z`);
    if (Number.isNaN(lastDay.getTime())) {
      throw new PluginKeyError(
        'PLUGIN_KEY_MALFORMED',
        'تاريخ انتهاء مفتاح التفعيل غير صالح. الإصلاح: اطلب من المورّد مفتاحاً جديداً.',
      );
    }
    if (today.getTime() > lastDay.getTime()) {
      throw new PluginKeyError(
        'PLUGIN_KEY_EXPIRED',
        `مفتاح تفعيل الإضافة انتهت صلاحيته في ${payload.exp}. الإصلاح: اطلب من المورّد مفتاح تجديد لنفس الشركة.`,
      );
    }
  }
  return payload;
}

/** The supplier's side. Never shipped: it needs the private key. */
export function mintPluginKey(payload: PluginActivationPayload, privateKeyPem: string): string {
  const body = { ...payload };
  const encoded = b64url(Buffer.from(JSON.stringify(body), 'utf8'));
  const message = `${PLUGIN_KEY_PREFIX}.${encoded}`;
  const signature = sign(null, Buffer.from(message, 'utf8'), createPrivateKey(privateKeyPem));
  return `${message}.${b64url(signature)}`;
}
