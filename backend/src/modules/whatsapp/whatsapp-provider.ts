import { randomUUID } from 'node:crypto';

/**
 * Who actually carries the message.
 *
 * The program talks to this interface and to nothing else, so the shop can
 * change the company behind it without any screen changing, and the tests can
 * prove the whole path with the local provider that never opens a socket.
 */
export interface WhatsAppOutgoing {
  to: string;
  body: string;
}

export interface WhatsAppSendResult {
  providerMessageId: string;
}

export interface WhatsAppProvider {
  readonly name: WhatsAppProviderName;
  /** Whether this provider has what it needs to send at all. */
  readonly ready: boolean;
  send(message: WhatsAppOutgoing): Promise<WhatsAppSendResult>;
}

export type WhatsAppProviderName = 'local' | 'cloud';

/// The shop picked the real provider but has not finished setting it up. The
/// message is not lost: it stays pending with this reason beside it.
export class ProviderNotConfiguredError extends Error {
  constructor(missing: string) {
    super(`WhatsApp provider is not configured: ${missing}`);
    this.name = 'ProviderNotConfiguredError';
  }
}

/**
 * The default: the message is written down and goes no further.
 *
 * This is what makes the feature usable before anyone buys a business account.
 * An employee is never messaged by accident, and the screen shows exactly what
 * would have been sent, to which number, and when.
 */
export class LocalWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'local' as const;
  readonly ready = true;

  async send(_message: WhatsAppOutgoing): Promise<WhatsAppSendResult> {
    return { providerMessageId: `local-${randomUUID()}` };
  }
}

/**
 * The shop's own business account, through the Cloud API.
 *
 * Nothing here is switched on by itself: without a token and a sender id the
 * provider reports itself unready, and the delivery service leaves the message
 * pending with that reason instead of pretending it went out.
 */
export class CloudWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'cloud' as const;

  constructor(
    private readonly options: {
      token?: string | null;
      phoneNumberId?: string | null;
      endpoint?: string;
    },
  ) {}

  get ready(): boolean {
    return Boolean(this.options.token && this.options.phoneNumberId);
  }

  async send(message: WhatsAppOutgoing): Promise<WhatsAppSendResult> {
    if (!this.options.token) throw new ProviderNotConfiguredError('access token');
    if (!this.options.phoneNumberId) throw new ProviderNotConfiguredError('sender id');
    const endpoint = this.options.endpoint ?? 'https://graph.facebook.com/v21.0';
    const response = await fetch(`${endpoint}/${this.options.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: message.to,
        type: 'text',
        text: { body: message.body },
      }),
    });
    if (!response.ok) {
      // The provider's own words are kept as the reason, without the token
      // that produced them: a failure is shown to the shop, not swallowed.
      throw new Error(`WhatsApp provider refused the message (${response.status})`);
    }
    const payload = (await response.json()) as {
      messages?: Array<{ id?: string }>;
    };
    return { providerMessageId: payload.messages?.[0]?.id ?? `cloud-${randomUUID()}` };
  }
}

/// A number written the way a person writes it becomes the form the provider
/// accepts: digits only, with the country code in front and no plus sign.
export function normalizeWhatsAppNumber(raw: string | null | undefined): string | null {
  const digits = String(raw ?? '').replace(/[^\d]/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}
