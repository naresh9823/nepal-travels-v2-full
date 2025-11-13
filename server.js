
const express = require('express');
const path = require('path');
const bodyParser = require('body-parser');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const methodOverride = require('method-override');
const QRCode = require('qrcode');
const sqlite3 = require('sqlite3').verbose();
const expressLayouts = require('express-ejs-layouts');
const PDFDocument = require('pdfkit');

const app = express();
const PORT = process.env.PORT || 3000;

// View engine + layouts
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', 'layout');

// Static + middleware
app.use(express.static(path.join(__dirname, 'public')));
app.use(bodyParser.urlencoded({ extended: true }));
app.use(methodOverride('_method'));

app.use(
  session({
    secret: 'nepal-travels-secret',
    resave: false,
    saveUninitialized: false
  })
);

// Expose current user globally
app.use((req, res, next) => {
  res.locals.currentUser = req.session.user || null;
  next();
});

// Database setup
const dbFile = path.join(__dirname, 'db', 'nepal_travels.sqlite');
const db = new sqlite3.Database(dbFile);

db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE,
    phone TEXT,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS buses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    number_plate TEXT,
    from_city TEXT NOT NULL,
    to_city TEXT NOT NULL,
    departure_time TEXT NOT NULL,
    arrival_time TEXT NOT NULL,
    base_price REAL NOT NULL,
    season_multiplier REAL NOT NULL DEFAULT 1.0,
    photo_url TEXT
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    bus_id INTEGER NOT NULL,
    trip_type TEXT NOT NULL,
    from_city TEXT NOT NULL,
    to_city TEXT NOT NULL,
    departure_date TEXT NOT NULL,
    return_date TEXT,
    passengers_json TEXT NOT NULL,
    seat_numbers TEXT,
    total_price REAL NOT NULL,
    payment_method TEXT NOT NULL,
    payment_status TEXT NOT NULL,
    qr_code_data TEXT,
    status TEXT NOT NULL DEFAULT 'booked',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id),
    FOREIGN KEY(bus_id) REFERENCES buses(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    admin_reply TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    replied_at DATETIME,
    FOREIGN KEY(user_id) REFERENCES users(id)
  )`);

  // Seed admin
  db.get("SELECT * FROM users WHERE role='admin' LIMIT 1", (err, row) => {
    if (!row) {
      const hash = bcrypt.hashSync('admin123', 10);
      db.run(
        "INSERT INTO users(name, email, phone, password_hash, role) VALUES (?,?,?,?,?)",
        ['Admin', 'admin@nepaltravels.local', '9800000000', hash, 'admin'],
        () => console.log('Seeded admin user: admin@nepaltravels.local / admin123')
      );
    }
  });

  // Seed buses
  db.get("SELECT COUNT(*) AS count FROM buses", (err, row) => {
    if (row && row.count === 0) {
      const stmt = db.prepare(
        `INSERT INTO buses
        (name, number_plate, from_city, to_city, departure_time, arrival_time, base_price, season_multiplier, photo_url)
        VALUES (?,?,?,?,?,?,?,?,?)`
      );
      const buses = [
        ['Kathmandu–Chitwan Express', 'BA 2 KHA 1234', 'Kathmandu', 'Chitwan', '07:00', '12:00', 900, 1.0, '/img/bus1.jpg'],
        ['Chitwan–Kathmandu Deluxe', 'NA 3 KHA 5678', 'Chitwan', 'Kathmandu', '15:00', '20:00', 900, 1.0, '/img/bus2.jpg'],
        ['Kathmandu–Pokhara Tourist', 'BA 5 PA 1111', 'Kathmandu', 'Pokhara', '06:30', '11:30', 1200, 1.0, '/img/bus3.jpg'],
        ['Pokhara–Kathmandu Tourist', 'GA 1 KHA 2222', 'Pokhara', 'Kathmandu', '16:00', '21:00', 1200, 1.0, '/img/bus4.jpg'],
        ['Kathmandu–Dharan Night', 'KO 2 PA 3333', 'Kathmandu', 'Dharan', '18:00', '06:00', 1800, 1.0, '/img/bus5.jpg']
      ];
      buses.forEach(b => stmt.run(b));
      stmt.finalize();
      console.log('Seeded sample buses.');
    }
  });
});

// Helpers
function requireLogin(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== 'admin') {
    return res.status(403).send('Admins only');
  }
  next();
}

function calculateTotalPrice(base, p) {
  return (
    p.adult * base +
    p.child * base * 0.5 +
    p.student * base * 0.8 +
    p.senior * base * 0.7
  );
}

// Routes
app.get('/', (req, res) => {
  res.render('index');
});

// Auth
app.get('/signup', (req, res) => {
  res.render('auth/signup', { error: null });
});

app.post('/signup', (req, res) => {
  const { name, email, phone, password } = req.body;
  if (!name || !email || !password) {
    return res.render('auth/signup', { error: 'Please fill all required fields.' });
  }
  const hash = bcrypt.hashSync(password, 10);
  db.run(
    "INSERT INTO users(name, email, phone, password_hash, role) VALUES (?,?,?,?,?)",
    [name, email, phone, hash, 'user'],
    function (err) {
      if (err) {
        console.error(err);
        return res.render('auth/signup', { error: 'Email already in use or error creating user.' });
      }
      req.session.user = { id: this.lastID, name, email, role: 'user' };
      res.redirect('/');
    }
  );
});

app.get('/login', (req, res) => {
  res.render('auth/login', { error: null });
});

app.post('/login', (req, res) => {
  const { email, password } = req.body;
  db.get("SELECT * FROM users WHERE email = ?", [email], (err, user) => {
    if (err || !user) {
      return res.render('auth/login', { error: 'Invalid email or password.' });
    }
    if (!bcrypt.compareSync(password, user.password_hash)) {
      return res.render('auth/login', { error: 'Invalid email or password.' });
    }
    req.session.user = { id: user.id, name: user.name, email: user.email, role: user.role };
    res.redirect('/');
  });
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// Ticket reservation
app.get('/reservations/new', (req, res) => {
  db.all("SELECT DISTINCT from_city FROM buses", (err1, fromRows) => {
    db.all("SELECT DISTINCT to_city FROM buses", (err2, toRows) => {
      res.render('reservation/new', {
        fromCities: fromRows || [],
        toCities: toRows || [],
        buses: [],
        search: {}
      });
    });
  });
});

app.post('/reservations/search-buses', (req, res) => {
  const { from_city, to_city, departure_date } = req.body;
  const params = [];
  let sql = "SELECT * FROM buses WHERE 1=1";
  if (from_city) { sql += " AND from_city = ?"; params.push(from_city); }
  if (to_city) { sql += " AND to_city = ?"; params.push(to_city); }

  db.all(sql, params, (err, buses) => {
    db.all("SELECT DISTINCT from_city FROM buses", (err1, fromRows) => {
      db.all("SELECT DISTINCT to_city FROM buses", (err2, toRows) => {
        res.render('reservation/new', {
          fromCities: fromRows || [],
          toCities: toRows || [],
          buses: buses || [],
          search: { from_city, to_city, departure_date }
        });
      });
    });
  });
});

app.post('/reservations', requireLogin, (req, res) => {
  const {
    bus_id,
    trip_type,
    from_city,
    to_city,
    departure_date,
    return_date,
    adult,
    child,
    student,
    senior,
    payment_method,
    seat_numbers
  } = req.body;

  const passengers = {
    adult: parseInt(adult || 0),
    child: parseInt(child || 0),
    student: parseInt(student || 0),
    senior: parseInt(senior || 0)
  };
  const totalCount = passengers.adult + passengers.child + passengers.student + passengers.senior;
  if (!bus_id || !departure_date || totalCount === 0) {
    return res.send('Please select a bus, date and at least one passenger.');
  }

  db.get("SELECT * FROM buses WHERE id = ?", [bus_id], (err, bus) => {
    if (err || !bus) return res.send('Bus not found.');
    const basePrice = bus.base_price * bus.season_multiplier;
    const totalPrice = calculateTotalPrice(basePrice, passengers);
    const passengersJson = JSON.stringify(passengers);
    const payStatus = payment_method === 'cash' ? 'pending_cash' : 'pending_online';

    const qrData = `NEPAL_TRAVELS|BUS:${bus.id}|FROM:${from_city}|TO:${to_city}|DATE:${departure_date}|SEATS:${seat_numbers || ''}|AMOUNT:${totalPrice}`;
    QRCode.toDataURL(qrData, (qrErr, qrUrl) => {
      const userId = req.session.user ? req.session.user.id : null;
      db.run(
        `INSERT INTO reservations
        (user_id, bus_id, trip_type, from_city, to_city, departure_date, return_date,
         passengers_json, seat_numbers, total_price, payment_method, payment_status,
         qr_code_data, status)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          userId,
          bus_id,
          trip_type || 'oneway',
          from_city,
          to_city,
          departure_date,
          return_date || null,
          passengersJson,
          seat_numbers || '',
          totalPrice,
          payment_method,
          payStatus,
          qrUrl,
          'booked'
        ],
        function (err2) {
          if (err2) {
            console.error(err2);
            return res.send('Error creating reservation.');
          }
          res.redirect(`/reservations/${this.lastID}`);
        }
      );
    });
  });
});

