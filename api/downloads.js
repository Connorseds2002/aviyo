// The vQFA ACARS installer: the download button on /acars, and the app's own updater (it answers on API_URL too).
import { existsSync, createReadStream, statSync } from 'node:fs';
import { VA_SLUG } from '../core/brand.js';
import { ACARS_SETUP } from '../core/config.js';
import { redirect, HttpError } from '../core/lib.js';

export default {
  'GET /download/vqfa-acars-setup.exe': (req, res) => {
    if (!existsSync(ACARS_SETUP)) throw new HttpError(404, 'ACARS download not published yet');
    res.writeHead(200, { 'content-type': 'application/vnd.microsoft.portable-executable', 'content-length': statSync(ACARS_SETUP).size, 'content-disposition': `attachment; filename="${VA_SLUG}-acars-setup.exe"` });
    createReadStream(ACARS_SETUP).pipe(res);
  },
  // Apps before 1.1.0 link their "update" banner here: send them to the installer.
  'GET /download/vqfa-acars.zip': (req, res) => redirect(res, '/download/vqfa-acars-setup.exe'),
};
