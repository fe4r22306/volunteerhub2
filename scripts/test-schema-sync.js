import initSqlJs from 'sql.js';
import { generateSqliteDDL, generateMysqlDDL, getSchemaContract } from '../src/schema/schema.js';

function extractSqliteTables(ddl) {
  const tables = new Map();
  const regex = /CREATE TABLE IF NOT EXISTS (\w+)\s*\(([\s\S]*?)\);/g;
  let match;
  while ((match = regex.exec(ddl)) !== null) {
    const cols = match[2]
      .split('\n')
      .map(l => l.trim().replace(/,$/, ''))
      .filter(l => l && !l.startsWith('UNIQUE('))
      .map(l => l.split(/\s+/)[0]);
    tables.set(match[1], cols);
  }
  return tables;
}

function extractMysqlTables(ddl) {
  const tables = new Map();
  const regex = /CREATE TABLE IF NOT EXISTS `(\w+)`\s*\(([\s\S]*?)\)\s*ENGINE=/g;
  let match;
  while ((match = regex.exec(ddl)) !== null) {
    const cols = match[2]
      .split('\n')
      .map(l => l.trim().replace(/,$/, ''))
      .filter(l => l.startsWith('`'))
      .map(l => l.match(/^`(\w+)`/)[1]);
    tables.set(match[1], cols);
  }
  return tables;
}

const sqliteDDL = generateSqliteDDL();
const mysqlDDL = generateMysqlDDL();
const contract = getSchemaContract();

const sqliteTables = extractSqliteTables(sqliteDDL);
const mysqlTables = extractMysqlTables(mysqlDDL);

const SQL = await initSqlJs();
const db = new SQL.Database();
db.run(sqliteDDL);

for (const table of contract) {
  const sqCols = sqliteTables.get(table.name);
  const myCols = mysqlTables.get(table.name);
  if (!sqCols || !myCols) {
    throw new Error(`Missing table ${table.name} in generated DDL`);
  }
  if (JSON.stringify(sqCols) !== JSON.stringify(table.columns)) {
    throw new Error(`SQLite column drift on ${table.name}: ${sqCols} vs ${table.columns}`);
  }
  if (JSON.stringify(myCols) !== JSON.stringify(table.columns)) {
    throw new Error(`MySQL column drift on ${table.name}: ${myCols} vs ${table.columns}`);
  }
  const pragma = db.exec(`PRAGMA table_info(${table.name});`);
  const runtimeCols = pragma[0].values.map(r => r[1]);
  if (JSON.stringify(runtimeCols) !== JSON.stringify(table.columns)) {
    throw new Error(`SQLite runtime PRAGMA drift on ${table.name}`);
  }
}

console.log(`Schema parity verified across ${contract.length} tables (SQLite runtime + MySQL DDL).`);
