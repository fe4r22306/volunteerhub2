import { execFile } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_PATH = path.resolve(__dirname, '..', 'python', 'volunteer_engine.py');

export function runPythonRaw(command, payload = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'python3',
      [ENGINE_PATH, command],
      {
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message || 'Python execution failed'));
          return;
        }
        resolve(stdout);
      }
    );
    child.stdin.end(JSON.stringify(payload));
  });
}

export async function runPythonJson(command, payload = {}) {
  const out = await runPythonRaw(command, payload);
  return JSON.parse(out);
}
