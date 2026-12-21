// Book a flight on the globe. The globe is web/assets/book.js; the JSON it talks to is api/booking.js.
import { html } from '../../../core/lib.js';
import { layout } from '../../views.js';

export default {
  'GET /book': async (req, res, user) => await layout('Book a flight', user, html`<h1>Book a flight</h1>
<div id="book-globe"></div><script src="/book.js"></script>`),
};
