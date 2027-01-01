import { existsSync } from 'fs';

const LOOPBACK = ['127.0.0.1', '::1', 'localhost'];

// The server speaks plain HTTP, so it only listens beyond this computer inside a Docker
// container, where docker-compose publishes the ports on the host's loopback address.
export function resolveHost(value, inContainer = existsSync('/.dockerenv')) {
  const host = value || '127.0.0.1';
  if (!LOOPBACK.includes(host) && !inContainer) {
    throw new Error(`HOST=${host} would expose the app without HTTPS. Remove HOST, or use "npm run lan" for other devices`);
  }
  return host;
}
