// Privacy policy and terms of use. Keep these in step with what the code actually stores and sends.
// Written to cover the strictest common rules: EU/UK GDPR, Australian Privacy Act (APPs), US COPPA and California (CCPA/CPRA).
import { IS_VQFA, VA_NAME } from '../../../core/brand.js';
import { DISCORD, CONTACT_EMAIL, LEGAL_COUNTRY } from '../../../core/config.js';
import { html } from '../../../core/lib.js';
import { layout } from '../../views.js';

const UPDATED = '19 December 2026';
const contact = () => html`${CONTACT_EMAIL ? html`<a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>` : `${VA_NAME} staff`}${
  DISCORD.invite ? html` or staff on our <a href="${DISCORD.invite}" rel="noopener">Discord</a>` : ''}`;

// Table of contents: [anchor, heading]. Each heading below uses the same anchor as its id.
const SECTIONS = [['who', 'Who we are'], ['store', 'What we store, and why'], ['see', 'Who can see it'], ['services', 'Other services we use'],
  ['cookies', 'Cookies'], ['acars', `The ${VA_NAME} ACARS app`], ['keep', 'How long we keep it'], ['rights', 'Your rights'],
  ['platforms', 'Networks and platforms you use with us'], ['children', 'Children'], ['security', 'Security'], ['contact', 'Contact, complaints and changes']];
const h2 = (id) => html`<h2 id="${id}">${SECTIONS.find(([a]) => a === id)[1]}</h2>`;

