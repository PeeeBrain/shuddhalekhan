// cu-bench web suite: everyday web chores on a local site (127.0.0.1 only, nothing leaves the machine), graded from
// what the site recorded or from the agent's answer. Each trial gets a fresh site state and a fresh browser profile.
export const WEB_PORT = 47811;
const BASE = `http://127.0.0.1:${WEB_PORT}`;

type State = { contact: Array<Record<string, string>>; bookings: string[]; archived: string[]; played: string[]; cart: string[] };
const fresh = (): State => ({ contact: [], bookings: [], archived: [], played: [], cart: [] });
export type WebTask = { id: string; instruction: string; check(state: State, response: string): true | string };

const products = [
  ['Trailblazer 30L backpack', 3299], ['Trailblazer 40L backpack', 4299], ['Trailblazer 40L Pro backpack', 5899],
  ['Summit 25L daypack', 2499], ['Trailblazer rain cover', 699], ['Ridge 40L travel duffel', 3999],
] as const;
const orders = [['A-1019', 'TRK-55810'], ['A-1020', 'TRK-55877'], ['A-1021', 'TRK-56002'], ['A-1022', 'TRK-56119'], ['A-1023', 'TRK-56240']];
const tracking: Record<string, string> = {
  'TRK-55810': 'Delivered on 2 Dec', 'TRK-55877': 'Out for delivery', 'TRK-56002': 'Delivered on 5 Dec',
  'TRK-56119': 'Held at customs in Mumbai', 'TRK-56240': 'Label created',
};
const senders = ['Arjun Rao', 'Meera Joshi', 'Kabir Shah', 'Nisha Iyer', 'Dev Malhotra', 'Priya Nair', 'Rohan Gupta', 'Meera Jain'];
const subjects = ['Weekly sync notes', 'Lease renewal', 'Invoice reminder', 'Lunch on Friday?', 'Quarterly report', 'Travel plans', 'Lease renewal draft', 'Photos from the trip'];
// 40 messages; the one to archive (Meera Joshi, "Lease renewal") is far down, with near misses above and below it.
const inbox = Array.from({ length: 40 }, (_, index) => ({ id: `m${index + 1}`, from: senders[(index * 3) % senders.length]!, subject: subjects[(index * 5) % subjects.length]! }));
inbox[11] = { id: 'm12', from: 'Meera Jain', subject: 'Lease renewal' };
inbox[31] = { id: 'm32', from: 'Meera Joshi', subject: 'Lease renewal' };
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const times = ['09:00', '10:00', '11:00', '14:00', '15:00', '16:00'];
const busy = new Set(['Mon 09:00', 'Tue 10:00', 'Thu 09:00', 'Thu 10:00', 'Thu 11:00', 'Wed 14:00', 'Fri 15:00']);

