const express = require('express');
const session = require('express-session');
const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;

const members = [{ id: 'm_ada', email: 'ada@example.test', password: 'ada-pass', name: 'Ada' }, { id: 'm_bo', email: 'bo@example.test', password: 'bo-pass', name: 'Bo' }];
const bookings = [{ id: 'B1', member: 'm_ada', what: 'Winter skills day' }];

passport.use(new LocalStrategy({ usernameField: 'email' }, (email, password, done) => done(null, members.find((m) => m.email === email && m.password === password) || false)));
passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser((id, done) => done(null, members.find((m) => m.id === id) || false));

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(session({ name: 'club.sid', secret: process.env.SESSION_SECRET || 'development only', resave: false, saveUninitialized: false }));
app.use(passport.initialize());
app.use(passport.session());

const signedIn = (req, res, next) => (req.isAuthenticated() ? next() : res.redirect('/login?returnTo=' + encodeURIComponent(req.originalUrl)));
app.get('/', (req, res) => res.send('Hill Club' + (req.user ? ', hello ' + req.user.name : '')));
app.get('/login', (req, res) => res.send('<form method="post" action="/login?returnTo=' + encodeURIComponent(req.query.returnTo || '/') + '"><input name="email"><input name="password"></form>'));
app.post('/login', passport.authenticate('local', { failureRedirect: '/login' }), (req, res) => { const to = String(req.query.returnTo || '/'); res.redirect(303, /^\/(?!\/)/.test(to) ? to : '/'); });
app.get('/members/bookings', signedIn, (req, res) => res.send(req.user.name + ': ' + bookings.filter((b) => b.member === req.user.id).map((b) => b.what).join(', ')));
app.post('/members/bookings', signedIn, (req, res) => { bookings.push({ id: 'B' + (bookings.length + 1), member: req.user.id, what: String(req.body.what) }); res.redirect(303, '/members/bookings'); });

app.listen(process.env.PORT || 3000, () => console.log('ready'));