const privacy = () => html`<section class="card prose"><h1>Privacy policy</h1><p class="muted">Last updated ${UPDATED}</p>
<p>What ${VA_NAME} collects on this website and in the ${VA_NAME} ACARS app, why, and the choices you have.</p>
<nav aria-label="On this page"><ol>${SECTIONS.map(([id, title]) => html`<li><a href="#${id}">${title}</a></li>`)}</ol></nav>

${h2('who')}
<p>${VA_NAME} is a free, non-commercial virtual airline for flight simulation, run by volunteers based in ${LEGAL_COUNTRY}.
The ${VA_NAME} staff team decides how your data is used (the "data controller"). Contact: ${contact()}.</p>
<p>This policy covers the ${VA_NAME} crew centre (this website) and the ${VA_NAME} ACARS app. VATSIM, IVAO, SimBrief, Discord and Google
look after the data you give them themselves: see <a href="#platforms">Networks and platforms</a>.</p>
<p>We don't sell or share your personal information for advertising, show ads, use analytics or tracking, send your data to AI services,
or make automated decisions against you beyond this one: flight reports are accepted automatically, sent to staff review, or rejected
automatically, by rules staff set (for example hard landings, a crash or a random sample). If a rule rejects your flight you're told why,
and a staff member will look at it if you appeal with a support ticket.</p>

${h2('store')}
<div class="scroll" role="region" tabindex="0" aria-label="Data we keep, why, and the legal basis"><table><thead><tr><th>Data</th><th>Why</th><th>Legal basis (GDPR)</th></tr></thead><tbody>
<tr><td>Name, email, password (stored only as a one-way hash that nobody can read)</td><td>Your account and logging in</td><td>Needed to provide the service you signed up for (contract)</td></tr>
<tr><td>Your ACARS API key (a random code for other ACARS clients; make a new one any time on your dashboard), and a login for each ${VA_NAME} ACARS app you log in to (stored scrambled, with when it was made and last used; it ends after 30 days without use or when you sign it out)</td><td>The ${VA_NAME} ACARS app</td><td>Contract</td></tr>
<tr><td>When you confirmed your email; codes and password-reset links we email you (stored scrambled; codes last 15 minutes, links 1 hour)</td><td>Checking the email is really yours</td><td>Contract, and legitimate interest in security</td></tr>
<tr><td>Two-factor (2FA) app key, if you turn 2FA on (required for staff)</td><td>Checking the codes from your authenticator app</td><td>Your consent; for staff, legitimate interest in protecting members' data</td></tr>
<tr><td>Bookings and flight reports: flight number, airports, aircraft and its simulator name (livery), flight time, fuel used, landing rate, touchdown position, G force and attitude, bounces, fuel at blocks-off and touchdown, whether the simulator was paused, sped up, slewed, refuelled in the air, crashed or landed gear-up, points, network, claim proof links.
From ${VA_NAME} ACARS 1.5.0 also: a flight log of what you did in the cockpit with the time, altitude and speed of each entry (lights, flaps, gear, parking brake,
spoilers, engines running, transponder code, autopilot, blocks off, takeoff and touchdown), whether the autopilot was on at touchdown and your explanation
if we ask for one, which of those items your simulator reported, which simulator you used, and the flight score worked out from all this</td><td>Running the airline: logging and reviewing your flights, and showing you how the flight went</td><td>Contract</td></tr>
<tr><td>Comments on your flight reports: yours, and staff's (including the note that comes with a decision), with when each was written. Staff see who wrote each comment; you see staff's as "${VA_NAME} staff". Kept with the flight report.</td><td>Talking to staff about a flight, and telling you why it was accepted or rejected</td><td>Contract</td></tr>
<tr><td>Issues found in filed flights' data that point to a fault in our app or site (for example a reading that disagrees with the flight log), with the simulator, aircraft and an example PIREP number. Kept until staff dismiss them once the fault is fixed.</td><td>Finding and fixing bugs</td><td>Legitimate interest in a working service</td></tr>
<tr><td>vAMSYS hours transfer requests: the hours, points and old pilot ID you give, your screenshot link and note, and staff's decision and note</td><td>Adding the hours and points you flew on vAMSYS to your record, if you ask</td><td>Contract</td></tr>
<tr><td>Live position, altitude, speed and heading while a ${VA_NAME} ACARS flight is running (deleted when you file)</td><td>The public live map</td><td>Contract</td></tr>
<tr><td>The path of a flight in progress (a position about every 20 seconds; deleted when you file, or after 2 days)</td><td>Checking whether a flight entered an airspace staff review</td><td>Contract</td></tr>
<tr><td>Messages you send to staff from ${VA_NAME} ACARS during a flight (what it's about, your message, the route and time), and staff's replies. We post each new message to our staff channel on Discord. Kept until you delete your account.</td><td>Staff review and answer problems on a flight, such as a go-around, a diversion or a maintenance request</td><td>Contract</td></tr>
<tr><td>VATSIM CID, IVAO VID, SimBrief username (optional)</td><td>Recording which network you flew on; showing your SimBrief plan and checking your fuel against it</td><td>Your consent, by adding them. Remove them any time on your dashboard.</td></tr>
<tr><td>Discord user ID and your roles in our Discord server (optional)</td><td>Discord login, giving staff access, and giving you the Pilot role and your rank's role in our server</td><td>Your consent, by linking. Unlink any time on your dashboard.</td></tr>
<tr><td>Passkeys you add (optional): a public key, a name you choose, and when it was added and last used. Your fingerprint or face never leaves your device.</td><td>Passkey login</td><td>Your consent, by adding one. Remove them any time on your dashboard.</td></tr>
<tr><td>Google account ID (optional); your name and email from Google when you join with it</td><td>Google login</td><td>Your consent, by using Google login. Unlink any time on your dashboard.</td></tr>
<tr><td>Login session; a count of wrong passwords per email, and of log-in, join, password-reset and ACARS app login requests per IP address, kept 15 minutes</td><td>Keeping accounts secure</td><td>Legitimate interest in security</td></tr>
<tr><td>Daily backups of the database (kept 14 days)</td><td>Recovering from mistakes or failures</td><td>Legitimate interest in not losing members' data</td></tr>
<tr><td>If something breaks while you use the site: the time, the page, your account number and the technical error (kept 30 days)</td><td>Finding and fixing bugs</td><td>Legitimate interest in a working service</td></tr>
<tr><td>When you agreed to these terms</td><td>A record of your agreement</td><td>Legal obligation and legitimate interest</td></tr>
</tbody></table></div>
<p>We don't keep your IP address, except for 15 minutes when the ACARS app asks to log in, to stop abuse. Our hosting provider may keep it in short-lived server logs, and Cloudflare sees it when the Join page checks you're human.</p>

${h2('see')}
<ul>
<li><b>Members:</b> the Staff page shows staff members' names and positions.</li>
<li><b>Everyone:</b> the live map shows the callsign, position, altitude, speed and route of flights in progress. Your name and email are never public.</li>
<li><b>Members:</b> logged-in members see each other's name, pilot ID, hours and points on the leaderboard.</li>
<li><b>You:</b> your profile, bookings, flight reports and their review status, on your dashboard.</li>
<li><b>Staff:</b> staff with the right permission can see and edit pilot profiles, review flights, claims and pilot messages, and suspend accounts. Full admins can download a backup of the database.
Staff only get the permissions their job needs.</li>
<li><b>Nobody else</b>, unless the law requires us to share something, or it's needed to protect someone's safety.</li>
</ul>

${h2('services')}
<p>These services receive some data. Several are in the United States or other countries, so your data may be handled outside your country.
Where the law requires it, we rely on each provider's own safeguards, such as the EU Standard Contractual Clauses or the EU–US Data Privacy Framework.</p>
<ul>
<li><b>Our hosting provider</b> runs the server and stores the database (Railway or Render, which may host it outside your country).</li>
<li><b>Email:</b> our server sends email to your address through our hosting or email provider: login and email-confirmation codes, password-reset links,
a notice when a new ${VA_NAME} ACARS app is connected to your account, a welcome email with your pilot ID, updates on your flight reports and
vAMSYS hours transfer (sent for review, accepted or not), and, if staff turn it on, a reminder after a long time without a flight.
We send no newsletters or marketing email. The emails load the ${VA_NAME} logo from our own website.</li>
<li><b>Google</b> (US), only if you log in with or link Google. Google tells us your account ID, name, email and whether Google has confirmed that email.</li>
<li><b>Discord</b> (US), only if you log in with or link Discord. If linked, we may check your roles in our server each time you log in,
and about 30 minutes before you land our bot sends you a direct message with your flight number, arrival and alternate airports and their weather.
Our bot also gives you the Pilot role and sets your server nickname to your name and pilot ID, and messages you the reason if staff reject a flight.</li>
<li><b>Cloudflare Turnstile</b> (US), if switched on, checks you're human on the Join page. Cloudflare sees your IP address and browser details.</li>
<li><b>VATSIM and IVAO:</b> we read their public "who's online" data and match it to your CID or VID. We don't send them anything.</li>
<li><b>SimBrief</b> (US), if you add your username: we send it to SimBrief to fetch your latest flight plan.</li>
<li><b>aviationweather.gov</b> (US): we send airport codes only, to get weather reports and airport locations.</li>
<li><b>Open-Meteo</b> (Switzerland): our server asks for weather on a fixed world grid. Nothing about you is sent.</li>
<li><b>Live map:</b> only if you press "Show map", your browser loads the map from cdnjs (Cloudflare) and OpenStreetMap, which see your IP address.</li>
<li><b>Booking globe:</b> only if you press "Show the globe" (on the website or in the app), your browser loads it from jsdelivr.net, which sees your IP address.</li>
<li><b>Microsoft</b> (US), only on a PC without the Microsoft Edge WebView2 runtime, and only if you say yes when the ${VA_NAME} ACARS app offers to install it:
the app downloads Microsoft's installer from Microsoft's servers, which see that PC's IP address. If you say no, the app opens Microsoft's download page in your own browser instead.</li>
</ul>
<p>Links to other websites, including on our <a href="/partners">Partners</a> and Events pages, take you to sites we don't run. Their own privacy policies apply there.</p>

${h2('cookies')}
<p>We only use cookies needed for logging in, so the law doesn't require a cookie banner. We use no tracking, analytics or advertising cookies.</p>
<ul><li><code>sid</code>: keeps you logged in, for up to 30 days, and is removed when you log out.</li>
<li><code>dstate</code>: protects Discord and Google login, lasts 10 minutes and is set only when you use them.</li>
<li><code>next</code>: brings you back to the "Connect ${VA_NAME} ACARS" page after you log in, lasts up to 15 minutes and is set only when you connect the app.</li></ul>
<p>Your browser also keeps one display choice outside cookies: <code>bk-globe</code> in its local storage, which remembers whether the booking page opens on the globe.
It never leaves your device, and clearing your browser's site data removes it.</p>

${h2('acars')}
<p>The app runs on your computer. It reads position, speed, fuel, landing forces, pause and sim-rate state and similar data from your simulator. It saves the crew centre address,
its login (encrypted by Windows for your Windows account only), any flight in progress and your last landing in your Windows <code>%APPDATA%\\${VA_NAME}-ACARS</code> folder,
and the app window's own browser data in <code>%LOCALAPPDATA%\\${VA_NAME}-ACARS</code>.
It sends data only to the ${VA_NAME} crew centre: your position about every 20 seconds while a flight is running, and the flight report when you file it.
The one other place it connects is Microsoft, and only on a PC without the WebView2 runtime, if you say yes to installing it (see <a href="#services">Other services</a>).
When you press Log in, it also opens the crew centre in your browser so you can type the code it shows.
Deleting the app doesn't delete those folders; delete them yourself to remove everything the app saved.</p>

${h2('keep')}
<ul>
<li><b>Your account, bookings and flight reports:</b> until you delete your account, or until we close an account that broke our terms.</li>
<li><b>Live map position and flight path:</b> until you file the flight (the path at most 2 days). It stops showing on the map after 5 minutes without an update.</li>
<li><b>Email codes:</b> 15 minutes. <b>Password-reset links:</b> 1 hour. <b>ACARS app login codes:</b> 10 minutes.</li>
<li><b>Wrong-password counts and ACARS app login requests (with IP address):</b> 15 minutes.</li>
<li><b>Login sessions:</b> up to 30 days, or until you log out.</li>
<li><b>Error log entries:</b> 30 days.</li>
<li><b>Backups:</b> 14 days, so deleted data is gone from every copy within 14 days. Backups never include login sessions or ACARS keys.</li>
<li><b>What the ACARS app saves on your computer:</b> until you delete it.</li>
</ul>

${h2('rights')}
<p>Wherever you live, you can:</p>
<ul>
<li><b>See and download</b> everything we hold about you: use "Download my data" on your <a href="/dashboard">dashboard</a>.</li>
<li><b>Correct</b> your profile on your dashboard, or ask us to correct anything else.</li>
<li><b>Delete</b> your account from your dashboard.</li>
<li><b>Withdraw consent</b> by removing your network IDs or SimBrief username, unlinking Discord or Google, or removing passkeys on your dashboard.
This doesn't affect what we did with your consent before.</li>
<li><b>Object to or limit</b> how we use your data, by contacting us.</li>
</ul>
<p>For anything you can't do yourself, contact ${contact()}. We'll reply within 30 days and won't treat you differently for using your rights.
We may first check that the request really comes from the account owner, for example by asking you to write from the account's email.</p>

${h2('platforms')}
<p>These services run separately from ${VA_NAME} and look after your data with them under their own policies. We only read what's described above.</p>
<ul>
<li><b>VATSIM</b>: <a href="https://vatsim.net/docs/policy/privacy-policy" rel="noopener">privacy policy</a></li>
<li><b>IVAO</b>: <a href="https://wiki.ivao.aero/en/home/ivao/privacypolicy" rel="noopener">privacy policy</a></li>
<li><b>SimBrief</b> (Navigraph): <a href="https://navigraph.com/legal/privacy-policy" rel="noopener">privacy policy</a></li>
<li><b>Discord</b>: <a href="https://discord.com/privacy" rel="noopener">privacy policy</a></li>
<li><b>Google</b>: <a href="https://policies.google.com/privacy" rel="noopener">privacy policy</a></li>
</ul>

${h2('children')}
<p>${VA_NAME} is not for children under 13. You must be 16 or over to join if you live in the EU or UK, unless your country sets a lower age.
If we learn that an account belongs to someone too young, we'll delete it. Parents can ask us to do so.</p>

${h2('security')}
<p>Passwords are hashed with scrypt, the site uses HTTPS, logins and codes are rate-limited, every email is confirmed with a code,
changing your email needs your current password, and staff must use two-factor login. If a data breach is likely to harm you,
we'll tell you and the regulator as the law requires.</p>
<p>Don't put passwords or sensitive personal details in your profile, flight reports or claim proof links: staff can see them.</p>

${h2('contact')}
<p>Questions or requests: ${contact()}.</p>
<p>If you're unhappy with our answer, you can complain to your privacy regulator. In Australia that's the
<a href="https://www.oaic.gov.au" rel="noopener">OAIC</a>; in the UK, the <a href="https://ico.org.uk" rel="noopener">ICO</a>;
in the EU, your country's data protection authority. Other countries have their own regulators.</p>
<p>We'll post any changes on this page and update the date at the top. If a change is significant, we'll ask you to agree again when you next log in.</p></section>`;

