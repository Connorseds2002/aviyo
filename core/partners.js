// Partners' logos. Staff upload them in Admin > Partners (web/pages/admin/partners.js) and visitors see them on /partners
// (web/pages/public/site.js). They are kept in the database (partner_images), so backups and restores carry them too, and they are
// served from this site's own address, so the Content Security Policy (server.js) needs no outside image host.
import { q } from './db.js';
import { HttpError, bad, send } from './lib.js';

export const MAX_LOGO_BYTES = 500 * 1024;

// The kind of picture, read from the file's own first bytes: never from its name or from what the browser said it was.
// Only picture types that can't carry a script; SVG is left out on purpose.
export function pictureType(b) {
  const at = (from, to) => b.subarray(from, to).toString('latin1');
  if (b.length > 8 && b[0] === 0x89 && at(1, 4) === 'PNG' && at(4, 8) === '\r\n\x1a\n') return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// An uploaded file ({ data } from parseMultipart in lib.js) checked and ready to store: a small PNG, JPEG or WebP, or a message
// the staff member can act on.
export function checkLogo(file) {
  if (!file.data.length) bad('That file is empty. Choose the logo again.');
  const kb = Math.ceil(file.data.length / 1024);
  if (file.data.length > MAX_LOGO_BYTES) bad(`That logo is ${kb} KB and the limit is ${MAX_LOGO_BYTES / 1024} KB. Save it smaller and try again.`);
  const type = pictureType(file.data);
  if (!type) bad('The logo must be a PNG, JPEG or WebP picture. SVG and other files are not accepted.');
  return { type, data: file.data };
}

export const setLogo = async (partnerId, { type, data }) => await q(`INSERT INTO partner_images (partner_id, type, data, updated) VALUES (?, ?, ?, ?) AS new
  ON DUPLICATE KEY UPDATE type = new.type, data = new.data, updated = new.updated`).run(partnerId, type, data, Date.now());
export const removeLogo = async (partnerId) => await q('DELETE FROM partner_images WHERE partner_id = ?').run(partnerId);

// The address of a partner's logo. `updated` is part of it, so a new logo shows at once and not the old one from the browser's cache.
export const logoUrl = (id, updated, admin = false) => `${admin ? '/admin' : ''}/partners/image?id=${id}&v=${updated}`;

// Sends a partner's logo. Visitors get it only while the partner is shown; staff (admin = true) also see a hidden partner's.
export async function sendLogo(res, id, admin = false) {
  const logo = id && await q(`SELECT i.type, i.data FROM partner_images i JOIN partners p ON p.id = i.partner_id
    WHERE i.partner_id = ?${admin ? '' : ' AND p.active = 1'}`).get(id);
  if (!logo) throw new HttpError(404);
  send(res, 200, logo.data, logo.type, { 'cache-control': admin ? 'private, no-store' : 'public, max-age=86400' });
}
