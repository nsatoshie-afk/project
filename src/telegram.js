// telegram.js — the few Bot API calls the bot needs, over plain fetch.

export class Telegram {
  constructor(token) {
    this.base = `https://api.telegram.org/bot${token}/`;
  }

  async call(method, body) {
    const res = await fetch(this.base + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    if (!json.ok) {
      const err = new Error(json.description || `Telegram ${method} failed`);
      err.code = json.error_code;
      throw err;
    }
    return json.result;
  }

  /** sendMessage; if Markdown fails to parse (e.g. a symbol with _), resend as plain text. */
  async sendMessage(chatId, text, opts = {}) {
    try {
      return await this.call('sendMessage', { chat_id: chatId, text, ...opts });
    } catch (e) {
      if (opts.parse_mode && /parse entities/i.test(e.message)) {
        const { parse_mode, ...rest } = opts;
        return this.call('sendMessage', { chat_id: chatId, text, ...rest });
      }
      throw e;
    }
  }

  async sendPhoto(chatId, png, caption) {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (caption) form.append('caption', caption);
    form.append('photo', new Blob([png], { type: 'image/png' }), 'pnl-card.png');
    const res = await fetch(this.base + 'sendPhoto', { method: 'POST', body: form });
    const json = await res.json().catch(() => ({ ok: false }));
    if (!json.ok) throw new Error(json.description || 'sendPhoto failed');
    return json.result;
  }

  answerCallbackQuery(id) {
    return this.call('answerCallbackQuery', { callback_query_id: id }).catch(() => {});
  }
}
