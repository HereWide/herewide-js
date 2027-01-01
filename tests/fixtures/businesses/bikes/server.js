import express from 'express';
import session from 'express-session';
import { randomUUID } from 'node:crypto';

// Loch Bikes: hire a bike by the day. Customers sign in with an email address and a password.
const customers = [
  { id: 41, email: 'ada@example.test', password: 'ada-pass', name: 'Ada', closed: false },
  { id: 42, email: 'bo@example.test', password: 'bo-pass', name: 'Bo', closed: false },
];
const hires = [{ ref: 'H-1001', customer: 41, bike: 'City bike', day: '2027-02-01', state: 'booked' }, { ref: 'H-2001', customer: 42, bike: 'Tandem', day: '2027-02-02', state: 'booked' }];
const prices = { city: 2500, tandem: 6000 };

const app = express();
app.use(express.static('public'));
app.use(session({
  secret: process.env.SESSION_SECRET ?? randomUUID(),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax' },
}));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

const requireLogin = (req, res, next) => {
  if (!req.session.userId) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  next();
};
const me = (req) => customers.find((c) => c.id === req.session.userId);

app.get('/', (req, res) => res.send(`<h1>Loch Bikes</h1><p>${me(req) ? `Hello ${me(req).name}` : 'Hello'}</p>`));
app.get('/login', (req, res) => res.send(`<form method="post" action="/login?next=${encodeURIComponent(req.query.next ?? '/')}"><input name="email"><input name="password" type="password"><button>Sign in</button></form>`));
app.post('/login', (req, res) => {
  const c = customers.find((x) => x.email === req.body.email && x.password === req.body.password && !x.closed);
  if (!c) return res.status(401).send('Wrong email or password');
  req.session.regenerate(() => {
    req.session.userId = c.id;
    const next = String(req.query.next ?? '/');
    res.redirect(303, next.startsWith('/') && !next.startsWith('//') ? next : '/');
  });
});
app.post('/logout', (req, res) => req.session.destroy(() => res.redirect(303, '/')));
app.get('/account/hires', requireLogin, (req, res) => res.send(`<h1>${me(req).name}'s hires</h1><ul>${hires.filter((h) => h.customer === req.session.userId).map((h) => `<li>${h.ref} ${h.bike} ${h.day} ${h.state}</li>`).join('')}</ul>`));
app.get('/account/security', requireLogin, (req, res) => res.send(`<h1>Password of ${me(req).email}</h1>`));
app.post('/account/email', requireLogin, (req, res) => { me(req).email = String(req.body.email); res.redirect(303, '/account/hires'); });
app.post('/hires/:ref/cancel', requireLogin, (req, res) => {
  const h = hires.find((x) => x.ref === req.params.ref && x.customer === req.session.userId);
  if (!h) return res.status(404).send('No such hire');
  h.state = 'cancelled';
  res.redirect(303, '/account/hires');
});
app.post('/checkout', requireLogin, (req, res) => {
  const price = prices[req.body.bike];
  if (!price) return res.status(422).send('Choose a bike');
  const ref = `H-${3000 + hires.length}`;
  hires.push({ ref, customer: req.session.userId, bike: req.body.bike, day: req.body.day, state: 'booked' });
  res.redirect(303, `/thanks/${ref}`);
});
app.get('/thanks/:ref', requireLogin, (req, res) => res.send(`<h1>Booked: ${req.params.ref}</h1>`));
app.get('/admin/customers', requireLogin, (req, res) => res.status(403).send('Staff only'));

app.listen(process.env.PORT ?? 3000, () => console.log('ready'));
