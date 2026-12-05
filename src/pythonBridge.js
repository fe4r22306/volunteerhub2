import { execFile } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PYTHON_DIR = path.resolve(__dirname, '..', 'python');

const COMMAND_TARGETS = {
  match_opportunities: { script: path.join(PYTHON_DIR, 'matching.py'), args: [] },
  staff_analytics: { script: path.join(PYTHON_DIR, 'analytics.py'), args: [] },
  export_reports_csv: { script: path.join(PYTHON_DIR, 'csv_export.py'), args: ['export_reports_csv'] },
  export_org_attendance_csv: { script: path.join(PYTHON_DIR, 'csv_export.py'), args: ['export_org_attendance_csv'] }
};

export function runPythonRaw(command, payload = {}) {
  return new Promise((resolve, reject) => {
    const target = COMMAND_TARGETS[command] || {
      script: path.join(PYTHON_DIR, 'volunteer_engine.py'),
      args: [command]
    };
    const child = execFile(
      'python3',
      [target.script, ...target.args],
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