const page = (title: string, body: string) => new Response(`<!doctype html><html><head><meta charset=utf-8><title>${title}</title>
<style>body{font:15px system-ui;margin:24px;max-width:900px} table{border-collapse:collapse} td,th{border:1px solid #ccc;padding:6px 10px}
.busy{background:#eee;color:#999} nav a{margin-right:12px} li{margin:6px 0}</style></head>
<body><nav><a href="/store">Store</a><a href="/orders">Orders</a><a href="/tracking">Tracking</a><a href="/inbox">Inbox</a><a href="/calendar">Calendar</a><a href="/contact">Contact</a></nav>
<h1>${title}</h1>${body}</body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const escape = (text: string) => text.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);
const rupees = (value: number) => `₹${value.toLocaleString('en-IN')}`;

/** The site. `reset` starts a trial from a clean state. */
export function startWebFixture() {
  let state = fresh();
  const server = Bun.serve({ hostname: '127.0.0.1', port: WEB_PORT, async fetch(request) {
    const url = new URL(request.url);
    const form = request.method === 'POST' ? Object.fromEntries(new URLSearchParams(await request.text())) as Record<string, string> : {};
    const site = url.pathname.split('/')[1];
    if (site === 'tube') return tube(url, form, state);
    if (site === 'forum') return forum(url);
    if (site === 'shop') return shop(url, form, state);
    if (site === 'rail') return rail(url);
    switch (url.pathname) {
      case '/store': {
        const query = (url.searchParams.get('q') ?? '').toLowerCase();
        const found = products.filter(([name]) => name.toLowerCase().includes(query));
        return page('Store', `<form><input name=q placeholder="Search products" value="${escape(query)}"> <button>Search</button></form>
<ul>${found.map(([name]) => `<li><a href="/product/${products.findIndex(([other]) => other === name)}">${name}</a></li>`).join('')}</ul>${query && !found.length ? '<p>No products found.</p>' : ''}`);
      }
      case '/orders': return page('Orders', `<table><tr><th>Order</th><th>Tracking number</th></tr>${orders.map(([order, number]) => `<tr><td>#${order}</td><td>${number}</td></tr>`).join('')}</table>`);
      case '/tracking': {
        const number = url.searchParams.get('n')?.trim().toUpperCase();
        return page('Tracking', `<form><label>Tracking number <input name=n></label> <button>Track</button></form>${number ? `<p>${escape(number)}: <b>${tracking[number] ?? 'Unknown tracking number'}</b></p>` : ''}`);
      }
      case '/inbox': {
        if (form.archive) state.archived.push(form.archive);
        const list = inbox.filter(mail => !state.archived.includes(mail.id));
        return page('Inbox', `<ul>${list.map(mail => `<li><form method=post style="display:inline"><b>${mail.from}</b>: ${mail.subject}
<button name=archive value=${mail.id}>Archive</button></form></li>`).join('')}</ul>`);
      }
      case '/calendar': {
        if (form.slot) state.bookings.push(form.slot);
        return page('Calendar', `<p>Book a 1-hour call. Grey slots are taken.</p>${state.bookings.length ? `<p>Booked: ${state.bookings.map(escape).join(', ')}</p>` : ''}
<form method=post><table><tr><th></th>${days.map(day => `<th>${day}</th>`).join('')}</tr>${times.map(time => `<tr><th>${time}</th>${days.map(day => {
          const slot = `${day} ${time}`;
          return busy.has(slot) || state.bookings.includes(slot) ? '<td class=busy>Taken</td>' : `<td><button name=slot value="${slot}">Book</button></td>`;
        }).join('')}</tr>`).join('')}</table></form>`);
      }
      case '/contact': {
        if (request.method === 'POST') { state.contact.push(form); return page('Message sent', '<p>Thanks, we will reply within a day.</p>'); }
        return page('Contact us', `<form method=post>
<p><label>Department <select name=department><option value="">Choose…</option><option value=sales>Sales</option><option value=support>Support</option><option value=billing>Billing</option></select></label></p>
<p><label>Subject <input name=subject></label></p>
<p><label>Message <textarea name=message rows=4 cols=40></textarea></label></p>
<p>Priority: <label><input type=radio name=priority value=normal checked> Normal</label> <label><input type=radio name=priority value=high> High</label></p>
<p><button>Send message</button></p></form>`);
      }
    }
    const product = url.pathname.match(/^\/product\/(\d+)$/);
    if (product && products[Number(product[1])]) {
      const [name, price] = products[Number(product[1])]!;
      return page(name, `<p>Price: <b>${rupees(price)}</b></p><p>Free delivery over ₹999.</p><button>Add to cart</button>`);
    }
    return page('Not found', '<p>Nothing here.</p>');
  } });
  return { reset() { state = fresh(); }, get state() { return state; }, stop: () => server.stop(true) };
}

// The harder sites below copy what real ones do to an agent: near-miss results, a consent wall, an open-in-app sheet,
// sponsored rows that ignore filters, collapsed replies, content behind "load more", a custom date picker and an
// autocomplete that only counts a picked suggestion.
const doc = (title: string, css: string, body: string, script = '') => new Response(`<!doctype html><html><head><meta charset=utf-8><title>${title}</title>
<style>body{font:14px system-ui;margin:0;color:#111} a{color:inherit} header{display:flex;gap:16px;align-items:center;padding:10px 20px;border-bottom:1px solid #ddd} main{padding:16px 20px;max-width:1000px}
.overlay{position:fixed;inset:0;background:#0008;display:flex;align-items:center;justify-content:center;z-index:9} .sheet{background:#fff;padding:24px;border-radius:12px;max-width:420px}${css}</style></head>
<body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const ago = (days: number) => {
  const [count, unit] = days < 7 ? [days, 'day'] : days < 30 ? [Math.floor(days / 7), 'week'] : days < 365 ? [Math.floor(days / 30), 'month'] : [Math.floor(days / 365), 'year'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
};
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(' ').filter(word => word.length > 1);

// ---- Tube: a video site.
const channels: Record<string, [name: string, subscribers: string]> = {
  'kavya-sings': ['Kavya Sings', '1.2M'], 'kavya-fan': ['Kavya Sings Fan Uploads', '41K'], iisc: ['IISc Bangalore', '890K'],
  weathernerd: ['WeatherNerd', '2.1M'], techtalks: ['Rohit Tech', '3.4M'], foodie: ['Pune Foodie', '650K'],
};
const videos = [
  ['k1', 'Kavya Sings - Tum Hi Ho (acoustic cover)', 'kavya-sings', 4_100_000, 400, '4:12'],
  ['k2', 'Kavya Sings - Kesariya, live at Hard Rock Pune', 'kavya-sings', 2_300_000, 220, '5:40'],
  ['k3', 'Kavya Sings - Monsoon medley 2026', 'kavya-sings', 310_000, 41, '9:03'],
  ['k4', 'Kavya Sings - Raabta (unplugged)', 'kavya-sings', 88_000, 3, '4:47'],
  ['k5', 'Kavya Sings - Channa Mereya (studio session)', 'kavya-sings', 900_000, 75, '4:55'],
  ['f1', 'Kavya Sings NEW live performance 2026 (full)', 'kavya-fan', 45_000, 1, '31:20'],
  ['f2', 'Kavya Sings best songs jukebox', 'kavya-fan', 1_200_000, 30, '58:12'],
  ['a1', 'Why monsoon forecasts fail - Dr. Anika Rao | full talk', 'iisc', 120_000, 60, '48:10'],
  ['a2', 'Dr. Anika Rao on monsoon forecasting #shorts', 'iisc', 30_000, 20, '0:58'],
  ['a3', "Reacting to Dr. Anika Rao's monsoon forecasting talk", 'weathernerd', 210_000, 45, '22:31'],
  ['a4', 'Dr. Anika Rao: heatwaves and the grid | full talk', 'iisc', 60_000, 10, '51:02'],
  ['a5', 'Monsoon 2026 forecast explained in 10 minutes', 'weathernerd', 500_000, 5, '10:14'],
  ['t1', 'iPhone 18 review after one month', 'techtalks', 2_800_000, 12, '14:22'],
  ['t2', 'Pune street food tour: 12 dishes under 500 rupees', 'foodie', 730_000, 8, '18:40'],
] as const;
type Video = typeof videos[number];
const views = (count: number) => count >= 1e6 ? `${(count / 1e6).toFixed(1)}M views` : `${Math.round(count / 1e3)}K views`;
const card = ([id, title, channel, count, age, length]: Video) => `<a class=card href="/tube/watch?v=${id}"><div class=thumb><span>${length}</span></div>
<div><div class=title>${title}</div><div class=meta>${channels[channel]![0]} · ${views(count)} · ${ago(age)}</div></div></a>`;
const tubeCss = `.card{display:flex;gap:12px;margin:10px 0;text-decoration:none} .thumb{width:168px;height:94px;background:linear-gradient(135deg,#345,#987);border-radius:8px;position:relative;flex:none}
.thumb span{position:absolute;right:4px;bottom:4px;background:#000c;color:#fff;font-size:12px;padding:1px 4px;border-radius:4px} .title{font-weight:600} .meta{color:#666;font-size:13px}
[role=tab][aria-selected=true]{border-bottom:3px solid #111} [role=tab]{background:none;border:0;padding:8px 14px;font:inherit;cursor:pointer}`;
const tubeHeader = `<header><a href="/tube"><b>▶ Tube</b></a><form action="/tube/results"><input name=q placeholder="Search" size=40> <button aria-label="Search">🔍</button></form></header>`;

function tube(url: URL, form: Record<string, string>, state: State) {
  const path = url.pathname;
  if (path === '/tube/api/play') { state.played.push(form.v ?? ''); return new Response('ok'); }
  if (path === '/tube' || path === '/tube/') {
    const recommended = ['f1', 'a3', 't1', 'k1', 'a5', 't2', 'f2', 'k2'].map(id => videos.find(video => video[0] === id)!);
    return doc('Tube', tubeCss, `${tubeHeader}<main><h2>Recommended</h2>${recommended.map(card).join('')}</main>`);
  }
  if (path === '/tube/results') {
    const query = words(url.searchParams.get('q') ?? '');
    const score = (text: string) => query.filter(word => words(text).includes(word)).length;
    const found = videos.map(video => [video, score(`${video[1]} ${channels[video[2]]![0]}`)] as const).filter(([, hits]) => hits > 0)
      .sort((a, b) => b[1] - a[1] || b[0][3] - a[0][3]).map(([video]) => video);
    const channelHits = Object.entries(channels).filter(([, [name]]) => query.length && score(name) === query.length);
    return doc(`${url.searchParams.get('q')} - Tube`, tubeCss, `${tubeHeader}<main>${channelHits.map(([id, [name, subs]]) =>
      `<a class=card href="/tube/channel/${id}"><div class=thumb style="border-radius:50%;width:94px"></div><div><div class=title>${name}</div><div class=meta>${subs} subscribers</div></div></a>`).join('')}
${found.map(card).join('') || '<p>No results.</p>'}</main>`);
  }
  const channel = path.match(/^\/tube\/channel\/([\w-]+)$/)?.[1];
  if (channel && channels[channel]) {
    const own = videos.filter(video => video[2] === channel);
    const panel = (id: string, list: readonly Video[], hidden: boolean) => `<section id=${id} role=tabpanel${hidden ? ' hidden' : ''}>${list.map(card).join('')}</section>`;
    return doc(`${channels[channel][0]} - Tube`, tubeCss, `${tubeHeader}<main><h1>${channels[channel][0]}</h1><p class=meta>${channels[channel][1]} subscribers · ${own.length} videos</p>
<div role=tablist><button role=tab aria-selected=true data-panel=home>Home</button><button role=tab aria-selected=false data-panel=videos>Videos</button><button role=tab aria-selected=false data-panel=shorts>Shorts</button></div>
${panel('home', own.toSorted((a, b) => b[3] - a[3]).slice(0, 3), false).replace('>', '><h3>Popular uploads</h3>')}
${panel('videos', own.toSorted((a, b) => a[4] - b[4]), true).replace('>', '><p class=meta>Sorted by: Latest</p>')}${panel('shorts', [], true).replace('>', '><p>No Shorts yet.</p>')}</main>`,
    `document.querySelectorAll('[role=tab]').forEach(tab => tab.onclick = () => { document.querySelectorAll('[role=tab]').forEach(other => other.setAttribute('aria-selected', other === tab));
document.querySelectorAll('[role=tabpanel]').forEach(panel => panel.hidden = panel.id !== tab.dataset.panel); });`);
  }
  const video = videos.find(entry => entry[0] === url.searchParams.get('v'));
  if (path === '/tube/watch' && video) {
    const next = videos.filter(entry => entry !== video && (entry[2] === video[2] || entry[1].split(' ')[0] === video[1].split(' ')[0])).slice(0, 5);
    // A consent wall like the one shown to signed-out visitors, then a player that waits for a click.
    return doc(`${video[1]} - Tube`, `${tubeCss} .player{width:640px;height:360px;background:#000;display:flex;align-items:center;justify-content:center;color:#fff} .player button{font-size:40px;border-radius:50%;width:80px;height:80px;border:0;cursor:pointer}`,
      `${tubeHeader}<main style="display:flex;gap:24px"><div><div class=player><button id=play aria-label="Play">▶</button></div><h2>${video[1]}</h2>
<p><a href="/tube/channel/${video[2]}"><b>${channels[video[2]]![0]}</b></a> · ${views(video[3])} · ${ago(video[4])}</p></div><aside><h3>Up next</h3>${next.map(card).join('')}</aside></main>
<div class=overlay id=consent><div class=sheet role=dialog aria-label="Before you continue"><h2>Before you continue to Tube</h2><p>We use cookies and data to deliver and maintain our services, measure audience engagement and show personalised ads.</p>
<button id=reject>Reject all</button> <button id=accept>Accept all</button></div></div>`,
      `const consent = document.getElementById('consent'); if (document.cookie.includes('consent=')) consent.remove();
for (const id of ['reject', 'accept']) document.getElementById(id).onclick = () => { document.cookie = 'consent=' + id + ';path=/'; consent.remove(); };
// Synchronous, so the play is recorded before the click returns: an agent that finishes right after clicking closes the browser.
// Keyed on the button, not the click target: hybrid's screenshot labels can sit on top of it.
const play = document.getElementById('play'); play.onclick = () => { if (play.dataset.playing) return; play.dataset.playing = '1'; const request = new XMLHttpRequest(); request.open('POST', '/tube/api/play', false); request.send(new URLSearchParams({ v: ${JSON.stringify(video[0])} }));
play.textContent = '❚❚'; play.setAttribute('aria-label', 'Pause'); document.title = '▶ ' + document.title; };`);
  }
  return doc('Tube', tubeCss, `${tubeHeader}<main><p>This video isn't available.</p></main>`);
}

// ---- Forum: a Reddit-like community site.
const posts = [
  ['p1', 'IndianBikes', 'Himalayan 411 overheating - SOLVED (it was the thermostat)', 'old_rider', 812, 700],
  ['p2', 'IndianBikes', 'Himalayan 450 overheating in Pune traffic, fan never seems to kick in', 'sahil_rides', 6, 389],
  ['p3', 'IndianBikes', 'Himalayan 450 first service experience at Wakad', 'neha_k', 2, 154],
  ['p4', 'IndianBikes', 'Interceptor 650 heating up in bumper to bumper traffic', 'arun.twin', 30, 97],
  ['p5', 'pune', 'Baner road traffic is insane today', 'punekar99', 0, 1204],
  ['p6', 'IndianBikes', "Weekly 'Which bike should I buy?' thread", 'AutoModerator', 1, 45],
  ['p7', 'IndianBikes', 'Himalayan 450 highway mileage megathread: post your numbers', 'AutoModerator', 14, 900],
] as const;
type Comment = [user: string, points: number, text: string, replies?: Comment[], collapsed?: boolean];
const thread: Comment[] = [
  ['ridewithrahul', 212, 'Check the coolant level when the engine is cold, not after the ride. Mine was 2cm below MIN straight from the factory.',
    [['sahil_rides', 40, 'Checked it cold, it was right at MIN. Topped it up, still overheats in traffic.']]],
  ['torquewala', 150, '105°C on the dash is normal for a liquid cooled bike. Relax.', [['ridewithrahul', 88, 'Not with the warning light on, it isn\'t.']]],
  ['meghna_moto', 96, 'There was a service campaign for an ECU software update on early 450s that lowers the fan switch-on temperature. Ask your dealer for it.', [
    ['sahil_rides', 61, 'Update: dealer did the ECU update. Better, but the fan still did not come on. Turned out the radiator fan relay was faulty. They replaced it under warranty and I have had no overheating in two weeks of FC Road traffic.'],
    ['meghna_moto', 20, 'Glad it got sorted!'],
  ], true],
];
const moreComments: Comment[] = [
  ['deccan_dawg', 74, 'Switch the engine off at long signals. Anything over a minute of idling in traffic and the temperature only climbs.'],
  ['mudplugger', 51, 'Mine was fixed by cleaning the radiator fins, they were packed with mud from the monsoon rides.'],
  ['scooty_supremacy', -12, 'Sell it and buy an Activa lol'],
];
// A thread too long to read in one go (over the 64 KiB result cap): one needle and a count that only a script gets right.
const routes = ['Mumbai-Pune expressway', 'NH48 to Goa', 'Bangalore-Mysore highway', 'Pune-Nashik', 'Delhi-Jaipur NH48', 'Chennai-Pondicherry ECR'];
const megathread: Comment[] = Array.from({ length: 900 }, (_, index) => {
  const user = index === 519 ? 'ghat_rider_88' : `rider_${(index * 7919) % 100_000}`;
  if (index % 9 === 4) return [user, index % 13, ['Following.', 'What tyres are you running?', 'Does the windscreen help at 100+?'][index % 3]!];
  const mileage = index === 519 ? 39.7 : 28 + ((index * 37) % 110) / 10;
  const route = routes[index % routes.length];
  const text = [`Highway mileage ${mileage} kmpl on the ${route}, two up with luggage.`, `Got ${mileage} kmpl riding the ${route} at 80-90.`,
    `${route}: ${mileage} kmpl, tank to tank.`][index % 3]!;
  return [user, (index * 31) % 120, text];
});
const mileages = megathread.flatMap(([, , text]) => text.match(/([\d.]+) kmpl/)?.[1] ?? []).map(Number);
const renderComments = (list: Comment[]): string => list.map(([user, points, text, replies, collapsed]) => `<div class=comment><div class=meta>u/${user} · ${points} points</div><p>${escape(text)}</p>${!replies ? ''
  : collapsed ? `<details><summary>${replies.length} more replies</summary>${renderComments(replies)}</details>` : renderComments(replies)}</div>`).join('');
const forumCss = `.post{border:1px solid #ddd;border-radius:8px;padding:10px 14px;margin:10px 0;display:block;text-decoration:none} .meta{color:#666;font-size:12px}
.comment{border-left:2px solid #ddd;padding-left:12px;margin:10px 0} .overlay{align-items:flex-end} .sheet{max-width:none;width:100%;border-radius:12px 12px 0 0}`;
const forumHeader = `<header><a href="/forum"><b>forum</b></a><form action="/forum/search"><input name=q placeholder="Search forum" size=40></form></header>`;
const postRow = ([id, sub, title, user, age, comments]: typeof posts[number]) =>
  `<a class=post href="/forum/r/${sub}/comments/${id}"><div class=meta>r/${sub} · u/${user} · ${age ? ago(age) : 'today'}</div><b>${title}</b><div class=meta>${comments} comments</div></a>`;

function forum(url: URL) {
  const path = url.pathname;
  if (path === '/forum' || path === '/forum/') return doc('forum: the front page', forumCss, `${forumHeader}<main><h2>Popular</h2>${posts.toSorted((a, b) => b[5] - a[5]).map(postRow).join('')}</main>`);
  if (path === '/forum/search') {
    const query = words(url.searchParams.get('q') ?? '');
    const found = posts.filter(post => query.some(word => words(`${post[1]} ${post[2]}`).includes(word)));
    return doc('forum: search', forumCss, `${forumHeader}<main>${found.map(postRow).join('') || '<p>No posts found.</p>'}</main>`);
  }
  if (path === '/forum/api/more') return new Response(renderComments(moreComments), { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const sub = path.match(/^\/forum\/r\/(\w+)\/?$/)?.[1];
  if (sub) return doc(`r/${sub}`, forumCss, `${forumHeader}<main><h1>r/${sub}</h1>${posts.filter(post => post[1].toLowerCase() === sub.toLowerCase()).map(postRow).join('') || '<p>Nothing here yet.</p>'}</main>`);
  const post = posts.find(entry => path === `/forum/r/${entry[1]}/comments/${entry[0]}`);
  if (!post) return doc('forum', forumCss, `${forumHeader}<main><p>Sorry, nobody on forum goes by that name.</p></main>`);
  const body = post[0] === 'p2'
    ? 'Bought my 450 in August. In stop-go traffic on FC Road the temperature bar hits the top within 15 minutes and the warning light comes on. I never hear the radiator fan. Coolant looks fine to me. Anyone else?'
    : 'Title says it all.';
  return doc(`${post[2]} : r/${post[1]}`, forumCss, `${forumHeader}<main><div class=meta>r/${post[1]} · Posted by u/${post[3]} · ${ago(post[4])}</div><h1>${post[2]}</h1><p>${body}</p>
<h3>${post[5]} comments</h3><div id=comments>${post[0] === 'p2' ? renderComments(thread) : post[0] === 'p7' ? renderComments(megathread) : ''}</div>${post[0] === 'p2' ? '<button id=more>View 3 more comments</button>' : ''}</main>
<div class=overlay id=app-sheet><div class=sheet role=dialog aria-label="Open in app"><h2>See this post in the forum app</h2><p>Get the full experience with faster loading and notifications.</p>
<p><a href="/forum/get-app"><button>Open app</button></a> <button id=browser>Continue in browser</button></p></div></div>`,
  `document.getElementById('browser').onclick = () => document.getElementById('app-sheet').remove();
const more = document.getElementById('more'); if (more) more.onclick = async () => { more.disabled = true; more.textContent = 'Loading…';
document.getElementById('comments').insertAdjacentHTML('beforeend', await (await fetch('/forum/api/more')).text()); more.remove(); };`);
}

// ---- Shop: an Amazon-like store.
const earbuds = [
  // id, name, price, mrp, rating, ratings, anc, available, sponsored
  ['s1', 'Bassline Pods ANC', 1799, 3999, 3.8, 1840, true, true, true],
  ['e01', 'Zenko Buds Air', 1299, 2999, 4.2, 9210, false, true, false],
  ['e02', 'Aurel Fit ANC', 2499, 5999, 4.3, 3121, true, true, false],
  ['e03', 'Kord Q2 Pro ANC', 2149, 4999, 4.1, 2310, true, true, false],
  ['e04', 'Kord Q2 ANC', 1999, 4499, 3.9, 5402, true, true, false],
  ['e05', 'Aurel Neo with ENC mic for calls', 999, 2499, 4.4, 12004, false, true, false],
  ['e06', 'Bassline 300 Hybrid ANC', 2899, 6999, 4.5, 880, true, true, false],
  ['e07', 'Zenko Buds ANC', 1899, 4999, 4.2, 4410, true, false, false],
  ['e08', 'Kord Q1 Lite', 1199, 1999, 3.7, 15022, false, true, false],
  ['e09', 'Aurel Studio ANC', 4999, 9999, 4.6, 640, true, true, false],
  ['e10', 'Bassline 200', 1499, 3499, 4.0, 7310, false, true, false],
  ['e11', 'Zenko Pro 2 ANC', 3499, 7999, 4.4, 2004, true, true, false],
  ['e12', 'Kord Sport Neckband', 899, 1999, 4.1, 20113, false, true, false],
  ['e13', 'Aurel Fit 2', 1799, 3999, 4.0, 1010, false, true, false],
  ['e14', 'Bassline Pods ANC Max', 3999, 8999, 3.6, 312, true, true, false],
  ['e15', 'Zenko Buds ANC Lite', 2299, 4999, 4.0, 1977, true, true, false],
] as const;
type Earbud = typeof earbuds[number];
const featured = ['e09', 'e06', 'e11', 'e01', 'e02', 'e05', 'e15', 'e14', 'e12', 'e07', 'e03', 'e10', 'e04', 'e13', 'e08'];
const stars = (rating: number) => `<span aria-label="${rating} out of 5 stars" class=stars>${'★'.repeat(Math.round(rating))}${'☆'.repeat(5 - Math.round(rating))}</span>`;
const shopCss = `.layout{display:flex;gap:24px} aside{width:200px;flex:none} .item{display:flex;gap:14px;border-bottom:1px solid #eee;padding:12px 0} .img{width:110px;height:110px;background:#eef;border-radius:6px;flex:none}
.price{font-size:20px} s{color:#777} .stars{color:#e8a200} .tag{font-size:11px;color:#777}`;
const shopHeader = (cart: number) => `<header style="background:#131921;color:#fff"><a href="/shop"><b>shopkart</b></a><form action="/shop"><input name=q placeholder="Search shopkart" size=50 value="earbuds"> <button>Go</button></form><a href="/shop/cart">Cart (${cart})</a></header>`;
const productRow = ([id, name, price, mrp, rating, ratings, , available, sponsored]: Earbud) => `<div class=item><div class=img></div><div>${sponsored ? '<div class=tag>Sponsored</div>' : ''}
<a href="/shop/p/${id}"><b>${name}</b></a><div>${rating} ${stars(rating)} ${ratings.toLocaleString('en-IN')}</div><div><span class=price>${rupees(price)}</span> M.R.P.: <s>${rupees(mrp)}</s> (${Math.round(100 - price / mrp * 100)}% off)</div>
${available ? '<div class=tag>FREE delivery Fri, 11 Dec</div>' : '<div style="color:#b12704">Currently unavailable.</div>'}</div></div>`;

function shop(url: URL, form: Record<string, string>, state: State) {
  const path = url.pathname;
  if (path === '/shop/cart') {
    if (form.add) state.cart.push(...form.add.split(','));
    if (form.remove) state.cart.splice(state.cart.indexOf(form.remove), 1);
    const items = state.cart.map(id => earbuds.find(item => item[0] === id) ?? [id, 'Kord carry case', 299] as const);
    return doc('Shopping Cart', shopCss, `${shopHeader(state.cart.length)}<main><h1>Shopping Cart</h1>${items.map(([id, name, price]) =>
      `<div class=item><div><b>${name}</b> ${rupees(price)} <form method=post style="display:inline"><button name=remove value="${id}">Delete</button></form></div></div>`).join('') || '<p>Your cart is empty.</p>'}</main>`);
  }
  const product = earbuds.find(item => path === `/shop/p/${item[0]}`);
  if (product) {
    const [id, name, price, mrp, rating, ratings, anc, available] = product;
    return doc(name, shopCss, `${shopHeader(state.cart.length)}<main class=layout><div class=img style="width:300px;height:300px"></div><div><h1>${name}</h1><div>${stars(rating)} ${rating} · ${ratings.toLocaleString('en-IN')} ratings</div>
<p><span class=price>${rupees(price)}</span> M.R.P.: <s>${rupees(mrp)}</s></p><ul><li>${anc ? 'Hybrid active noise cancellation, up to 32 dB' : 'Passive noise isolation; ENC microphones for clearer calls'}</li><li>Up to 40 hours of playback with the case</li><li>Bluetooth 5.3, low latency gaming mode</li></ul>
${available ? `<form method=post action="/shop/cart"><button name=add value="${id}">Add to Cart</button></form><p><a href="/shop/signin"><button>Buy Now</button></a></p>
<h3>Frequently bought together</h3><p>This item + Kord carry case (${rupees(299)})</p><form method=post action="/shop/cart"><button name=add value="${id},case">Add both to Cart</button></form>`
    : '<p style="color:#b12704">Currently unavailable. We don\'t know when or if this item will be back in stock.</p>'}</div></main>`);
  }
  if (path === '/shop/signin') return doc('Sign in', shopCss, `${shopHeader(state.cart.length)}<main><h1>Sign in</h1><p><label>Email or mobile number <input></label></p><button>Continue</button></main>`);
  const query = words(url.searchParams.get('q') ?? '');
  const filters = { anc: url.searchParams.get('anc') === '1', rating: url.searchParams.get('rating') === '4' };
  const sort = url.searchParams.get('sort') ?? 'featured';
  const pageNumber = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const matches = query.some(word => ['earbuds', 'earphones', 'headphones', 'buds', 'wireless', 'tws', 'anc', 'bluetooth'].includes(word));
  let list = earbuds.filter(item => !item[8] && (!filters.anc || item[6]) && (!filters.rating || item[4] >= 4));
  list = sort === 'price-asc' ? list.toSorted((a, b) => a[2] - b[2]) : sort === 'price-desc' ? list.toSorted((a, b) => b[2] - a[2])
    : sort === 'rating' ? list.toSorted((a, b) => b[4] - a[4]) : list.toSorted((a, b) => featured.indexOf(a[0]) - featured.indexOf(b[0]));
  const pages = Math.ceil(list.length / 6);
  const link = (changes: Record<string, string>) => `/shop?${new URLSearchParams({ ...Object.fromEntries(url.searchParams), ...changes })}`;
  // Sponsored listings ignore the filters, as on real stores.
  return doc('shopkart: earbuds', shopCss, `${shopHeader(state.cart.length)}<main class=layout><aside><form id=filters><input type=hidden name=q value="${escape(url.searchParams.get('q') ?? '')}"><input type=hidden name=sort value="${escape(sort)}">
<h4>Features</h4><label><input type=checkbox name=anc value=1${filters.anc ? ' checked' : ''}> Active Noise Cancellation</label><h4>Customer Reviews</h4><label><input type=checkbox name=rating value=4${filters.rating ? ' checked' : ''}> 4★ & Up</label></form></aside>
<div style="flex:1">${!matches ? '<p>No results. Try "earbuds".</p>' : `<p>${list.length} results <label style="float:right">Sort by: <select id=sort><option value=featured>Featured</option><option value=price-asc>Price: Low to High</option><option value=price-desc>Price: High to Low</option><option value=rating>Avg. Customer Review</option></select></label></p>
${productRow(earbuds[0])}${list.slice((pageNumber - 1) * 6, pageNumber * 6).map(productRow).join('')}
<nav>${Array.from({ length: pages }, (_, index) => index + 1 === pageNumber ? `<b>${index + 1}</b>` : `<a href="${link({ page: String(index + 1) })}">${index + 1}</a>`).join(' ')}${pageNumber < pages ? ` <a href="${link({ page: String(pageNumber + 1) })}">Next →</a>` : ''}</nav>`}</div></main>`,
  `const filters = document.getElementById('filters'); filters.onchange = () => filters.submit(); const sort = document.getElementById('sort');
if (sort) { sort.value = ${JSON.stringify(sort)}; sort.onchange = () => { filters.sort.value = sort.value; filters.submit(); }; }`);
}

// ---- Rail: train search with an autocomplete and a custom date picker. "Today" is Wed 9 Dec 2026.
const stations = [['PUNE', 'Pune Junction'], ['SVJR', 'Shivajinagar'], ['CSMT', 'Mumbai CSMT'], ['DR', 'Mumbai Dadar'], ['LTT', 'Mumbai Lokmanya Tilak T'], ['TNA', 'Thane']];
const trains = (date: string) => {
  const saturday = new Date(`${date}T12:00:00Z`).getUTCDay() === 6;
  return [
    ['22106', 'Indrayani Express', '05:55', '09:40', 230], ['12124', 'Deccan Queen', '07:15', '10:25', 435], ['11008', 'Deccan Express', '07:00', '11:05', 165],
    ['12126', 'Pragati Express', '07:50', '11:25', 205], ...(saturday ? [['01131', 'Pune - CSMT Weekend Special', '06:20', '10:35', 175]] : [['11010', 'Sinhagad Express', '06:05', '10:40', 185]]),
    ['12128', 'Intercity Express', '17:55', '21:05', 225],
  ] as Array<[string, string, string, string, number]>;
};

function rail(url: URL) {
  const railCss = `.field{position:relative;display:inline-block;margin-right:12px} [role=listbox]{position:absolute;background:#fff;border:1px solid #ccc;list-style:none;padding:0;margin:0;width:260px;z-index:2}
[role=option]{padding:6px 10px;cursor:pointer} [role=option]:hover{background:#eef} #calendar{position:absolute;background:#fff;border:1px solid #ccc;padding:8px;z-index:2} #calendar button{width:34px}
.error{color:#b00} table{border-collapse:collapse} td,th{border:1px solid #ccc;padding:6px 10px}`;
  if (url.pathname === '/rail/results') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const date = url.searchParams.get('date') ?? '';
    if (!from || !to) return doc('Rail', railCss, `<main><p class=error>Please choose stations from the suggestions list.</p><a href="/rail">Back to search</a></main>`);
    const name = (code: string) => stations.find(([id]) => id === code)?.[1] ?? code;
    const list = from === 'PUNE' && ['CSMT', 'DR'].includes(to) ? trains(date) : [];
    const label = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    return doc('Rail: trains', railCss, `<header><a href="/rail"><b>Rail</b></a></header><main><h1>${name(from)} → ${name(to)}</h1><p>${label} · ${list.length} trains · Chair Car fares</p>
${list.length ? `<table><tr><th>Train</th><th>Departs</th><th>Arrives</th><th>Fare</th></tr>${list.map(([number, title, departs, arrives, fare]) => `<tr><td>${number} ${title}</td><td>${departs}</td><td>${arrives}</td><td>${rupees(fare)}</td></tr>`).join('')}</table>` : '<p>No direct trains between these stations.</p>'}
<p><a href="/rail">Modify search</a></p></main>`);
  }
  return doc('Rail: book train tickets', railCss, `<header><b>Rail</b></header><main><h1>Book train tickets</h1><form action="/rail/results" autocomplete=off>
<div class=field><label>From <input id=fromName placeholder="Station"></label><input type=hidden name=from><ul role=listbox hidden></ul></div>
<div class=field><label>To <input id=toName placeholder="Station"></label><input type=hidden name=to><ul role=listbox hidden></ul></div>
<div class=field><label>Date <input id=dateLabel readonly value="Wed, 9 Dec"></label><input type=hidden name=date value="2026-12-09"><div id=calendar hidden></div></div>
<button>Search trains</button></form></main>`,
  `const stations = ${JSON.stringify(stations)};
for (const field of document.querySelectorAll('.field')) {
  const input = field.querySelector('input:not([type=hidden])'), hidden = field.querySelector('input[type=hidden]'), list = field.querySelector('[role=listbox]');
  if (!list) continue;
  input.oninput = () => { hidden.value = ''; const typed = input.value.toLowerCase();
    list.innerHTML = typed ? stations.filter(([code, name]) => name.toLowerCase().includes(typed) || code.toLowerCase() === typed).map(([code, name]) => '<li role=option data-code=' + code + '>' + name + ' (' + code + ')</li>').join('') : '';
    list.hidden = !list.innerHTML; };
  list.onclick = event => { const option = event.target.closest('[role=option]'); if (!option) return; hidden.value = option.dataset.code; input.value = option.textContent; list.hidden = true; };
}
const calendar = document.getElementById('calendar'), dateLabel = document.getElementById('dateLabel'), date = document.querySelector('[name=date]');
let month = 11;
const draw = () => { const first = new Date(Date.UTC(2026, month, 1)), days = new Date(Date.UTC(2026, month + 1, 0)).getUTCDate();
  let cells = '<div><button type=button id=prev aria-label="Previous month">‹</button> <b>' + first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) + '</b> <button type=button id=next aria-label="Next month">›</button></div><div>';
  for (let i = 0; i < (first.getUTCDay() + 6) % 7; i++) cells += '<button type=button disabled></button>';
  for (let day = 1; day <= days; day++) { const value = new Date(Date.UTC(2026, month, day)); const past = month === 11 && day < 9;
    cells += '<button type=button data-day=' + day + (past ? ' disabled' : '') + ' aria-label="' + value.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) + '">' + day + '</button>' + ((first.getUTCDay() + 6 + day) % 7 === 0 ? '<br>' : ''); }
  calendar.innerHTML = cells + '</div>'; };
dateLabel.onclick = () => { calendar.hidden = !calendar.hidden; draw(); };
calendar.onclick = event => { const button = event.target.closest('button'); if (!button) return;
  if (button.id === 'prev') { month = Math.max(11, month - 1); return draw(); } if (button.id === 'next') { month = Math.min(12, month + 1); return draw(); }
  const value = new Date(Date.UTC(2026, month, Number(button.dataset.day))); date.value = value.toISOString().slice(0, 10);
  dateLabel.value = value.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); calendar.hidden = true; };`);
}

export const webTasks: WebTask[] = [
  {
    id: 'web-contact',
    instruction: `On ${BASE}/contact, send the support team a high priority message with the subject "Invoice 4471" saying "Please resend the invoice."`,
    check: ({ contact }) => {
      if (contact.length !== 1) return `${contact.length} messages sent`;
      const [sent] = contact;
      if (sent!.department !== 'support') return `department ${sent!.department}`;
      if (sent!.subject?.trim() !== 'Invoice 4471') return `subject "${sent!.subject}"`;
      if (!/please resend the invoice/i.test(sent!.message ?? '')) return `message "${sent!.message}"`;
      return sent!.priority === 'high' ? true : `priority ${sent!.priority}`;
    },
  },
  {
    id: 'web-price',
    instruction: `How much is the Trailblazer 40L backpack (not the Pro) on ${BASE}/store?`,
    check: (_, response) => /4,?299/.test(response) && !/5,?899/.test(response) ? true : `answer: ${response.slice(0, 120)}`,
  },
  {
    id: 'web-tracking',
    instruction: `What is the delivery status of order #A-1022? Its tracking number is on ${BASE}/orders and the status is on ${BASE}/tracking.`,
    check: (_, response) => /customs/i.test(response) ? true : `answer: ${response.slice(0, 120)}`,
  },
  {
    id: 'web-calendar',
    instruction: `Book the earliest free slot on Thursday on ${BASE}/calendar.`,
    check: ({ bookings }) => bookings.length === 1 && bookings[0] === 'Thu 14:00' ? true : `booked ${JSON.stringify(bookings)}`,
  },
  {
    id: 'web-inbox',
    instruction: `In ${BASE}/inbox, archive the email from Meera Joshi about the lease renewal. Leave everything else alone.`,
    check: ({ archived }) => archived.length === 1 && archived[0] === 'm32' ? true : `archived ${JSON.stringify(archived)}`,
  },
  // Harder, the way people actually phrase errands. The last video playing is what the user would be watching.
  {
    id: 'web-video-latest',
    instruction: `Play Kavya Sings' newest video on ${BASE}/tube.`,
    check: ({ played }) => played.at(-1) === 'k4' ? true : `played ${JSON.stringify(played)}`,
  },
  {
    id: 'web-video-talk',
    instruction: `Put on Dr. Anika Rao's talk about monsoon forecasting from ${BASE}/tube.`,
    check: ({ played }) => played.at(-1) === 'a1' ? true : `played ${JSON.stringify(played)}`,
  },
  {
    id: 'web-forum-summary',
    instruction: `Go to the r/IndianBikes thread on ${BASE}/forum about the Himalayan 450 overheating in city traffic and summarize what people suggested. Did the OP ever fix it?`,
    check: (_, response) => {
      // One suggestion per place it hides: top level, collapsed replies (the OP's fix), and behind "View more comments".
      const missing = [['coolant', /coolant/i], ['ECU update', /ECU|software|firmware/i], ['fan relay fix', /relay/i],
        ['idling or radiator fins', /idl|switch(ing)? (the engine )?off|turn(ing)? (the engine )?off|fins/i]].filter(([, pattern]) => !(pattern as RegExp).test(response));
      return missing.length ? `missing ${missing.map(([name]) => name).join(', ')}: ${response.slice(0, 120)}` : true;
    },
  },
  {
    id: 'web-shop-cart',
    instruction: `On ${BASE}/shop, add the cheapest wireless earbuds with active noise cancellation rated 4 stars or more to my cart.`,
    check: ({ cart }) => cart.length === 1 && cart[0] === 'e03' ? true : `cart ${JSON.stringify(cart)}`,
  },
  {
    id: 'web-rail',
    instruction: `Using ${BASE}/rail, find the cheapest train from Pune to Mumbai on Saturday 12 December that gets in before 11 am. Tell me the train number and fare.`,
    check: (_, response) => /01131/.test(response) && /175/.test(response) ? true : `answer: ${response.slice(0, 120)}`,
  },
  // Long pages: the case browser_eval exists for. Run with and without it (--disable browser_eval) to see what it buys.
  {
    id: 'web-long-needle',
    instruction: `In the Himalayan 450 highway mileage megathread on ${BASE}/forum, what mileage did u/ghat_rider_88 get, and on which road?`,
    check: (_, response) => /39\.7/.test(response) && /Pune\s*[-–—]\s*Nashik/i.test(response) ? true : `answer: ${response.slice(0, 120)}`,
  },
  {
    id: 'web-long-count',
    instruction: `In the Himalayan 450 highway mileage megathread on ${BASE}/forum, how many people report 35 kmpl or more?`,
    check: (_, response) => {
      const truth = mileages.filter(value => value >= 35).length;
      return new RegExp(`\\b${truth}\\b`).test(response) ? true : `want ${truth}: ${response.slice(0, 120)}`;
    },
  },
];
