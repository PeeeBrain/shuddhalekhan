// cu-bench web suite: everyday web chores on a local site (127.0.0.1 only, nothing leaves the machine), graded from
// what the site recorded or from the agent's answer. Each trial gets a fresh site state and a fresh browser profile.
export const WEB_PORT = 47811;
const BASE = `http://127.0.0.1:${WEB_PORT}`;

type State = { contact: Array<Record<string, string>>; bookings: string[]; archived: string[] };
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
  let state: State = { contact: [], bookings: [], archived: [] };
  const server = Bun.serve({ hostname: '127.0.0.1', port: WEB_PORT, async fetch(request) {
    const url = new URL(request.url);
    const form = request.method === 'POST' ? Object.fromEntries(new URLSearchParams(await request.text())) as Record<string, string> : {};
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
  return { reset() { state = { contact: [], bookings: [], archived: [] }; }, get state() { return state; }, stop: () => server.stop(true) };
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
];
