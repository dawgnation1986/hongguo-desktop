'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const from = path.join(root, 'src', 'renderer');
const to = path.join(root, 'build', 'renderer');
fs.mkdirSync(to, { recursive: true });
for (const name of ['index.html', 'styles.css']) {
  fs.copyFileSync(path.join(from, name), path.join(to, name));
}
console.log('[build] static renderer files copied to build/renderer');