// My reservations
app.get('/my-reservations', requireLogin, (req, res) => {
  db.all(
    `SELECT r.*, b.name as bus_name
     FROM reservations r
     JOIN buses b ON r.bus_id = b.id
     WHERE r.user_id = ?
     ORDER BY r.created_at DESC`,
    [req.session.user.id],
    (err, rows) => {
      res.render('reservation/list', { reservations: rows || [] });
    }
  );
});

// Reservation detail
app.get('/reservations/:id', requireLogin, (req, res) => {
  const id = req.params.id;
  db.get(
    `SELECT r.*, b.name as bus_name, b.number_plate, b.from_city as bus_from,
            b.to_city as bus_to, b.departure_time, b.arrival_time
     FROM reservations r
     JOIN buses b ON r.bus_id = b.id
     WHERE r.id = ? AND r.user_id = ?`,
    [id, req.session.user.id],
    (err, row) => {
      if (err || !row) return res.status(404).send('Reservation not found');
      const passengers = JSON.parse(row.passengers_json || '{}');
      res.render('reservation/detail', { reservation: row, passengers });
    }
  );
});

// Reservation PDF download
app.get('/reservations/:id/ticket.pdf', requireLogin, (req, res) => {
  const id = req.params.id;
  db.get(
    `SELECT r.*, b.name as bus_name, b.number_plate, b.from_city as bus_from,
            b.to_city as bus_to, b.departure_time, b.arrival_time
     FROM reservations r
     JOIN buses b ON r.bus_id = b.id
     WHERE r.id = ? AND r.user_id = ?`,
    [id, req.session.user.id],
    (err, row) => {
      if (err || !row) return res.status(404).send('Reservation not found');

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="ticket-${row.id}.pdf"`);

      const doc = new PDFDocument();
      doc.pipe(res);

      doc.fontSize(20).text('Nepal Travels - Bus Ticket', { align: 'center' });
      doc.moveDown();
      doc.fontSize(12);
      doc.text(`Reservation ID: ${row.id}`);
      doc.text(`Name: ${req.session.user.name}`);
      doc.text(`Bus: ${row.bus_name} (${row.number_plate})`);
      doc.text(`Route: ${row.bus_from} → ${row.bus_to}`);
      doc.text(`Departure: ${row.departure_date} at ${row.departure_time}`);
      if (row.trip_type === 'round' && row.return_date) {
        doc.text(`Return: ${row.return_date} at ${row.arrival_time}`);
      }
      doc.text(`Seats: ${row.seat_numbers || 'N/A'}`);
      doc.text(`Amount: Rs ${row.total_price}`);
      doc.text(`Payment: ${row.payment_method} (${row.payment_status})`);
      doc.moveDown();

      if (row.qr_code_data) {
        try {
          const base64 = row.qr_code_data.split(',')[1];
          const imgBuffer = Buffer.from(base64, 'base64');
          doc.text('Scan this QR at counter:');
          doc.image(imgBuffer, { width: 150 });
        } catch (e) {
          doc.text('QR code could not be rendered, please show this PDF at counter.');
        }
      }

      doc.end();
    }
  );
});

// Cancel reservation
app.post('/reservations/:id/cancel', requireLogin, (req, res) => {
  const id = req.params.id;
  db.run(
    "UPDATE reservations SET status='cancelled' WHERE id=? AND user_id=?",
    [id, req.session.user.id],
    function (err) {
      if (err || this.changes === 0) {
        return res.status(400).send('Unable to cancel reservation.');
      }
      res.redirect('/my-reservations');
    }
  );
});

// Service information
app.get('/service-info', (req, res) => {
  db.all("SELECT DISTINCT from_city FROM buses", (err1, fromRows) => {
    db.all("SELECT DISTINCT to_city FROM buses", (err2, toRows) => {
      res.render('service/search', {
        fromCities: fromRows || [],
        toCities: toRows || [],
        buses: [],
        search: {}
      });
    });
  });
});

app.get('/service-info/search', (req, res) => {
  const { from_city, to_city, departure_time } = req.query;
  const params = [];
  let sql = "SELECT * FROM buses WHERE 1=1";
  if (from_city) { sql += " AND from_city = ?"; params.push(from_city); }
  if (to_city) { sql += " AND to_city = ?"; params.push(to_city); }
  if (departure_time) { sql += " AND departure_time >= ?"; params.push(departure_time); }

  db.all(sql, params, (err, buses) => {
    db.all("SELECT DISTINCT from_city FROM buses", (err1, fromRows) => {
      db.all("SELECT DISTINCT to_city FROM buses", (err2, toRows) => {
        res.render('service/search', {
          fromCities: fromRows || [],
          toCities: toRows || [],
          buses: buses || [],
          search: { from_city, to_city, departure_time }
        });
      });
    });
  });
});

// Guides
app.get('/guides', (req, res) => {
  res.render('guides/index');
});

// User messages
app.get('/messages/new', requireLogin, (req, res) => {
  res.render('messages/thread', { message: null, error: null });
});

app.post('/messages', requireLogin, (req, res) => {
  const { subject, body } = req.body;
  if (!subject || !body) {
    return res.render('messages/thread', { message: null, error: 'Please write a subject and message.' });
  }
  db.run(
    "INSERT INTO messages(user_id, subject, body) VALUES (?,?,?)",
    [req.session.user.id, subject, body],
    function (err) {
      if (err) {
        return res.render('messages/thread', { message: null, error: 'Error sending message.' });
      }
      db.get("SELECT * FROM messages WHERE id=?", [this.lastID], (err2, row) => {
        res.render('messages/thread', { message: row, error: null });
      });
    }
  );
});

app.get('/my-messages', requireLogin, (req, res) => {
  db.all(
    "SELECT * FROM messages WHERE user_id=? ORDER BY created_at DESC",
    [req.session.user.id],
    (err, rows) => {
      res.render('messages/inbox', { messages: rows || [] });
    }
  );
});

// Admin
app.get('/admin', requireAdmin, (req, res) => {
  // Simple stats
  db.get("SELECT COUNT(*) as c FROM users", (e1, usersRow) => {
    db.get("SELECT COUNT(*) as c FROM reservations", (e2, resRow) => {
      db.get("SELECT COUNT(*) as c FROM messages", (e3, msgRow) => {
        res.render('admin/dashboard', {
          stats: {
            users: usersRow ? usersRow.c : 0,
            reservations: resRow ? resRow.c : 0,
            messages: msgRow ? msgRow.c : 0
          }
        });
      });
    });
  });
});

app.get('/admin/buses', requireAdmin, (req, res) => {
  db.all("SELECT * FROM buses ORDER BY from_city, to_city, departure_time", (err, rows) => {
    res.render('admin/buses', { buses: rows || [] });
  });
});

app.get('/admin/buses/new', requireAdmin, (req, res) => {
  res.render('admin/bus_form', { bus: null });
});

app.post('/admin/buses', requireAdmin, (req, res) => {
  const {
    name,
    number_plate,
    from_city,
    to_city,
    departure_time,
    arrival_time,
    base_price,
    season_multiplier,
    photo_url
  } = req.body;
  db.run(
    `INSERT INTO buses
    (name, number_plate, from_city, to_city, departure_time, arrival_time,
     base_price, season_multiplier, photo_url)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [
      name,
      number_plate,
      from_city,
      to_city,
      departure_time,
      arrival_time,
      base_price,
      season_multiplier || 1.0,
      photo_url
    ],
    (err) => {
      if (err) console.error(err);
      res.redirect('/admin/buses');
    }
  );
});

app.get('/admin/buses/:id/edit', requireAdmin, (req, res) => {
  const id = req.params.id;
  db.get("SELECT * FROM buses WHERE id=?", [id], (err, row) => {
    if (err || !row) return res.status(404).send('Bus not found');
    res.render('admin/bus_form', { bus: row });
  });
});

app.post('/admin/buses/:id', requireAdmin, (req, res) => {
  const id = req.params.id;
  const {
    name,
    number_plate,
    from_city,
    to_city,
    departure_time,
    arrival_time,
    base_price,
    season_multiplier,
    photo_url
  } = req.body;
  db.run(
    `UPDATE buses SET
     name=?, number_plate=?, from_city=?, to_city=?, departure_time=?, arrival_time=?,
     base_price=?, season_multiplier=?, photo_url=?
     WHERE id=?`,
    [
      name,
      number_plate,
      from_city,
      to_city,
      departure_time,
      arrival_time,
      base_price,
      season_multiplier || 1.0,
      photo_url,
      id
    ],
    (err) => {
      if (err) console.error(err);
      res.redirect('/admin/buses');
    }
  );
});

app.post('/admin/buses/:id/delete', requireAdmin, (req, res) => {
  const id = req.params.id;
  db.run("DELETE FROM buses WHERE id=?", [id], (err) => {
    if (err) console.error(err);
    res.redirect('/admin/buses');
  });
});

// Admin reservations and messages
app.get('/admin/reservations', requireAdmin, (req, res) => {
  db.all(
    `SELECT r.*, u.name as user_name, b.name as bus_name
     FROM reservations r
     LEFT JOIN users u ON r.user_id = u.id
     JOIN buses b ON r.bus_id = b.id
     ORDER BY r.created_at DESC`,
    (err, rows) => {
      res.render('admin/reservations', { reservations: rows || [] });
    }
  );
});

app.get('/admin/messages', requireAdmin, (req, res) => {
  db.all(
    `SELECT m.*, u.name as user_name, u.email as user_email
     FROM messages m
     LEFT JOIN users u ON m.user_id = u.id
     ORDER BY m.created_at DESC`,
    (err, rows) => {
      res.render('admin/messages', { messages: rows || [] });
    }
  );
});

app.get('/admin/messages/:id', requireAdmin, (req, res) => {
  const id = req.params.id;
  db.get(
    `SELECT m.*, u.name as user_name, u.email as user_email
     FROM messages m
     LEFT JOIN users u ON m.user_id = u.id
     WHERE m.id=?`,
    [id],
    (err, row) => {
      if (err || !row) return res.status(404).send('Message not found');
      res.render('admin/message_detail', { message: row });
    }
  );
});

app.post('/admin/messages/:id/reply', requireAdmin, (req, res) => {
  const id = req.params.id;
  const { admin_reply } = req.body;
  db.run(
    "UPDATE messages SET admin_reply=?, replied_at=CURRENT_TIMESTAMP WHERE id=?",
    [admin_reply, id],
    (err) => {
      if (err) console.error(err);
      res.redirect(`/admin/messages/${id}`);
    }
  );
});

app.listen(PORT, () => {
  console.log(`Nepal Travels v2 server running on http://localhost:${PORT}`);
});