const terms = () => html`<section class="card prose"><h1>Terms of use</h1><p class="muted">Last updated ${UPDATED}</p>
<p>By joining ${VA_NAME} or using the ${VA_NAME} ACARS app, you agree to these terms. Please also read the <a href="/privacy">privacy policy</a>.</p>

<h2>What ${VA_NAME} is</h2>
<p>${VA_NAME} is a free, non-commercial virtual airline for flight simulation and entertainment. It is <b>not affiliated with, endorsed by or connected to ${IS_VQFA ? 'Qantas\nor ' : ''}any real airline</b>. Any airline names, logos and trademarks belong to their owners and are used only to refer to them.
Nothing on this site, including weather reports and flight plans, is for real-world aviation or navigation.</p>
<p>Nothing costs money: there are no purchases, subscriptions or fees, so there is nothing to refund.</p>

<h2>Your account</h2>
<ul>
<li>You must be at least 13. In the EU or UK you must be 16, unless your country sets a lower age.</li>
<li>One account per person. Give your real email and keep it up to date.</li>
<li>Keep your password and ACARS API key secret. You are responsible for anything filed with them. If one leaks, change it straight away.</li>
</ul>

<h2>Flying with us</h2>
<ul>
<li>File honest flight reports. Don't fake, edit or replay flights, or submit false claim proof.</li>
<li>When flying online, follow the VATSIM or IVAO rules and code of conduct.</li>
<li>Be respectful to other members and staff, here and on our Discord. No harassment, hate or illegal content.</li>
<li>Don't try to break, overload or get around the security of the site, the ACARS app or other members' accounts.</li>
</ul>

<h2>What staff can do</h2>
<p>Staff review flights and claims and may accept or reject them. Staff may edit pilot profiles, and may suspend or remove accounts that break these terms.
If you think a decision was wrong, contact ${contact()}.</p>

<h2>The ${VA_NAME} ACARS app</h2>
<p>The app is free and provided "as is". Only download it from this site. It is not code-signed, so Windows may warn you the first time you run it.</p>

<h2>The service and our liability</h2>
<p>${VA_NAME} is free and run by volunteers. It is provided "as is", without any guarantee that it will be available or error-free, or that it will keep your data forever.
We may change, pause or stop any part of it.
As far as the law allows, ${VA_NAME} and its staff are not liable for any indirect loss, or for any loss from using the site or the app.</p>
<p><b>Your consumer rights:</b> nothing in these terms removes rights you have under consumer law that can't be excluded,
including the Australian Consumer Law and the consumer laws of the EU, the UK and other countries.</p>

<h2>Leaving, changes and law</h2>
<p>You can delete your account at any time from your dashboard. We may update these terms; we'll post the changes here, update the date at the top,
and ask you to agree again if a change is significant.</p>
<p>These terms are governed by the law of ${LEGAL_COUNTRY}. If you live in another country, you also keep any protections its law gives you
and can bring a claim in your local courts.</p></section>`;

export default {
  'GET /privacy': async (req, res, user) => await layout('Privacy policy', user, privacy()),
  'GET /terms': async (req, res, user) => await layout('Terms of use', user, terms()),
};
