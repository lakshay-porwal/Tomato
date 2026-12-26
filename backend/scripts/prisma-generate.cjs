const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const backendRoot = path.resolve(__dirname, '..');
const sourceSchema = path.resolve(backendRoot, '../database/prisma/schema.prisma');
const tempDir = path.join(backendRoot, '.prisma-tmp');
const tempSchema = path.join(tempDir, 'schema.prisma');

try {
  fs.mkdirSync(tempDir, { recursive: true });
  fs.copyFileSync(sourceSchema, tempSchema);
  execSync(`npx prisma generate --schema "${tempSchema}"`, {
    cwd: backendRoot,
    stdio: 'inherit',
  });
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
