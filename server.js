import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Migrated route for legacy guest_login.php
app.get('/guest_login.php', (_req, res) => {
  res.redirect('/dashboard.html');
});

// Serve static HTML, CSS, JS, and image assets from root
app.use(express.static(__dirname));

// Default route
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Volunteer Hub server running at http://${HOST}:${PORT}`);
});
